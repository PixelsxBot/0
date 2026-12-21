// America/Chicago (Austin, UTC-06:00 standard / UTC-05:00 DST).
// Using Intl with timeZone gives correct DST handling automatically.

const TZ = "America/Chicago";

export function formatDateAndTime(iso: string) {
  const d = new Date(iso);

  // Weekday + long date, e.g. "Saturday, December 19, 2026"
  const longDate = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(d);

  // h:mmAM/PM, e.g. "12:55PM"
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(d)
    .replace(/\s/g, "");

  // YYYY-MM-DD for the title, in streamer's local zone
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);

  return { longDate, time, ymd };
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function buildTitle(opts: {
  displayName: string;     // e.g. "Asmongold"
  quality: string;         // e.g. "1080p"
  startTimeIso: string;
}): string {
  const { longDate, ymd } = formatDateAndTime(opts.startTimeIso);
  // "Asmongold Kick Stream 1080 2026-12-19" — strip the "p" from quality
  const q = opts.quality.replace(/p$/i, "");
  return `${opts.displayName} Kick Stream ${q} ${ymd}`;
}

export function buildDescription(opts: {
  startTimeIso: string;
  durationSec: number;
  vodUrl: string;
}): string {
  const { longDate, time } = formatDateAndTime(opts.startTimeIso);
  return [
    longDate,
    "start time of stream (local time) :",
    time,
    "duration of stream:",
    formatDuration(opts.durationSec),
    "kick stream url:",
    opts.vodUrl,
  ].join("\n");
}
