const GH_PAT = process.env.GH_PAT_GIST!;
const GIST_ID = process.env.STATE_GIST_ID!;
const FILENAME = "state.json";

export type State = {
  streamer: string;
  seen: Record<string, string>;           // ulid -> first-seen ISO
  uploads: Array<{
    ulid: string;
    videoId: string;
    videoUrl: string;
    title: string;
    uploadedAt: string;
  }>;
};

export async function loadState(defaultStreamer: string): Promise<State> {
  const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
    headers: {
      Authorization: `Bearer ${GH_PAT}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!res.ok) throw new Error(`Gist load HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const file = data.files?.[FILENAME];
  if (!file) {
    return { streamer: defaultStreamer, seen: {}, uploads: [] };
  }
  // Truncated files come back with `truncated: true` and a raw_url
  const content: string = file.truncated
    ? await (await fetch(file.raw_url)).text()
    : file.content;
  try {
    const parsed = JSON.parse(content) as State;
    parsed.seen ??= {};
    parsed.uploads ??= [];
    return parsed;
  } catch {
    return { streamer: defaultStreamer, seen: {}, uploads: [] };
  }
}

export async function saveState(state: State): Promise<void> {
  const body = {
    files: {
      [FILENAME]: { content: JSON.stringify(state, null, 2) },
    },
  };
  const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${GH_PAT}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Gist save HTTP ${res.status}: ${await res.text()}`);
}
