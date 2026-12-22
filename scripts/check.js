/**
 * check.js — post-build sanity check.
 *
 *   node scripts/check.js [dist-dir]   (default: dist)
 *
 * Verifies required outputs, sitemap/feed integrity, that every internal link
 * resolves, that the data files are consistent and — most importantly — that
 * every displayed time really is 北京时间 (Asia/Shanghai) for its UTC instant.
 */
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(process.argv[2] || 'dist');
const CONFIG = JSON.parse(fs.readFileSync(path.resolve('site.config.json'), 'utf8'));
const DISPLAY_TZ = CONFIG.timezone || 'Asia/Shanghai';
const problems = [];
const notes = [];

// demo builds (dist-demo) legitimately hold 8 shows / 4 movies — the publish
// thresholds only apply to a real data build
let IS_DEMO = false;
try {
  IS_DEMO = JSON.parse(fs.readFileSync(path.join(DIR, 'data', 'health.json'), 'utf8')).demo === true;
} catch { /* health.json is checked separately */ }

// pages that legitimately have no SEO title/description of their own
const NO_HEAD = /(^|\/)(404\.html|google[0-9a-f]+\.html)$/i;

const REQUIRED = [
  'index.html', '404.html', 'sitemap.xml', 'robots.txt', 'feed.xml',
  'manifest.webmanifest', 'sw.js', 'ics/all.ics', 'ics/tv.ics', 'ics/movie.ics',
  'data/entries.json', 'data/search.json', 'data/health.json',
  'assets/styles.css', 'assets/app.js', 'assets/favicon.svg',
  'assets/wechat-qr.png',
  'assets/icon-192.png', 'assets/icon-512.png', 'assets/apple-touch-icon.png',
];

function fail(msg) { problems.push(msg); }
function isFile(rel) {
  const p = path.resolve(DIR, rel);
  if (!p.startsWith(DIR + path.sep) && p !== DIR) return false;
  try { return fs.statSync(p).isFile(); } catch { return false; }
}
function hasPage(rel) {
  if (isFile(rel)) return true;
  if (isFile(path.join(rel, 'index.html'))) return true;
  return false;
}
function read(rel) { return fs.readFileSync(path.join(DIR, rel), 'utf8'); }

if (!fs.existsSync(DIR)) {
  console.error(`check: directory not found: ${DIR}`);
  process.exit(1);
}

for (const f of REQUIRED) if (!isFile(f)) fail(`missing required file: ${f}`);

/* ---------- time helpers (independent of the build's own modules) ---------- */
const partsFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: DISPLAY_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function cnParts(date) {
  const p = {};
  for (const { type, value } of partsFmt.formatToParts(date)) p[type] = value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const todayCN = cnParts(new Date()).date;

/* ---------- sitemap ---------- */
if (isFile('sitemap.xml')) {
  const xml = read('sitemap.xml');
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  if (!locs.length) fail('sitemap.xml has no <loc> entries');
  if (CONFIG.maxSitemapUrls && locs.length > CONFIG.maxSitemapUrls) {
    fail(`sitemap has ${locs.length} URLs, above maxSitemapUrls=${CONFIG.maxSitemapUrls}`);
  }
  if (new Set(locs).size !== locs.length) fail('sitemap contains duplicate <loc> URLs');
  for (const loc of locs) {
    let pathname;
    try { pathname = decodeURIComponent(new URL(loc, 'https://example.invalid').pathname); }
    catch { fail(`invalid sitemap URL: ${loc}`); continue; }
    const rel = pathname.replace(/^\/+/, '');
    if (!hasPage(rel)) fail(`sitemap URL has no file: ${loc} → ${rel}`);
    const lastmod = xml.match(new RegExp(`<loc>${loc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</loc><lastmod>([^<]*)</lastmod>`));
    if (!lastmod || !/^\d{4}-\d{2}-\d{2}$/.test(lastmod[1])) fail(`bad lastmod for ${loc}`);
  }
}

/* ---------- internal links ---------- */
const htmlFiles = [];
(function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (ent.name !== 'img' && ent.name !== 'assets') walk(p); }
    else if (ent.name.endsWith('.html')) htmlFiles.push(p);
  }
})(DIR);

const titles = new Map();
const descs = new Map();
// Long titles/descriptions only cost a truncated search snippet, and long show
// names are unavoidable in the archive — report them, never fail the build.
const longTitle = [];
const longDesc = [];

for (const file of htmlFiles) {
  const rel = path.relative(DIR, file).replace(/\\/g, '/');
  const html = fs.readFileSync(file, 'utf8');

  const hasHead = !NO_HEAD.test(rel);
  const t = html.match(/<title>([^<]*)<\/title>/);
  if (!hasHead) { /* 404 and search-console verification files */ }
  else if (!t || !t[1].trim()) fail(`${rel}: missing <title>`);
  else {
    if (t[1].length > 60) longTitle.push(`${rel} (${t[1].length})`);
    const key = t[1].trim();
    if (titles.has(key)) fail(`duplicate <title> "${key}" in ${rel} and ${titles.get(key)}`);
    else titles.set(key, rel);
  }
  const d = html.match(/<meta name="description" content="([^"]*)"/);
  if (!hasHead) { /* see above */ }
  else if (!d) fail(`${rel}: missing meta description`);
  else {
    if (d[1].length > 160) longDesc.push(`${rel} (${d[1].length})`);
    if (!d[1].trim()) fail(`${rel}: empty meta description`);
  }

  for (const m of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    const raw = m[1].trim();
    if (!raw || /^(?:https?:|\/\/|mailto:|tel:|data:|javascript:|#|webcal:)/i.test(raw)) continue;
    let target = raw.split('#')[0].split('?')[0];
    if (!target) continue;
    try { target = decodeURIComponent(target); } catch { /* keep raw */ }
    const relTarget = target.startsWith('/')
      ? target.replace(/^\/+/, '')
      : path.relative(DIR, path.resolve(path.dirname(file), target)).replace(/\\/g, '/');
    if (relTarget.startsWith('..')) { fail(`link escapes site: ${rel} → ${raw}`); continue; }
    if (!hasPage(relTarget)) fail(`broken link: ${rel} → ${raw}`);
  }
}

/* ---------- data files ---------- */
let entries = [];
if (isFile('data/entries.json')) {
  try {
    const data = JSON.parse(read('data/entries.json'));
    entries = data.entries || [];
    if (data.today !== todayCN) {
      notes.push(`entries.json today=${data.today} (build ran on a different day than ${todayCN})`);
    }
    if (data.count !== entries.length) fail('entries.json count does not match entries.length');
    if (CONFIG.minEntries && !IS_DEMO && entries.length < CONFIG.minEntries) {
      fail(`only ${entries.length} entries, below minEntries=${CONFIG.minEntries}`);
    }
    // every timed entry must carry the 北京时间 rendering of its own UTC instant
    let checked = 0;
    for (const e of entries) {
      if (!e.air_at) {
        if (e.time) fail(`entry ${e.id} has a time but no air_at (cannot be timezone-accurate)`);
        continue;
      }
      const dt = new Date(e.air_at);
      if (isNaN(dt.getTime())) { fail(`entry ${e.id} has an unparsable air_at: ${e.air_at}`); continue; }
      const local = cnParts(dt);
      if (e.date !== local.date) fail(`entry ${e.id} date ${e.date} != 北京时间 ${local.date} of ${e.air_at}`);
      if (e.time && e.time !== local.time) fail(`entry ${e.id} time ${e.time} != 北京时间 ${local.time} of ${e.air_at}`);
      checked++;
    }
    notes.push(`${checked} timed entries verified against ${DISPLAY_TZ}`);
  } catch (e) {
    fail(`data/entries.json unreadable: ${e.message}`);
  }
}

if (isFile('data/search.json')) {
  try {
    const search = JSON.parse(read('data/search.json'));
    if (!Array.isArray(search)) fail('data/search.json is not an array');
    else {
      if (search.length < (CONFIG.minTitles || 0) && !IS_DEMO) fail(`search.json has ${search.length} titles, below minTitles=${CONFIG.minTitles}`);
      const bad = search.filter((it) => !it.t || !it.u || !it.k);
      if (bad.length) fail(`search.json has ${bad.length} entries missing t/u/k`);
      const keys = search.map((it) => it.k);
      if (new Set(keys).size !== keys.length) fail('search.json has duplicate keys');
    }
  } catch (e) {
    fail(`data/search.json unreadable: ${e.message}`);
  }
}

if (isFile('data/health.json')) {
  try {
    const h = JSON.parse(read('data/health.json'));
    if (!h.generated_at || Number.isNaN(new Date(h.generated_at).getTime())) fail('data/health.json has no valid generated_at');
  } catch (e) {
    fail(`data/health.json unreadable: ${e.message}`);
  }
}

/* ---------- ICS ---------- */
for (const ics of ['ics/all.ics', 'ics/tv.ics', 'ics/movie.ics']) {
  if (!isFile(ics)) continue;
  const text = read(ics);
  if (!text.startsWith('BEGIN:VCALENDAR')) fail(`${ics} missing VCALENDAR header`);
  if (!text.includes('X-WR-TIMEZONE:Asia/Shanghai')) fail(`${ics} should declare X-WR-TIMEZONE:Asia/Shanghai`);
  if (!/END:VCALENDAR\s*$/.test(text)) fail(`${ics} is truncated (no END:VCALENDAR)`);
  // split on any line ending: git normalises tracked .ics files to LF on checkout,
  // while a fresh build writes CRLF, so a hard-coded '\r\n' split would see a
  // single 300 KB "line" and fail on every archived calendar.
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (Buffer.byteLength(line, 'utf8') > 75) {
      fail(`${ics}:${i + 1} has a line longer than 75 octets (${Buffer.byteLength(line, 'utf8')})`);
      break;
    }
  }
  const uids = [...text.matchAll(/^UID:(.+)$/gm)].map((m) => m[1]);
  if (new Set(uids).size !== uids.length) fail(`${ics} has duplicate UIDs`);
  const starts = text.match(/^DTSTART[^:]*:(.+)$/gm) || [];
  if (!starts.length) fail(`${ics} has no events`);
  for (const line of starts) {
    const value = line.split(':').pop();
    // absolute UTC instant, or an all-day date — never a floating local time
    if (!/^\d{8}T\d{6}Z$/.test(value) && !/^\d{8}$/.test(value) && !/^;\d{8}$/.test(value)) {
      fail(`${ics} has a floating DTSTART (${value}); times must be absolute UTC or all-day`);
      break;
    }
  }
}

/* ---------- feed ---------- */
if (isFile('feed.xml')) {
  const feed = read('feed.xml');
  if (!feed.includes('<rss')) fail('feed.xml is not an RSS document');
  if (!feed.includes('atom:link')) fail('feed.xml has no atom:link self reference');
  for (const m of feed.matchAll(/<pubDate>([^<]+)<\/pubDate>/g)) {
    if (!/[+-]\d{4}$/.test(m[1]) && !/GMT$/.test(m[1])) {
      fail(`feed.xml pubDate without explicit zone: ${m[1]}`);
      break;
    }
  }
}

if (longTitle.length) {
  notes.push(`${longTitle.length} pages have a <title> over 60 chars (snippet truncation only) — e.g. ${longTitle.slice(0, 3).join(', ')}`);
}
if (longDesc.length) {
  notes.push(`${longDesc.length} pages have a description over 160 chars (snippet truncation only) — e.g. ${longDesc.slice(0, 3).join(', ')}`);
}

if (notes.length) for (const n of notes) console.log('note: ' + n);
if (problems.length) {
  console.error(`check failed (${problems.length}):`);
  for (const p of problems.slice(0, 30)) console.error('  - ' + p);
  if (problems.length > 30) console.error(`  ... and ${problems.length - 30} more`);
  // surface the reasons as GitHub annotations: the job log needs a signed-in
  // session, but annotations are readable through the public check-runs API.
  const escAnn = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  for (const p of problems.slice(0, 10)) console.log(`::error title=check.js::${escAnn(p)}`);
  process.exit(1);
}
console.log(`check ok: ${htmlFiles.length} html pages, ${entries.length} entries, all times in ${DISPLAY_TZ}`);
