// Trigger.dev wrapper removed. Exported as a plain async function.
// logger → console. All logic unchanged.

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const RES_BY_QUALITY: Record<string, string> = {
  "1080p": "1920x1080",
  "720p": "1280x720",
  "480p": "852x480",
  "360p": "640x360",
  "160p": "284x160",
};

type Payload = {
  vodPageUrl: string;
  preferredQuality?: "1080p" | "720p" | "480p" | "360p" | "160p";
};

function parseKickUrl(url: string) {
  const m = url.match(/kick\.com\/([^/]+)\/videos\/([a-f0-9-]+)/i);
  if (!m) throw new Error("Invalid Kick VOD URL");
  return { slug: m[1], ulid: m[2] };
}

function extractMasterUrl(text: string): string | null {
  let m = text.match(
    /<meta[^>]*?property=["']og:video["'][^>]*?content=["']([^"']+)["']/,
  );
  if (m) return m[1].replace(/&amp;/g, "&");

  m = text.match(
    /(https:\/\/stream\.kick\.com\/[^\s"'<>\\)]+?\/master\.m3u8)/,
  );
  if (m) return m[1];

  m = text.match(
    /"recording_url"\s*:\s*"(https:[^"]*?master\.m3u8)"/,
  );
  if (m) return m[1].replace(/\\\//g, "/");

  return null;
}

async function tryFetch(
  url: string,
  headers: Record<string, string>,
  label: string,
): Promise<{ ok: boolean; status: number; text: string }> {
  console.log(`🔎 ${label}`);
  console.log(`   ${url.length > 140 ? url.slice(0, 140) + "…" : url}`);
  try {
    const res = await fetch(url, { headers });
    const text = await res.text();
    const cf = /cloudflare|cf-ray|attention required|just a moment/i.test(
      text.slice(0, 500),
    );
    console.log(
      `   → HTTP ${res.status} • ${(text.length / 1024).toFixed(1)} KB${cf ? " • Cloudflare" : ""}`,
    );
    return { ok: res.ok, status: res.status, text };
  } catch (e: any) {
    console.log(`   → fetch error: ${e.message}`);
    return { ok: false, status: 0, text: "" };
  }
}

async function resolveVariant(
  masterUrl: string,
  targetRes: string,
  quality: string,
) {
  console.log(`\n📋 Fetching master.m3u8...`);
  console.log(`   ${masterUrl}`);
  const res = await fetch(masterUrl, {
    headers: { "User-Agent": UA },
  });
  if (!res.ok) throw new Error(`Master HTTP ${res.status}`);
  const lines = (await res.text()).split("\n").map((l) => l.trim());

  let variantPath: string | null = null;
  let bandwidth = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes(`RESOLUTION=${targetRes}`)) continue;
    const bw = lines[i].match(/BANDWIDTH=(\d+)/)?.[1];
    bandwidth = bw ? parseInt(bw, 10) : 0;
    for (let j = i + 1; j < lines.length; j++) {
      const cand = lines[j];
      if (cand && !cand.startsWith("#")) {
        variantPath = cand;
        break;
      }
    }
    if (variantPath) break;
  }
  if (!variantPath) throw new Error(`${quality} (${targetRes}) not in master`);

  const variantUrl = new URL(variantPath, masterUrl).toString();
  console.log(`   Variant : ${variantUrl}`);
  console.log(`   Bandwidth: ${(bandwidth / 1000).toFixed(0)} kbps`);

  console.log(`\n🧪 Testing liveness...`);
  const vRes = await fetch(variantUrl, { headers: { "User-Agent": UA } });
  if (!vRes.ok) throw new Error(`Variant HTTP ${vRes.status}`);
  const segs = (await vRes.text())
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (segs.length === 0) throw new Error("Variant has no segments");

  const firstSegUrl = new URL(segs[0], variantUrl).toString();
  const segRes = await fetch(firstSegUrl, {
    headers: { "User-Agent": UA, Range: "bytes=0-1023" },
  });
  if (!segRes.ok && segRes.status !== 206) {
    throw new Error(`First segment HTTP ${segRes.status}`);
  }
  await segRes.arrayBuffer();

  const hasExtensionless = segs.some((s) => {
    const clean = s.split("?")[0];
    return !/\.(ts|m4s|mp4|aac)(\/|$)/i.test(clean);
  });

  console.log(`   Segments : ${segs.length}`);
  console.log(
    `   First seg: ${firstSegUrl.slice(0, 110)}${firstSegUrl.length > 110 ? "…" : ""}`,
  );
  console.log(`   Extensionless: ${hasExtensionless}`);
  console.log(`\n✅ All checks passed`);

  return {
    m3u8Url: variantUrl,
    masterUrl,
    quality,
    resolution: targetRes,
    bandwidthBps: bandwidth,
    segmentCount: segs.length,
    firstSegmentUrl: firstSegUrl,
    hasExtensionlessSegments: hasExtensionless,
    alive: true,
  };
}

export async function getM3u8(payload: Payload) {
  const { vodPageUrl, preferredQuality = "1080p" } = payload;
  const { slug, ulid } = parseKickUrl(vodPageUrl);
  const targetRes = RES_BY_QUALITY[preferredQuality];
  if (!targetRes) throw new Error(`Unknown quality: ${preferredQuality}`);

  console.log("🎬 Kick VOD → m3u8 extractor (proxy-aware)");
  console.log(`   Page URL : ${vodPageUrl}`);
  console.log(`   Slug     : ${slug}`);
  console.log(`   VOD ULID : ${ulid}`);
  console.log(`   Quality  : ${preferredQuality} (${targetRes})`);

  let masterUrl: string | null = null;
  let source: string | null = null;

  // Try 1: direct HTML fetch
  const direct = await tryFetch(
    vodPageUrl,
    {
      "User-Agent": UA,
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
    "Try 1 — direct HTML",
  );
  if (direct.ok) {
    masterUrl = extractMasterUrl(direct.text);
    if (masterUrl) source = "direct HTML";
  }

  // Try 2: r.jina.ai with HTML output
  if (!masterUrl) {
    const jinaHtml = await tryFetch(
      `https://r.jina.ai/${vodPageUrl}`,
      {
        "User-Agent": UA,
        "X-Return-Format": "html",
      },
      "Try 2 — r.jina.ai (HTML)",
    );
    if (jinaHtml.ok) {
      masterUrl = extractMasterUrl(jinaHtml.text);
      if (masterUrl) source = "r.jina.ai HTML";
    }
  }

  // Try 3: r.jina.ai default (markdown)
  if (!masterUrl) {
    const jinaMd = await tryFetch(
      `https://r.jina.ai/${vodPageUrl}`,
      { "User-Agent": UA },
      "Try 3 — r.jina.ai (default)",
    );
    if (jinaMd.ok) {
      masterUrl = extractMasterUrl(jinaMd.text);
      if (masterUrl) source = "r.jina.ai markdown";
    }
  }

  // Try 4: allorigins proxy
  if (!masterUrl) {
    const allorigins = await tryFetch(
      `https://api.allorigins.win/raw?url=${encodeURIComponent(vodPageUrl)}`,
      { "User-Agent": UA },
      "Try 4 — allorigins.win",
    );
    if (allorigins.ok) {
      masterUrl = extractMasterUrl(allorigins.text);
      if (masterUrl) source = "allorigins.win";
    }
  }

  if (!masterUrl) {
    throw new Error(
      `Could not extract master.m3u8 from any source. ` +
        `All 4 attempts (direct, r.jina.ai×2, allorigins) failed. ` +
        `Manual option: open VOD page in browser, Ctrl+U, search for "master.m3u8", copy URL.`,
    );
  }

  console.log(`\n✅ Got master URL from: ${source}`);
  console.log(`   ${masterUrl}`);

  const result = await resolveVariant(
    masterUrl,
    targetRes,
    preferredQuality,
  );

  return {
    ...result,
    source,
    pageUrl: vodPageUrl,
    vodUlid: ulid,
    streamer: slug,
  };
}
