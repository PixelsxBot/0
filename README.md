# Kick VOD → YouTube (GitHub Actions)

Runs once per day on demand. Free. No card required.

## 1. Create the repository (public recommended)

GitHub Actions is **unlimited** for public repos. Your YouTube credentials live in
GitHub Secrets, not in the code — a public repo is safe.

## 2. Upload these files

Keep the folder structure exactly as shown (the workflow file **must** be at
`.github/workflows/upload.yml`).

## 3. Add 3 repository secrets

Settings → Secrets and variables → Actions → New repository secret:

| Name                    | Value                                   |
| ----------------------- | --------------------------------------- |
| `YOUTUBE_CLIENT_ID`     | Your Google OAuth client ID             |
| `YOUTUBE_CLIENT_SECRET` | Your Google OAuth client secret         |
| `YOUTUBE_REFRESH_TOKEN` | Your long-lived YouTube refresh token   |

## 4. Run it

Actions → **Kick VOD → YouTube** → **Run workflow**. Fill the form:

- `vod_page_url` — full Kick VOD page URL, **or**
- `m3u8_url` — direct m3u8 URL (skips the resolver step)
- `video_title` — required
- `video_description`, `privacy_status`, `preferred_quality` — optional

Click **Run workflow**. Watch the log live.

## Optional environment overrides

Add these as **GitHub Secrets** (any of them; defaults from the code apply if
missing):

| Name                     | Default | Meaning                                |
| ------------------------ | ------- | -------------------------------------- |
| `CHUNK_SIZE_MB`          | `256`   | Upload chunk size                      |
| `FORCE_FRESH_SESSION`    | `true`  | `true` = never resume saved session    |
| `POLL_PROCESSING_STATUS` | `false` | `true` = poll YouTube after upload     |
| `MAX_PART_HOURS`         | `10`    | Max length per part when splitting     |
| `OVERLAP_MINUTES`        | `10`    | Overlap between split parts            |
| `SPLIT_THRESHOLD_HOURS`  | `10`    | Only split if VOD longer than this     |
| `DURATION_SECONDS`       | (auto)  | Skip ffprobe and pass duration manually|

> ⚠️ To use any of the above, add them under the `env:` block of the
> **Run uploader** step. They are read from `process.env` by `src/index.ts`.

## Known limits

- **6-hour job limit.** Your runs take ~20 min on Trigger.dev; even a slow
  GitHub runner finishing in 1–2 h is well under this.
- **No resume between runs.** If a run fails mid-upload, re-running starts a new
  YouTube video (the old partial session is abandoned). This matches your
  current Trigger.dev `forceFreshSession = true` behavior.
- **30 GB+ VODs** stream through ffmpeg without ever touching disk — same as
  your current pipeline.
