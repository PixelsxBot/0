import { getM3u8 } from "./kick-get-m3u8";
import { uploadVod } from "./upload-vod";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

function optionalEnv(name: string): string | undefined {
  const v = process.env[name];
  return v && v.length > 0 ? v : undefined;
}

function optionalInt(name: string): number | undefined {
  const v = optionalEnv(name);
  if (!v) return undefined;
  const n = parseInt(v, 10);
  return isNaN(n) ? undefined : n;
}

function optionalBool(name: string): boolean | undefined {
  const v = optionalEnv(name);
  if (!v) return undefined;
  return v === "true" || v === "1";
}

async function main() {
  const vodPageUrl = optionalEnv("VOD_PAGE_URL");
  let m3u8Url = optionalEnv("M3U8_URL");

  // Resolve m3u8 from VOD page if not given directly
  if (!m3u8Url) {
    if (!vodPageUrl) {
      throw new Error("Set either M3U8_URL or VOD_PAGE_URL.");
    }
    console.log("🔍 Resolving m3u8 from VOD page...");
    const resolved = await getM3u8({
      vodPageUrl,
      preferredQuality: (optionalEnv("PREFERRED_QUALITY") as any) ?? "1080p",
    });
    m3u8Url = resolved.m3u8Url;
    console.log(`✅ Resolved m3u8: ${m3u8Url}`);
  }

  const result = await uploadVod({
    m3u8Url,
    videoTitle: requireEnv("VIDEO_TITLE"),
    videoDescription: optionalEnv("VIDEO_DESCRIPTION") ?? "",
    privacyStatus: (optionalEnv("PRIVACY_STATUS") as any) ?? "unlisted",
    youtubeClientId: requireEnv("YOUTUBE_CLIENT_ID"),
    youtubeClientSecret: requireEnv("YOUTUBE_CLIENT_SECRET"),
    youtubeRefreshToken: requireEnv("YOUTUBE_REFRESH_TOKEN"),
    chunkSizeMB: optionalInt("CHUNK_SIZE_MB"),
    forceFreshSession: optionalBool("FORCE_FRESH_SESSION"),
    pollProcessingStatus: optionalBool("POLL_PROCESSING_STATUS"),
    maxPartHours: optionalInt("MAX_PART_HOURS"),
    overlapMinutes: optionalInt("OVERLAP_MINUTES"),
    splitThresholdHours: optionalInt("SPLIT_THRESHOLD_HOURS"),
    durationSeconds: optionalInt("DURATION_SECONDS"),
  });

  console.log("\n🏁 FINAL SUMMARY");
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error("💥 Job failed:", err);
  process.exit(1);
});
