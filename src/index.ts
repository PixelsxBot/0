import { getRecentVods, type Vod } from "./kick-get-vods";
import { getM3u8 } from "./kick-get-m3u8";
import { uploadVod } from "./upload-vod";
import { loadState, saveState, type State } from "./state";
import { buildTitle, buildDescription, formatDateAndTime } from "./format";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}
function optionalEnv(name: string): string | undefined {
  const v = process.env[name];
  return v && v.length > 0 ? v : undefined;
}

async function checkRefreshTokenHealth(): Promise<{ ok: boolean; detail: string }> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: requireEnv("YOUTUBE_CLIENT_ID"),
      client_secret: requireEnv("YOUTUBE_CLIENT_SECRET"),
      refresh_token: requireEnv("YOUTUBE_REFRESH_TOKEN"),
      grant_type: "refresh_token",
    }),
  });
  if (res.ok) return { ok: true, detail: "access token issued" };
  const text = await res.text();
  return { ok: false, detail: `HTTP ${res.status}: ${text.slice(0, 300)}` };
}

async function main() {
  const slug = optionalEnv("STREAMER_SLUG") ?? "asmongold";
  const preferredQuality = (optionalEnv("PREFERRED_QUALITY") ?? "1080p") as
    | "1080p" | "720p" | "480p" | "360p" | "160p";
  const privacyStatus = (optionalEnv("PRIVACY_STATUS") ?? "unlisted") as
    | "private" | "unlisted" | "public";
  const dryRun = (optionalEnv("DRY_RUN") ?? "false") === "true";

  console.log(`🚀 Kick auto-uploader — streamer=${slug} quality=${preferredQuality} privacy=${privacyStatus} dryRun=${dryRun}`);

  // 1. Refresh-token health check FIRST — fail fast before any work.
  console.log("\n🔑 Checking YouTube refresh token...");
  const health = await checkRefreshTokenHealth();
  if (!health.ok) {
    console.error(`❌ Refresh token check FAILED: ${health.detail}`);
    console.error("Run the 'Re-auth YouTube (manual)' workflow to mint a new refresh token, then update YOUTUBE_REFRESH_TOKEN.");
    process.exit(1);
  }
  console.log(`✅ Refresh token healthy: ${health.detail}`);

  // 2. Load state
  const state: State = await loadState(slug);
  const uploadedDates = new Set(state.uploads.map((u) => u.date));
  console.log(`\n📦 State: ${Object.keys(state.seen).length} seen dates, ${state.uploads.length} uploaded records (${uploadedDates.size} distinct dates)`);

  // 3. Fetch VOD list — failure here is a hard failure (exit 1 → email).
  let vods: Vod[];
  try {
    vods = await getRecentVods(slug);
  } catch (err: any) {
    console.error(`\n❌ VOD discovery failed: ${err.message}`);
    console.error("All fetch methods failed. Re-run this workflow to retry; if it fails repeatedly, check Kick API availability.");
    process.exit(1);
  }

  // 4. Update seen map (Austin date -> UUID), record newly-seen dates
  let newSeen = 0;
  for (const v of vods) {
    const { ymd } = formatDateAndTime(v.startTime);
    if (!state.seen[ymd]) {
      state.seen[ymd] = v.uuid;
      newSeen++;
    } else if (state.seen[ymd] !== v.uuid) {
      // UUID changed for same date — refresh the pointer, don't count as new
      state.seen[ymd] = v.uuid;
    }
  }
  console.log(`🆕 ${newSeen} new date(s) added to seen map`);

  // 5. Candidates: ended, duration > 0, Austin date not already uploaded
  const candidates: Array<Vod & { austinDate: string }> = [];
  for (const v of vods) {
    const { ymd } = formatDateAndTime(v.startTime);
    if (v.isLive) continue;
    if (v.durationSec <= 0) continue;
    if (uploadedDates.has(ymd)) continue;
    candidates.push({ ...v, austinDate: ymd });
  }
  console.log(`🎯 ${candidates.length} candidate(s) ready to upload`);

  if (candidates.length === 0) {
    console.log("Nothing to upload.");
    if (!dryRun) await saveState(state);
    return;
  }

  const MAX_PER_RUN = 1;
  const toUpload = candidates.slice(0, MAX_PER_RUN);

  for (const vod of toUpload) {
    const vodUrl = `https://kick.com/${slug}/videos/${vod.uuid}`;
    const title = buildTitle({
      displayName: vod.displayName,
      quality: preferredQuality,
      startTimeIso: vod.startTime,
    });
    const description = buildDescription({
      startTimeIso: vod.startTime,
      durationSec: vod.durationSec,
      vodUrl,
    });

    console.log(`\n═══ Candidate: Austin date ${vod.austinDate} ═══`);
    console.log(`  Kick UUID : ${vod.uuid}`);
    console.log(`  Start UTC : ${vod.startTime}`);
    console.log(`  Duration  : ${vod.durationSec}s`);
    console.log(`  Title     : ${title}`);
    console.log(`  Desc      :\n${description}`);

    if (dryRun) {
      console.log("  (dry run — skipping upload)");
      continue;
    }

    console.log(`\n🔍 Resolving m3u8 from ${vodUrl}...`);
    const resolved = await getM3u8({ vodPageUrl: vodUrl, preferredQuality });
    console.log(`✅ m3u8: ${resolved.m3u8Url}`);

    const result = await uploadVod({
      m3u8Url: resolved.m3u8Url,
      videoTitle: title,
      videoDescription: description,
      privacyStatus,
      youtubeClientId: requireEnv("YOUTUBE_CLIENT_ID"),
      youtubeClientSecret: requireEnv("YOUTUBE_CLIENT_SECRET"),
      youtubeRefreshToken: requireEnv("YOUTUBE_REFRESH_TOKEN"),
      durationSeconds: vod.durationSec,
    });

    for (const p of result.parts) {
      state.uploads.push({
        date: vod.austinDate,
        videoId: p.videoId,
        videoUrl: p.videoUrl,
        title: p.title,
        uploadedAt: p.uploadedAt,
      });
      console.log(`🎉 Uploaded part ${p.part}/${p.totalParts}: ${p.videoUrl}`);
    }
    await saveState(state);
  }

  console.log(`\n🏁 Run complete. Total upload records: ${state.uploads.length}`);
}

main().catch((err) => {
  console.error("💥 Job failed:", err);
  process.exit(1);
});
