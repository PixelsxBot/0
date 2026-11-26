// Trigger.dev wrapper removed. Exported as a plain async function.
// logger → console. All logic unchanged.

import { google } from "googleapis";
import { spawn } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";

type Payload = {
  m3u8Url: string;
  videoTitle: string;
  videoDescription?: string;
  privacyStatus?: "private" | "unlisted" | "public";
  youtubeClientId: string;
  youtubeClientSecret: string;
  youtubeRefreshToken: string;
  chunkSizeMB?: number;
  forceFreshSession?: boolean;
  pollProcessingStatus?: boolean;
  maxPartHours?: number;
  overlapMinutes?: number;
  splitThresholdHours?: number;
  durationSeconds?: number;
};

type Part = { index: number; startSec: number; durationSec: number };

type PartResult = {
  part: number;
  totalParts: number;
  videoId: string;
  videoUrl: string;
  title: string;
  fileSizeBytes: number;
  fileSizeMB: number;
  fileSizeGB: number;
  uploadDurationMs: number;
  uploadDurationSec: number;
  uploadSpeedMBps: number;
  wasResumed: boolean;
  sessionUrl: string;
  uploadedAt: string;
  processingStatus?: string;
  processingDetails?: any;
  processingPollCount?: number;
  processingDurationMs?: number;
};

async function probeDurationSec(m3u8Url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "csv=p=0",
      m3u8Url,
    ]);
    let out = "";
    ff.stdout.on("data", (d) => (out += d.toString()));
    ff.stderr.on("data", (d) => process.stderr.write(d));
    ff.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffprobe exited ${code}`));
      const dur = parseFloat(out.trim());
      if (!isFinite(dur) || dur <= 0) {
        return reject(new Error(`bad duration from ffprobe: ${out}`));
      }
      resolve(dur);
    });
  });
}

function calculateParts(
  totalSec: number,
  maxPartSec: number,
  overlapSec: number,
  thresholdSec: number,
): Part[] {
  if (totalSec <= thresholdSec) {
    return [{ index: 0, startSec: 0, durationSec: totalSec }];
  }
  const parts: Part[] = [];
  let start = 0;
  let idx = 0;
  while (start < totalSec - 1) {
    const dur = Math.min(maxPartSec, totalSec - start);
    parts.push({ index: idx, startSec: start, durationSec: dur });
    if (start + dur >= totalSec) break;
    start += maxPartSec - overlapSec;
    idx++;
  }
  return parts;
}

async function uploadOnePart(opts: {
  oauth2Client: any;
  m3u8Url: string;
  startSec: number;
  durationSec: number;
  title: string;
  description: string;
  privacyStatus: string;
  chunkSizeMB: number;
  forceFreshSession: boolean;
  partIndex: number;
  totalParts: number;
  sessionFilePath: string;
}): Promise<PartResult> {
  const CHUNK_SIZE = opts.chunkSizeMB * 1024 * 1024;
  const L = opts.totalParts > 1 ? `[Part ${opts.partIndex + 1}/${opts.totalParts}] ` : "";

  const kvGet = async (): Promise<any | null> => {
    try { return JSON.parse(await fs.readFile(opts.sessionFilePath, "utf-8")); }
    catch { return null; }
  };
  const kvSet = async (val: any): Promise<void> => {
    if (val === null || val === undefined) {
      await fs.unlink(opts.sessionFilePath).catch(() => {});
      return;
    }
    await fs.writeFile(opts.sessionFilePath, JSON.stringify(val));
  };

  let sessionUrl: string | null = null;
  let resumeFrom = 0;

  if (!opts.forceFreshSession) {
    const saved = await kvGet();
    if (saved?.url) {
      console.log(`\n${L}🔁 Found saved session (${((saved.bytesSent || 0) / 1024 / 1024).toFixed(2)} MB sent)`);
      try {
        const sRes: any = await opts.oauth2Client.request({
          method: "PUT",
          url: saved.url,
          headers: { "Content-Range": "bytes */*", "Content-Length": "0" },
          validateStatus: () => true,
        });
        if (sRes.status === 308) {
          const range = sRes.headers["range"];
          if (range) {
            resumeFrom = parseInt(String(range).split("-")[1], 10) + 1;
            sessionUrl = saved.url;
            console.log(`${L}   ✅ Resuming from byte ${resumeFrom}`);
          } else {
            sessionUrl = saved.url;
          }
        } else if (sRes.status === 200 || sRes.status === 201) {
          const id = sRes.data.id;
          console.log(`${L}✅ Already uploaded: https://www.youtube.com/watch?v=${id}`);
          await kvSet(null);
          return {
            part: opts.partIndex + 1, totalParts: opts.totalParts,
            videoId: id, videoUrl: `https://www.youtube.com/watch?v=${id}`,
            title: opts.title, fileSizeBytes: 0, fileSizeMB: 0, fileSizeGB: 0,
            uploadDurationMs: 0, uploadDurationSec: 0, uploadSpeedMBps: 0,
            wasResumed: false, sessionUrl: saved.url,
            uploadedAt: new Date().toISOString(), processingStatus: "already_uploaded",
          };
        } else {
          await kvSet(null);
        }
      } catch (e: any) {
        console.log(`${L}   ⚠️  Session check failed: ${e.message}`);
        await kvSet(null);
      }
    }
  }

  if (!sessionUrl) {
    console.log(`\n${L}🆕 Creating resumable session for "${opts.title}"...`);
    const initRes: any = await opts.oauth2Client.request({
      method: "POST",
      url: "https://www.googleapis.com/upload/youtube/v3/videos",
      params: { uploadType: "resumable", part: "snippet,status", notifySubscribers: false },
      data: {
        snippet: {
          title: opts.title,
          description: opts.description,
          categoryId: "24",
          defaultLanguage: "en",
          defaultAudioLanguage: "en",
        },
        status: { privacyStatus: opts.privacyStatus, selfDeclaredMadeForKids: false },
      },
      validateStatus: () => true,
    });
    if (initRes.status !== 200 && initRes.status !== 201) {
      throw new Error(`Session init HTTP ${initRes.status}: ${JSON.stringify(initRes.data)}`);
    }
    sessionUrl = initRes.headers.location;
    if (!sessionUrl) throw new Error("No Location header in session init");
    await kvSet({ url: sessionUrl, bytesSent: 0, createdAt: new Date().toISOString() });
  }

  const args = [
    "-http_persistent", "1",
    "-reconnect", "1",
    "-reconnect_streamed", "1",
    "-reconnect_delay_max", "10",
    "-threads", "0",
  ];
  if (opts.startSec > 0) args.push("-ss", String(opts.startSec));
  args.push("-t", String(opts.durationSec));
  args.push("-i", opts.m3u8Url);
  args.push(
    "-c", "copy",
    "-bsf:a", "aac_adtstoasc",
    "-f", "mp4",
    "-movflags", "frag_keyframe+empty_moov+default_base_moof",
    "pipe:1",
  );

  console.log(
    `${L}⬇️  ffmpeg -ss ${opts.startSec} -t ${opts.durationSec} ...`,
  );
  const ffmpeg = spawn("ffmpeg", args);
  ffmpeg.stderr.on("data", (d) => process.stderr.write(d));

  const ffmpegDone = new Promise<void>((resolve, reject) => {
    ffmpeg.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}`));
    });
  });

  let bytesSent = resumeFrom;
  let skipped = 0;
  let videoId: string | null = null;
  const t0 = Date.now();

  const putChunk = async (buf: Buffer, isLast: boolean): Promise<string | null> => {
    const start = bytesSent;
    const end = start + buf.length - 1;
    const range = isLast
      ? `bytes ${start}-${end}/${end + 1}`
      : `bytes ${start}-${end}/*`;

    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        const res: any = await opts.oauth2Client.request({
          method: "PUT",
          url: sessionUrl!,
          headers: {
            "Content-Range": range,
            "Content-Length": String(buf.length),
            "Content-Type": "video/mp4",
          },
          data: buf,
          validateStatus: () => true,
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
        });
        if (res.status === 308) {
          bytesSent = end + 1;
          const mb = (bytesSent / 1024 / 1024).toFixed(0);
          const elapsed = (Date.now() - t0) / 1000;
          const rate = ((bytesSent - resumeFrom) / 1024 / 1024 / elapsed).toFixed(1);
          console.log(`${L}⬆️  ${mb} MB (${elapsed.toFixed(0)}s, ${rate} MB/s)`);
          kvSet({ url: sessionUrl, bytesSent, createdAt: new Date().toISOString() }).catch(() => {});
          return null;
        }
        if (res.status === 200 || res.status === 201) {
          bytesSent = end + 1;
          return res.data.id as string;
        }
        console.log(`${L}   ⚠️  HTTP ${res.status} — retry ${attempt}/5`);
      } catch (err: any) {
        console.log(`${L}   ⚠️  ${err.message} — retry ${attempt}/5`);
      }
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
    throw new Error(`Chunk PUT failed at byte ${start} after 5 attempts`);
  };

  try {
    let buf = Buffer.allocUnsafe(CHUNK_SIZE);
    let filled = 0;

    for await (const piece of ffmpeg.stdout as AsyncIterable<Buffer>) {
      let offset = 0;
      if (skipped < resumeFrom) {
        const need = resumeFrom - skipped;
        if (piece.length <= need) { skipped += piece.length; continue; }
        offset = need;
        skipped = resumeFrom;
      }
      while (offset < piece.length) {
        const space = CHUNK_SIZE - filled;
        const take = Math.min(space, piece.length - offset);
        piece.copy(buf, filled, offset, offset + take);
        filled += take;
        offset += take;
        if (filled === CHUNK_SIZE) {
          const id = await putChunk(buf, false);
          if (id) { videoId = id; break; }
          buf = Buffer.allocUnsafe(CHUNK_SIZE);
          filled = 0;
        }
      }
      if (videoId) break;
    }

    if (!videoId) {
      await ffmpegDone;
      if (filled > 0) {
        const id = await putChunk(buf.subarray(0, filled), true);
        if (id) videoId = id;
      } else if (bytesSent > resumeFrom) {
        console.log(`${L}🔍 Finalizing...`);
        const fRes: any = await opts.oauth2Client.request({
          method: "PUT",
          url: sessionUrl!,
          headers: { "Content-Range": `bytes */${bytesSent}`, "Content-Length": "0" },
          validateStatus: () => true,
        });
        if (fRes.status === 200 || fRes.status === 201) videoId = fRes.data.id;
      }
    }
  } catch (err) {
    ffmpeg.kill();
    await ffmpegDone.catch(() => {});
    throw err;
  }

  if (!videoId) {
    throw new Error(`Upload ended without video ID (part ${opts.partIndex + 1})`);
  }

  await kvSet(null);

  const fileSizeBytes = bytesSent;
  const fileSizeMB = fileSizeBytes / 1024 / 1024;
  const uploadDurationMs = Date.now() - t0;

  console.log(`${L}🎉 Upload complete: https://www.youtube.com/watch?v=${videoId}`);

  return {
    part: opts.partIndex + 1,
    totalParts: opts.totalParts,
    videoId,
    videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
    title: opts.title,
    fileSizeBytes,
    fileSizeMB: Number(fileSizeMB.toFixed(2)),
    fileSizeGB: Number((fileSizeBytes / 1024 / 1024 / 1024).toFixed(3)),
    uploadDurationMs,
    uploadDurationSec: Number((uploadDurationMs / 1000).toFixed(1)),
    uploadSpeedMBps: Number((fileSizeMB / (uploadDurationMs / 1000)).toFixed(2)),
    wasResumed: resumeFrom > 0,
    sessionUrl: sessionUrl!,
    uploadedAt: new Date().toISOString(),
  };
}

export async function uploadVod(payload: Payload) {
  const {
    m3u8Url, videoTitle, videoDescription = "", privacyStatus = "unlisted",
    youtubeClientId, youtubeClientSecret, youtubeRefreshToken,
    chunkSizeMB = 256, forceFreshSession = true,
    pollProcessingStatus = false,
    maxPartHours = 10,
    overlapMinutes = 10,
    splitThresholdHours = 10,
    durationSeconds,
  } = payload;

  if (!m3u8Url) throw new Error("m3u8Url is required");
  if (!videoTitle) throw new Error("videoTitle is required");
  if (!youtubeClientId || !youtubeClientSecret || !youtubeRefreshToken) {
    throw new Error("YouTube credentials required");
  }

  console.log("🎬 Kick VOD → YouTube (splitting-aware)");
  console.log(`   Title      : ${videoTitle}`);
  console.log(`   Visibility : ${privacyStatus}`);
  console.log(`   Source     : ${m3u8Url}`);
  console.log(`   Chunk size : ${chunkSizeMB} MB`);
  console.log(
    `   Split cfg  : max ${maxPartHours}h, ${overlapMinutes}m overlap, threshold ${splitThresholdHours}h`,
  );

  console.log("\n🔑 Authenticating with YouTube...");
  const oauth2Client = new google.auth.OAuth2(youtubeClientId, youtubeClientSecret);
  oauth2Client.setCredentials({ refresh_token: youtubeRefreshToken });
  await oauth2Client.getAccessToken();
  console.log("✅ Auth OK");

  let durationSec = durationSeconds;
  if (!durationSec) {
    console.log("\n📏 Probing duration...");
    durationSec = await probeDurationSec(m3u8Url);
  }
  const durationHours = durationSec / 3600;
  console.log(`   Duration : ${durationHours.toFixed(3)}h (${durationSec.toFixed(0)}s)`);

  const parts = calculateParts(
    durationSec,
    Math.round(maxPartHours * 3600),
    Math.round(overlapMinutes * 60),
    Math.round(splitThresholdHours * 3600),
  );
  console.log(`\n📊 Plan: ${parts.length} part(s)`);
  for (const p of parts) {
    console.log(
      `   Part ${p.index + 1}: ${(p.startSec / 3600).toFixed(2)}h → ${((p.startSec + p.durationSec) / 3600).toFixed(2)}h  (${(p.durationSec / 3600).toFixed(2)}h)`,
    );
  }

  const results: PartResult[] = [];
  for (const part of parts) {
    const title = parts.length > 1
      ? `${videoTitle} (Part ${part.index + 1}/${parts.length})`
      : videoTitle;

    const sessionKey = `yt_session_${part.index}_${Buffer.from(m3u8Url).toString("base64url").slice(0, 40)}`;
    const sessionFilePath = path.join(os.tmpdir(), `${sessionKey}.json`);

    console.log(`\n━━━ Uploading part ${part.index + 1}/${parts.length} ━━━`);

    const result = await uploadOnePart({
      oauth2Client,
      m3u8Url,
      startSec: part.startSec,
      durationSec: part.durationSec,
      title,
      description: videoDescription,
      privacyStatus,
      chunkSizeMB,
      forceFreshSession,
      partIndex: part.index,
      totalParts: parts.length,
      sessionFilePath,
    });
    results.push(result);
  }

  if (pollProcessingStatus && results.length > 0) {
    const last = results[results.length - 1];
    console.log(`\n⏳ Polling processing for last part ${last.videoId}...`);
    const POLL_INTERVAL_MS = 900_000;
    const POLL_TIMEOUT_MS = 120 * 60 * 1000;
    const pollStart = Date.now();
    let pollCount = 0;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    while (true) {
      if (Date.now() - pollStart > POLL_TIMEOUT_MS) {
        last.processingStatus = "timeout";
        break;
      }
      await sleep(POLL_INTERVAL_MS);
      pollCount++;
      try {
        const res: any = await oauth2Client.request({
          method: "GET",
          url: "https://www.googleapis.com/youtube/v3/videos",
          params: { part: "processingDetails,status", id: last.videoId },
        });
        const video = res.data.items?.[0];
        if (!video) continue;
        const details = video.processingDetails;
        last.processingStatus = details?.processingStatus ?? "unknown";
        last.processingDetails = details;
        last.processingPollCount = pollCount;
        last.processingDurationMs = Date.now() - pollStart;
        if (last.processingStatus === "succeeded" || last.processingStatus === "failed") break;
      } catch (err: any) {
        console.log(`⚠️  Poll #${pollCount} failed: ${err.message}`);
      }
    }
  }

  console.log(`\n🏁 Done — ${results.length} video(s) uploaded`);
  for (const r of results) console.log(`   Part ${r.part}/${r.totalParts}: ${r.videoUrl}`);

  return {
    parts: results,
    totalParts: parts.length,
    durationSec,
    durationHours: Number(durationHours.toFixed(3)),
  };
}
