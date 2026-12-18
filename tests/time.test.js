import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DISPLAY_TZ, SOURCE_TZ, pad, partsInTZ, dateInTZ, timeInTZ, stampInTZ,
  zonedToUtc, episodeWhen, addDays, daysBetween, weekdayOf, monthOf,
  fmtCN, fmtShort, relDay,
} from '../scripts/time.js';
import { icsEscape, foldLine, icsEvent, icsCalendar } from '../scripts/ics.js';

const at = (iso) => new Date(iso);

test('timezone constants: display in China, source in US Eastern', () => {
  assert.equal(DISPLAY_TZ, 'Asia/Shanghai');
  assert.equal(SOURCE_TZ, 'America/New_York');
});

test('dateInTZ / timeInTZ read Asia/Shanghai regardless of the host zone', () => {
  // 2026-12-17T02:00Z = 10:00 Beijing, but still 2026-12-16 21:00 in New York
  const d = at('2026-12-17T02:00:00Z');
  assert.equal(dateInTZ(DISPLAY_TZ, d), '2026-12-17');
  assert.equal(timeInTZ(DISPLAY_TZ, d), '10:00');
  assert.equal(dateInTZ(SOURCE_TZ, d), '2026-12-16');
  assert.equal(timeInTZ(SOURCE_TZ, d), '21:00');
});

test('day boundary: 16:00Z is already tomorrow in Beijing', () => {
  assert.equal(dateInTZ(DISPLAY_TZ, at('2026-12-17T15:59:00Z')), '2026-12-17');
  assert.equal(dateInTZ(DISPLAY_TZ, at('2026-12-17T16:00:00Z')), '2026-12-18');
});

test('zonedToUtc resolves the US Eastern wall clock across both DST switches', () => {
  assert.equal(zonedToUtc('2026-12-15', '21:00', SOURCE_TZ).toISOString(), '2026-12-16T02:00:00.000Z');
  assert.equal(zonedToUtc('2026-07-15', '21:00', SOURCE_TZ).toISOString(), '2026-07-16T01:00:00.000Z');
  assert.equal(zonedToUtc('2026-03-07', '21:00', SOURCE_TZ).toISOString(), '2026-03-08T02:00:00.000Z');
  assert.equal(zonedToUtc('2026-03-08', '21:00', SOURCE_TZ).toISOString(), '2026-03-09T01:00:00.000Z');
  assert.equal(zonedToUtc('2026-10-31', '21:00', SOURCE_TZ).toISOString(), '2026-11-01T01:00:00.000Z');
  assert.equal(zonedToUtc('2026-11-01', '21:00', SOURCE_TZ).toISOString(), '2026-11-02T02:00:00.000Z');
});

test('episodeWhen prefers the absolute instant', () => {
  const w = episodeWhen({ air_at: '2026-12-17T02:00:00Z', air_date: '2026-12-16', air_local_time: '21:00' });
  assert.equal(w.date, '2026-12-17');
  assert.equal(w.time, '10:00');
  assert.equal(w.instant.toISOString(), '2026-12-17T02:00:00.000Z');
});

test('episodeWhen falls back to the source wall clock', () => {
  const fb = episodeWhen({ air_date: '2026-12-16', air_local_time: '21:00' });
  assert.equal(fb.date, '2026-12-17');
  assert.equal(fb.time, '10:00');
});

test('episodeWhen keeps a dateless airtime as a plain date (streaming drops)', () => {
  const w = episodeWhen({ air_date: '2026-12-16' });
  assert.equal(w.date, '2026-12-16');
  assert.equal(w.time, '');
  assert.equal(w.instant, null);
});

test('addDays / daysBetween are calendar math without DST drift', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(daysBetween('2026-12-18', '2026-12-25'), 7);
  assert.equal(daysBetween('2026-12-25', '2026-12-18'), -7);
});

test('weekday / month / formatting helpers', () => {
  assert.equal(weekdayOf('2026-12-18'), '周五');
  assert.equal(weekdayOf('2026-12-20'), '周日');
  assert.equal(monthOf('2026-12-18'), '2026-12');
  assert.equal(fmtCN('2026-12-18'), '2026年12月18日');
  assert.equal(fmtShort('2026-12-05'), '12月5日');
  assert.equal(pad(7), '07');
});

test('relDay covers 前天 through 后天', () => {
  const today = '2026-12-18';
  assert.equal(relDay(today, '2026-12-16'), '前天');
  assert.equal(relDay(today, '2026-12-17'), '昨天');
  assert.equal(relDay(today, '2026-12-18'), '今天');
  assert.equal(relDay(today, '2026-12-19'), '明天');
  assert.equal(relDay(today, '2026-12-20'), '后天');
  assert.equal(relDay(today, '2026-12-25'), '');
});

test('stampInTZ renders a Beijing wall clock', () => {
  assert.equal(stampInTZ(DISPLAY_TZ, at('2026-12-17T18:30:00Z')), '2026-12-18 02:30');
});

test('partsInTZ exposes stable numeric parts', () => {
  const p = partsInTZ(at('2026-12-17T18:30:00Z'), DISPLAY_TZ);
  assert.equal(p.year, 2026);
  assert.equal(p.month, 12);
  assert.equal(p.day, 18);
  assert.equal(p.hour, 2);
  assert.equal(p.minute, 30);
  assert.equal(p.date, '2026-12-18');
  assert.equal(p.time, '02:30');
});

test('icsEscape escapes the RFC 5545 specials', () => {
  assert.equal(icsEscape('a,b;c\\d'), 'a\\,b\\;c\\\\d');
  assert.equal(icsEscape('line1\nline2'), 'line1\\nline2');
});

test('foldLine keeps every physical line under 76 octets, multibyte safe', () => {
  const line = 'DESCRIPTION:' + '追剧日历'.repeat(40);
  const folded = foldLine(line);
  const parts = folded.split('\r\n');
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(Buffer.byteLength(p, 'utf8') <= 75, `too long: ${p}`);
  for (const p of parts.slice(1)) assert.ok(p.startsWith(' '));
  assert.equal(folded.replace(/\r\n /g, ''), line);
});

test('timed event writes an absolute UTC instant', () => {
  const ev = icsEvent({
    id: 'tv-1-2026-12-17', type: 'tv', title: '示例剧', sub: 'S01E01', epTitle: '试播',
    date: '2026-12-17', time: '22:00', airAt: '2026-12-17T14:00:00.000Z', runtime: 45,
    url: 'title/tv-1/index.html', platform: 'NBC',
  }, { siteUrl: 'https://example.com', host: 'tv-date' });
  assert.match(ev, /DTSTART:20261217T140000Z/);
  assert.match(ev, /DTEND:20261217T144500Z/);
  assert.match(ev, /URL:https:\/\/example\.com\/title\/tv-1\/index\.html/);
  assert.match(ev, /BEGIN:VEVENT[\s\S]*END:VEVENT/);
  assert.match(ev, /北京时间：2026-12-17 22:00/);
});

test('date-only event stays an all-day event', () => {
  const ev = icsEvent({
    id: 'mv-1', type: 'movie', title: '示例电影', date: '2026-12-18', time: '', runtime: 0,
  }, { host: 'tv-date' });
  assert.match(ev, /DTSTART;VALUE=DATE:20261218/);
  assert.match(ev, /DTEND;VALUE=DATE:20261219/);
});

test('calendar declares the Beijing zone, folds every line and closes properly', () => {
  const cal = icsCalendar('测试', [
    { id: 'a', type: 'tv', title: 'A', sub: 'S01E01', epTitle: '很长很长的标题'.repeat(6), date: '2026-12-17', time: '22:00', airAt: '2026-12-17T14:00:00.000Z', runtime: 30 },
    { id: 'b', type: 'movie', title: 'B', date: '2026-12-19' },
  ], { siteUrl: 'https://example.com' });
  assert.match(cal, /^BEGIN:VCALENDAR/);
  assert.match(cal, /X-WR-TIMEZONE:Asia\/Shanghai/);
  assert.equal((cal.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.ok(cal.endsWith('END:VCALENDAR\r\n'));
  for (const line of cal.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75);
});
