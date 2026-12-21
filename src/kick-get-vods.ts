const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type Vod = {
  uuid: string;            // Kick VOD UUID (video.uuid)
  isLive: boolean;         // top-level is_live
  durationSec: number;     // duration (ms) / 1000
  startTime: string;       // ISO with Z, UTC
  title: string;           // session_title
  displayName: string;     // capitalize(slug)
  slug: string;
};

async function tryFetchJson(url: string): Promise<{ ok: boolean; status: number; text: string }> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
    });
    return { ok: res.ok, status: res.status, text: await res.text() };
  } catch (e: any) {
    return { ok: false, status: 0, text: "" };
  }
}

async function fetchVideosApi(slug: string): Promise<any[]> {
  const apiUrl = `https://kick.com/api/v2/channels/${slug}/videos`;
  const attempts: Array<[string, string]> = [
    [apiUrl, "direct"],
    [`https://api.allorigins.win/raw?url=${encodeURIComponent(apiUrl)}`, "allorigins"],
  ];

  for (const [url, label] of attempts) {
    const r = await tryFetchJson(url);
    console.log(`🔎 [${label}] ${url.slice(0, 100)} → HTTP ${r.status} (${(r.text.length / 1024).toFixed(0)} KB)`);
    if (!r.ok || r.text.length < 200) continue;
    try {
      const parsed = JSON.parse(r.text);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.video?.uuid) {
        return parsed;
      }
    } catch {
      // fall through
    }
  }
  throw new Error(`Could not fetch VOD list for ${slug} from API`);
}

function normalizeStartTime(raw: string): string {
  // Kick returns "2026-12-20 18:55:16" — UTC, no T, no Z.
  // Normalize to "2026-12-20T18:55:16Z" so Date parsing is unambiguous.
  const trimmed = raw.trim().replace(" ", "T");
  return /[zZ]|[+-]\d\d:?\d\d$/.test(trimmed) ? trimmed : `${trimmed}Z`;
}

function capitalizeSlug(slug: string): string {
  if (!slug) return slug;
  return slug[0].toUpperCase() + slug.slice(1);
}

export async function getRecentVods(slug: string): Promise<Vod[]> {
  const raw = await fetchVideosApi(slug);
  const displayName = capitalizeSlug(slug);

  const vods: Vod[] = raw
    .filter((item: any) => item?.video?.uuid)
    .map((item: any): Vod => ({
      uuid: item.video.uuid,
      isLive: Boolean(item.is_live),
      durationSec: Math.round(Number(item.duration ?? 0) / 1000),
      startTime: normalizeStartTime(String(item.start_time ?? "")),
      title: String(item.session_title ?? ""),
      displayName,
      slug,
    }))
    .filter((v) => v.startTime.length > 0);

  vods.sort((a, b) => (a.startTime < b.startTime ? 1 : -1));

  if (vods.length === 0) {
    throw new Error(`Parsed 0 VODs for ${slug} — API shape may have changed`);
  }
  console.log(`📺 Found ${vods.length} VOD(s), newest: ${vods[0].startTime} (uuid ${vods[0].uuid})`);
  return vods;
}
