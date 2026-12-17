/**
 * check.js — lightweight post-build sanity check.
 *
 *   node scripts/check.js [dist-dir]   (default: dist)
 *
 * Verifies required outputs, that every sitemap URL has a file, and that
 * relative internal links in HTML resolve to existing files.
 */
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(process.argv[2] || 'dist');
const problems = [];
const REQUIRED = [
  'index.html', '404.html', 'sitemap.xml', 'robots.txt', 'feed.xml',
  'manifest.webmanifest', 'sw.js', 'ics/all.ics',
  'data/entries.json', 'data/search.json',
  'assets/styles.css', 'assets/app.js', 'assets/favicon.svg',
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

if (!fs.existsSync(DIR)) {
  console.error(`check: directory not found: ${DIR}`);
  process.exit(1);
}

for (const f of REQUIRED) if (!isFile(f)) fail(`missing required file: ${f}`);

// sitemap URLs → local files
if (isFile('sitemap.xml')) {
  const xml = fs.readFileSync(path.join(DIR, 'sitemap.xml'), 'utf8');
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  if (!locs.length) fail('sitemap.xml has no <loc> entries');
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

// internal links in HTML
const htmlFiles = [];
(function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (ent.name !== 'img' && ent.name !== 'assets') walk(p); }
    else if (ent.name.endsWith('.html')) htmlFiles.push(p);
  }
})(DIR);

for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');
  for (const m of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    const raw = m[1].trim();
    if (!raw || /^(?:https?:|\/\/|mailto:|tel:|data:|javascript:|#)/i.test(raw)) continue;
    let target = raw.split('#')[0].split('?')[0];
    if (!target) continue;
    try { target = decodeURIComponent(target); } catch { /* keep raw */ }
    const rel = target.startsWith('/')
      ? target.replace(/^\/+/, '')
      : path.relative(DIR, path.resolve(path.dirname(file), target)).replace(/\\/g, '/');
    if (rel.startsWith('..')) { fail(`link escapes site: ${path.relative(DIR, file)} → ${raw}`); continue; }
    if (!hasPage(rel)) fail(`broken link: ${path.relative(DIR, file)} → ${raw}`);
  }
}

// ICS sanity
for (const ics of ['ics/all.ics']) {
  if (!isFile(ics)) continue;
  const text = fs.readFileSync(path.join(DIR, ics), 'utf8');
  if (!text.startsWith('BEGIN:VCALENDAR')) fail(`${ics} missing VCALENDAR header`);
  if (text.includes('X-WR-TIMEZONE')) fail(`${ics} should not pin X-WR-TIMEZONE for floating times`);
  for (const line of text.split('\r\n')) {
    if (Buffer.byteLength(line, 'utf8') > 75) { fail(`${ics} has a line longer than 75 octets`); break; }
  }
}

if (problems.length) {
  console.error(`check failed (${problems.length}):`);
  for (const p of problems.slice(0, 30)) console.error('  - ' + p);
  if (problems.length > 30) console.error(`  ... and ${problems.length - 30} more`);
  process.exit(1);
}
console.log(`check ok: ${htmlFiles.length} html pages, required outputs and internal links verified`);
