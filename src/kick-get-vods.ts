const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type Vod = {
  id: string;              // ULID
  isLive: boolean;
  durationSec: number;
  startTime: string;       // ISO
  endTime?: string;        // ISO
  title: string;
  displayName: string;     // channel.username
  slug: string;            // channel.slug
};

async function tryFetch(url: string, headers: Record<string, string>) {
  try {
    const res = await fetch(url, { headers });
    return { ok: res.ok, status: res.status, text: await res.text() };
  } catch (e: any) {
    return { ok: false, status: 0, text: "" };
  }
}

async function fetchVideosPage(slug: string): Promise<string> {
  const pageUrl = `https://kick.com/${slug}/videos`;
  const attempts: Array<[string, Record<string, string>]> = [
    [
      pageUrl,
      { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
    ],
    [
      `https://r.jina.ai/${pageUrl}`,
      { "User-Agent": UA, "X-Return-Format": "html" },
    ],
    [`https://r.jina.ai/${pageUrl}`, { "User-Agent": UA }],
    [
      `https://api.allorigins.win/raw?url=${encodeURIComponent(pageUrl)}`,
      { "User-Agent": UA },
    ],
  ];

  for (const [url, hdrs] of attempts) {
    const r = await tryFetch(url, hdrs);
    console.log(`🔎 ${url.slice(0, 100)} → HTTP ${r.status} (${(r.text.length / 1024).toFixed(0)} KB)`);
    if (r.ok && /"is_live"\s*:/.test(r.text)) return r.text;
  }
  throw new Error(`Could not fetch /videos page for ${slug} from any source`);
}

// The Next.js RSC payload embeds the VOD list as JSON with objects that have
// "id": "<ulid>", "is_live": true|false, "duration": <int>, "start_time": ...,
// "channel": {"slug": "...", "username": "..."}. We scan for those objects.
export function parseVodsFromPage(html: string): Vod[] {
  const vods: Vod[] = [];
  const seen = new Set<string>();

  // Each video object starts with "channel":{...} and includes the fields below.
  // Regex is intentionally loose: we find every "<ulid>" + capture its object's
  // nearby fields by scanning backwards/forwards from "id":"<ulid>".
  const idRe = /"(?:id|video_id)"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/gi;

  let m: RegExpExecArray | null;
  while ((m = idRe.exec(html))) {
    const id = m[1];
    if (seen.has(id)) continue;

    // Grab a generous window around the id match and parse the object.
    const start = Math.max(0, m.index - 800);
    const end = Math.min(html.length, m.index + 1200);
    const window = html.slice(start, end);

    // Extract fields with simple regexes — they live in the same object.
    const isLive = /"is_live"\s*:\s*(true|false)/.exec(window);
    const duration = /"duration"\s*:\s*(\d+)/.exec(window);
    const startTime = /"start_time"\s*:\s*"([^"]+)"/.exec(window);
    const endTime = /"end_time"\s*:\s*"([^"]+)"/.exec(window);
    const title = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(window);
    const username = /"username"\s*:\s*"([^"]+)"/.exec(window);
    const slugMatch = /"slug"\s*:\s*"([^"]+)"/.exec(window);

    if (!isLive || !duration || !startTime || !title || !username) continue;

    seen.add(id);
    vods.push({
      id,
      isLive: isLive[1] === "true",
      durationSec: parseInt(duration[1], 10),
      startTime: startTime[1],
      endTime: endTime?.[1],
      title: JSON.parse(`"${title[1]}"`),   // unescape
      displayName: username[1],
      slug: slugMatch?.[1] ?? "",
    });
  }

  // Newest first
  vods.sort((a, b) => (a.startTime < b.startTime ? 1 : -1));
  return vods;
}

export async function getRecentVods(slug: string): Promise<Vod[]> {
  const html = await fetchVideosPage(slug);
  const vods = parseVodsFromPage(html);
  if (vods.length === 0) throw new Error("Parsed 0 VODs — page structure may have changed");
  console.log(`📺 Found ${vods.length} VOD(s), newest: ${vods[0].startTime}`);
  return vods;
}
