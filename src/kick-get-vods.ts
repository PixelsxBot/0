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

type FetchAttempt = {
  label: string;
  url: string;
  headers: Record<string, string>;
};

type FetchResult = {
  label: string;
  status: number;
  bytes: number;
  text: string;
};

async function tryFetchAttempt(attempt: FetchAttempt): Promise<FetchResult> {
  try {
    const res = await fetch(attempt.url, {
      headers: { "User-Agent": UA, ...attempt.headers },
    });
    const text = await res.text();
    return {
      label: attempt.label,
      status: res.status,
      bytes: text.length,
      text,
    };
  } catch (e: any) {
    return { label: attempt.label, status: 0, bytes: 0, text: "" };
  }
}

async function tryWithRetries(attempt: FetchAttempt): Promise<FetchResult> {
  const backoffsMs = [2000, 4000, 6000];
  let last: FetchResult = { label: attempt.label, status: 0, bytes: 0, text: "" };
  for (let i = 0; i <= backoffsMs.length; i++) {
    last = await tryFetchAttempt(attempt);
    if (last.status === 200 && last.bytes > 200) {
      return last;
    }
    if (i < backoffsMs.length) {
      console.log(
        `   ↻ retry ${i + 1}/3 after ${backoffsMs[i] / 1000}s (HTTP ${last.status}, ${last.bytes} B)`,
      );
      await new Promise((r) => setTimeout(r, backoffsMs[i]));
    }
  }
  return last;
}

/**
 * Parse the VOD array out of a response that may be:
 *   a) raw JSON (direct fetch, codetabs, corsproxy, cors-anywhere)
 *   b) wrapped in r.jina.ai's "reader" text output (Title:/URL Source: preamble)
 *   c) the rendered HTML of the /videos page (r.jina.ai with HTML format)
 *
 * In all cases, we're looking for an array whose entries contain "video":{"uuid":...}.
 */
function parseVodsFromResponse(text: string): any[] | null {
  // (a) raw JSON
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.video?.uuid) {
      return parsed;
    }
  } catch {
    // fall through
  }

  // (b) JSON embedded in a larger text blob (r.jina.ai reader output).
  // Find the first '[' that starts an array of objects and its matching last ']'.
  const firstBracket = text.indexOf("[");
  const lastBracket = text.lastIndexOf("]");
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    const slice = text.slice(firstBracket, lastBracket + 1);
    try {
      const parsed = JSON.parse(slice);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.video?.uuid) {
        return parsed;
      }
    } catch {
      // fall through — maybe the slice included extra junk before/after the real array
    }
  }

  // (c) HTML-rendered page — look for an embedded JSON array fragment.
  // The RSC payload contains `"video":{"...","uuid":"<uuid>","...","is_live":`...
  // Rather than reconstruct the array (complex), scan for the specific
  // per-object fields and build the minimal records we need.
  const uuidRe = /"uuid"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/gi;
  const matches: any[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = uuidRe.exec(text))) {
    const uuid = m[1];
    if (seen.has(uuid)) continue;
    // Look backwards/forwards in a generous window for the surrounding fields.
    const start = Math.max(0, m.index - 1500);
    const end = Math.min(text.length, m.index + 1500);
    const window = text.slice(start, end);
    const isLive = /"is_live"\s*:\s*(true|false)/.exec(window);
    const duration = /"duration"\s*:\s*(\d+)/.exec(window);
    const startTime = /"start_time"\s*:\s*"([^"]+)"/.exec(window);
    const title = /"session_title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(window);
    if (!isLive || !duration || !startTime) continue;
    seen.add(uuid);
    matches.push({
      is_live: isLive[1] === "true",
      duration: parseInt(duration[1], 10),
      start_time: startTime[1],
      session_title: title ? JSON.parse(`"${title[1]}"`) : "",
      video: { uuid },
    });
  }
  if (matches.length > 0) return matches;

  return null;
}

async function fetchVideosApi(slug: string): Promise<any[]> {
  const apiUrl = `https://kick.com/api/v2/channels/${slug}/videos`;

  const attempts: FetchAttempt[] = [
    {
      label: "direct",
      url: apiUrl,
      headers: { Accept: "application/json" },
    },
    {
      label: "r.jina.ai (text)",
      url: `https://r.jina.ai/${apiUrl}`,
      headers: { "X-Return-Format": "text", Accept: "text/plain" },
    },
    {
      label: "r.jina.ai (default)",
      url: `https://r.jina.ai/${apiUrl}`,
      headers: { Accept: "*/*" },
    },
    {
      label: "allorigins",
      url: `https://api.allorigins.win/raw?url=${encodeURIComponent(apiUrl)}`,
      headers: { Accept: "*/*" },
    },
    {
      label: "codetabs",
      url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(apiUrl)}`,
      headers: { Accept: "*/*" },
    },
    {
      label: "corsproxy.io",
      url: `https://corsproxy.io/?url=${encodeURIComponent(apiUrl)}`,
      headers: { Accept: "*/*" },
    },
    {
      label: "cors-anywhere",
      url: `https://cors-anywhere.herokuapp.com/${apiUrl}`,
      headers: { Accept: "*/*" },
    },
  ];

  // Two full passes over the chain — the second pass gives transient
  // proxy hiccups (like the 522 we saw from allorigins) a chance to clear.
  for (let pass = 1; pass <= 2; pass++) {
    console.log(`\n🔎 Discovery pass ${pass}/2`);
    for (const attempt of attempts) {
      const r = await tryWithRetries(attempt);
      const kb = (r.bytes / 1024).toFixed(1);
      console.log(`   [${r.label}] HTTP ${r.status} (${kb} KB)`);
      if (r.status === 200 && r.bytes > 200) {
        const vods = parseVodsFromResponse(r.text);
        if (vods) {
          console.log(`   ✅ Accepted ${vods.length} VOD(s) from [${r.label}]`);
          return vods;
        } else {
          console.log(`   ⚠️  [${r.label}] returned HTTP 200 but no valid VOD array — continuing`);
        }
      }
    }
    if (pass === 1) {
      console.log("   ⏳ All methods failed on pass 1 — waiting 10s before second pass...");
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }

  throw new Error(
    `Could not fetch VOD list for ${slug} from any of ${attempts.length} methods (2 passes). ` +
      `Check the log above for per-method HTTP statuses.`,
  );
}

function normalizeStartTime(raw: string): string {
  // Kick returns "2026-12-20 18:55:16" — UTC, no T, no Z.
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
    throw new Error(`Parsed 0 VODs for ${slug} — API response shape may have changed`);
  }
  console.log(`📺 Found ${vods.length} VOD(s), newest: ${vods[0].startTime} (uuid ${vods[0].uuid})`);
  return vods;
}
