/**
 * time.js — every date/time in this project is expressed in ONE display zone
 * (site.config.json → timezone, default Asia/Shanghai = 北京时间 / UTC+8).
 *
 * Data layer keeps absolute instants (UTC, from TVMaze airstamp) plus the
 * original source wall-clock for diagnostics. Everything user-visible — the
 * "today" window, day buckets, HH:mm labels, weekday, ICS, RSS — is derived
 * here, so there is exactly one conversion path and no second opinion.
 */

export const DISPLAY_TZ = 'Asia/Shanghai';
// where the airtime came from, used only as a fallback when no absolute instant exists
export const SOURCE_TZ = 'America/New_York';

const pad = (n) => String(n).padStart(2, '0');

const fmtCache = new Map();
function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** wall-clock parts of an instant in a given IANA zone */
export function partsInTZ(d, tz = DISPLAY_TZ) {
  const p = {};
  for (const { type, value } of formatter(tz).formatToParts(d)) p[type] = value;
  const date = `${p.year}-${p.month}-${p.day}`;
  const time = `${p.hour}:${p.minute}`;
  return {
    date, time,
    year: Number(p.year), month: Number(p.month), day: Number(p.day),
    hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second),
  };
}

/** offset of a zone at a given instant, in milliseconds (east positive) */
export function tzOffsetMs(d, tz = DISPLAY_TZ) {
  const p = partsInTZ(d, tz);
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const whole = Math.floor(d.getTime() / 1000) * 1000;
  return asUTC - whole;
}

/** YYYY-MM-DD of "today" in a zone */
export function dateInTZ(tz = DISPLAY_TZ, d = new Date()) {
  return partsInTZ(d, tz).date;
}

/** HH:mm of an instant in a zone */
export function timeInTZ(tz = DISPLAY_TZ, d = new Date()) {
  return partsInTZ(d, tz).time;
}

/** "2026-12-18 10:05" — build stamp shown in the footer */
export function stampInTZ(tz = DISPLAY_TZ, d = new Date()) {
  const p = partsInTZ(d, tz);
  return `${p.date} ${p.time}`;
}

/**
 * Wall clock → absolute instant. Solves for the UTC instant whose local time in
 * `tz` equals date+HH:mm, so DST transitions in the source zone (America/New_York)
 * are handled instead of assumed.
 */
export function zonedToUtc(dateISO, hhmm = '00:00', tz = DISPLAY_TZ) {
  const m = String(dateISO).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const t = String(hhmm).match(/^(\d{1,2}):(\d{2})/);
  if (!m || !t) return null;
  const want = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(t[1]), Number(t[2]));
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const off = tzOffsetMs(new Date(guess), tz);
    const next = want - off;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

/**
 * The one conversion used for display: an episode → 北京时间的 date + HH:mm.
 *
 *  1. absolute instant (air_at) → convert (authoritative)
 *  2. only the source wall clock (air_local_time) → interpret it in SOURCE_TZ,
 *     then convert (correct even across the US DST switch)
 *  3. only a source date → keep the date, no time (streaming drops have no
 *     airtime at all, and their release date is already the calendar date)
 */
export function episodeWhen(ep, displayTZ = DISPLAY_TZ, sourceTZ = SOURCE_TZ) {
  if (!ep) return null;
  let instant = null;
  if (ep.air_at) {
    const d = new Date(ep.air_at);
    if (!Number.isNaN(d.getTime())) instant = d;
  }
  if (!instant && ep.air_local_time && ep.air_date) {
    instant = zonedToUtc(ep.air_date, ep.air_local_time, sourceTZ);
  }
  if (instant) {
    const p = partsInTZ(instant, displayTZ);
    return { date: p.date, time: p.time, instant, exact: true };
  }
  if (ep.air_date) return { date: ep.air_date, time: '', instant: null, exact: false };
  return null;
}

/* ------------------------------------------------------------------ */
/* calendar helpers (date-only strings, timezone-free)                 */
/* ------------------------------------------------------------------ */
export function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

export const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function weekdayOf(iso) {
  return WEEK_CN[new Date(iso + 'T00:00:00Z').getUTCDay()];
}

export const monthOf = (iso) => iso.slice(0, 7);
export const dayOf = (iso) => iso.slice(8, 10);

export function fmtCN(iso) {
  const [y, m, d] = iso.split('-');
  return `${y}年${Number(m)}月${Number(d)}日`;
}

export function fmtShort(iso) {
  const [, m, d] = iso.split('-');
  return `${Number(m)}月${Number(d)}日`;
}

// detail schedule rows: keep the year visible so older past episodes stay legible
export function fmtShortYear(iso) {
  const [y, m, d] = iso.split('-');
  return `${y}年${Number(m)}月${Number(d)}日`;
}

export function relDay(today, iso) {
  const diff = daysBetween(today, iso);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  if (diff === -1) return '昨天';
  if (diff === -2) return '前天';
  return '';
}

export { pad };
