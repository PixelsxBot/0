import { getRecentVods, type Vod } from "./kick-get-vods";
import { getM3u8 } from "./kick-get-m3u8";
import { uploadVod } from "./upload-vod";
import { loadState, saveState, type State } from "./state";
import { buildTitle, buildDescription } from "./format";
import { google } from "googleapis";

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

  const state: State = await loadState(slug);
  console.log(`📦 State: ${Object.keys(state.seen).length} seen, ${state.uploads.length} uploaded`);

  const vods = await getRecentVods(slug);

  // Record any previously-unseen ULIDs (including live ones — we don't want to
  // re-discover them later if they disappear from the page before they end).
  let newSeen = 0;
  for (const v of vods) {
    if (!state.seen[v.id]) {
      state.seen[v.id] = new Date().toISOString();
      newSeen++;
    }
  }
  console.log(`🆕 ${newSeen} new VOD(s) added to seen set`);

  const uploadedIds = new Set(state.uploads.map((u) => u.ulid));

  // Candidates: ended, complete, not yet uploaded. Newest first (the list is already sorted).
  const candidates = vods.filter(
    (v) => !v.isLive && v.durationSec > 0 && !uploadedIds.has(v.id),
  );
  console.log(`🎯 ${candidates.length} candidate(s) ready to upload`);

  if (candidates.length === 0) {
    console.log("Nothing to upload. Exiting cleanly.");
    await saveState(state);   // persist seen set even when nothing uploaded
    const health = await checkRefreshTokenHealth();
    if (!health.ok) {
      console.error(`❌ Refresh token check FAILED: ${health.detail}`);
      console.error("Run the 'Re-auth YouTube (manual)' workflow to mint a new refresh token.");
      process.exit(1);
    }
    console.log(`✅ Refresh token check: ${health.detail}`);
    return;
  }

  // Hard cap: one VOD per run by default (a streamer uploads ~1 VOD/day; 3h cron
  // means at most 1 candidate per day in practice, but if the workflow was down
  // for a while there might be several. Cap to avoid multi-hour runs.)
  const MAX_PER_RUN = 1;
  const toUpload = candidates.slice(0, MAX_PER_RUN);

  for (const vod of toUpload) {
    const vodUrl = `https://kick.com/${slug}/videos/${vod.id}`;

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

    console.log(`\n═══ VOD ${vod.id} ═══`);
    console.log(`  Start   : ${vod.startTime} (duration ${vod.durationSec}s)`);
    console.log(`  Title   : ${title}`);
    console.log(`  Desc    :\n${description}`);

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
      durationSeconds: vod.durationSec,   // skip ffprobe — we already know it
    });

    for (const p of result.parts) {
      state.uploads.push({
        ulid: vod.id,
        videoId: p.videoId,
        videoUrl: p.videoUrl,
        title: p.title,
        uploadedAt: p.uploadedAt,
      });
      console.log(`🎉 Uploaded part ${p.part}/${p.totalParts}: ${p.videoUrl}`);
    }
    await saveState(state);   // persist after each VOD
  }

  // Refresh-token health check at end of run
  const health = await checkRefreshTokenHealth();
  if (!health.ok) {
    console.error(`❌ Refresh token check FAILED: ${health.detail}`);
    console.error("Run the 'Re-auth YouTube (manual)' workflow to mint a new refresh token.");
    process.exit(1);
  }
  console.log(`✅ Refresh token check: ${health.detail}`);

  console.log(`\n🏁 Run complete. Total uploads on record: ${state.uploads.length}`);
}

main().catch((err) => {
  console.error("💥 Job failed:", err);
  process.exit(1);
});
