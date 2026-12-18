/**
 * ics.js — one iCalendar writer for the whole project.
 *
 * Times are emitted as absolute UTC instants (`...Z`), because every event now
 * carries a real instant derived from 北京时间. A calendar app renders that
 * instant in its own zone, so a Chinese viewer sees exactly the 北京时间 shown
 * on the site, and a viewer abroad sees the same moment in their time — no
 * floating wall-clock ambiguity, no VTIMEZONE table to keep in sync.
 *
 * Events that only have a date (streaming drops without an airtime) stay
 * all-day on the 北京时间 date.
 */

import { addDays } from './time.js';

export function icsEscape(s = '') {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

/** RFC 5545 §3.1 — no content line longer than 75 octets, continuation = leading space */
export function foldLine(line) {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch, 'utf8') > 75) {
      out.push(cur);
      cur = ' ' + ch;
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.join('\r\n');
}

const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const dateStamp = (iso) => iso.replace(/-/g, '');

/**
 * @param {object} e entry: { id, type, title, sub, epTitle, date, time, airAt, runtime, raw }
 * @param {object} opt { host, siteUrl, dtstamp }
 */
export function icsEvent(e, { host = 'tv-date.local', siteUrl = '', dtstamp } = {}) {
  const stamp = dtstamp || utcStamp(Date.now());
  const summary = e.type === 'movie'
    ? `[电影] ${e.title}`
    : `[剧] ${e.title} ${e.sub}${e.epTitle ? ' ' + e.epTitle : ''}`;
  const minutes = Number(e.runtime) > 0 ? Number(e.runtime) : 60;

  let when;
  const start = e.airAt ? new Date(e.airAt) : null;
  if (start && !Number.isNaN(start.getTime())) {
    when = [
      `DTSTART:${utcStamp(start.getTime())}`,
      `DTEND:${utcStamp(start.getTime() + minutes * 60000)}`,
    ];
  } else {
    // all-day: DTEND is exclusive per RFC 5545
    when = [
      `DTSTART;VALUE=DATE:${dateStamp(e.date)}`,
      `DTEND;VALUE=DATE:${dateStamp(addDays(e.date, 1))}`,
    ];
  }

  const desc = [
    e.platform ? `平台：${e.platform}` : '',
    e.time ? `北京时间：${e.date} ${e.time}` : `日期：${e.date}（北京时间）`,
    e.overview ? '' : '',
  ].filter(Boolean).join(' / ');

  const lines = [
    'BEGIN:VEVENT',
    `UID:${e.id}@${host}`,
    `DTSTAMP:${stamp}`,
    ...when,
    `SUMMARY:${icsEscape(summary)}`,
    `DESCRIPTION:${icsEscape((desc + (e.overview ? ' / ' + String(e.overview).slice(0, 200) : '')).slice(0, 320))}`,
    `CATEGORIES:${e.type === 'movie' ? '电影' : '剧集'}`,
  ];
  if (siteUrl && e.url) lines.push(`URL:${siteUrl.replace(/\/$/, '')}/${e.url}`);
  lines.push('END:VEVENT');
  return lines.map(foldLine).join('\r\n');
}

export function icsCalendar(name, entries, opt = {}) {
  const head = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//tv-date//TV & Movie Calendar//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEscape(name)}`,
    // informational only: every DTSTART carries an explicit UTC instant
    'X-WR-TIMEZONE:Asia/Shanghai',
    'REFRESH-INTERVAL;VALUE=DURATION:PT12H',
  ].map(foldLine).join('\r\n');
  const stamp = opt.dtstamp || utcStamp(Date.now());
  const body = entries.map((e) => icsEvent(e, { ...opt, dtstamp: stamp })).join('\r\n');
  const tail = ['END:VCALENDAR'].join('\r\n');
  return head + '\r\n' + (body ? body + '\r\n' : '') + tail + '\r\n';
}
