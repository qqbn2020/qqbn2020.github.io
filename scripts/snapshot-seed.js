/**
 * snapshot-seed.js — one-time recovery tool to seed dist/ from the live site.
 *
 * Downloads every URL in the live sitemap.xml plus posters, ICS feeds and static
 * assets straight into dist/ (which is git-tracked as the permanent archive).
 * Run this only when bootstrapping a fresh clone or after the archive is lost:
 * normal builds are incremental and keep every page already in dist/.
 *
 * Safe to re-run: existing non-empty files are skipped (resumable).
 *
 * Usage:  node scripts/snapshot-seed.js [baseUrl]
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.argv[2] || 'https://qqbn2020.github.io').replace(/\/$/, '');
const ARCHIVE = path.resolve('dist');
const CONCURRENCY = 8;
const TIMEOUT_MS = 20000;
const RETRIES = 3;

const failed = [];
let ok = 0;
let skipped = 0;

function relToDest(rel) {
  return path.join(ARCHIVE, ...rel.split('/'));
}

async function downloadOne(item) {
  const dest = relToDest(item.rel);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) { skipped++; return; }
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      const res = await fetch(item.url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) throw new Error('empty body');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      ok++;
      return;
    } catch (e) {
      if (attempt === RETRIES) {
        failed.push({ url: item.url, rel: item.rel, err: e.message });
        return;
      }
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}

async function downloadAll(items, label) {
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const item = items[cursor++];
      await downloadOne(item);
    }
  }
  console.log(`${label}: ${items.length} files`);
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

/** Map a published URL to its dist-relative file path. */
function urlToRel(rawUrl) {
  const u = new URL(rawUrl, BASE + '/');
  let p = decodeURIComponent(u.pathname);
  if (p.startsWith('/')) p = p.slice(1);
  if (!p) p = 'index.html';
  else if (p.endsWith('/')) p += 'index.html';
  return p;
}

async function main() {
  fs.mkdirSync(ARCHIVE, { recursive: true });
  console.log(`seeding archive from ${BASE}`);

  // 1) sitemap -> every published page
  const sm = await fetch(`${BASE}/sitemap.xml`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!sm.ok) throw new Error(`sitemap HTTP ${sm.status}`);
  const xml = await sm.text();
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  const pages = [...new Set(locs)].map((url) => ({ url, rel: urlToRel(url) }));
  await downloadAll(pages, 'pages');

  // 2) static assets (small, always needed by archived HTML)
  const assets = ['assets/styles.css', 'assets/app.js', 'assets/favicon.svg', 'assets/wechat-qr.jpg']
    .map((rel) => ({ url: `${BASE}/${rel}`, rel }));
  await downloadAll(assets, 'assets');

  // 3) verification files served from site root
  const verify = ['BingSiteAuth.xml', 'google5c580508ec6f3a0f.html']
    .map((rel) => ({ url: `${BASE}/${rel}`, rel }));
  await downloadAll(verify, 'verify');

  // 4) data-driven resources: posters, per-title ICS, per-month ICS, all.ics
  try {
    const er = await fetch(`${BASE}/data/entries.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (er.ok) {
      const data = await er.json();
      const posters = new Set();
      const keys = new Set();
      const months = new Set();
      for (const e of data.entries || []) {
        if (e.poster && /^img\//.test(e.poster)) posters.add(e.poster);
        if (e.key) keys.add(e.key);
        if (e.date) months.add(e.date.slice(0, 7));
      }
      await downloadAll([...posters].map((rel) => ({ url: `${BASE}/${rel}`, rel })), 'posters');

      const ics = ['ics/all.ics', ...[...months].map((m) => `ics/${m}.ics`),
        ...[...keys].map((k) => `ics/${k}.ics`)];
      await downloadAll(ics.map((rel) => ({ url: `${BASE}/${rel}`, rel })), 'ics');
    }
  } catch (e) {
    console.log(`data resources skipped: ${e.message}`);
  }

  // 5) feeds and site-wide text files (all regenerated each build, kept for completeness)
  let indexNowKey = '';
  try {
    indexNowKey = JSON.parse(fs.readFileSync(path.resolve('site.config.json'), 'utf8')).indexNow?.key || '';
  } catch { /* optional */ }
  const misc = ['sitemap.xml', 'feed.xml', 'robots.txt'];
  if (indexNowKey) misc.push(`${indexNowKey}.txt`);
  await downloadAll(misc.map((rel) => ({ url: `${BASE}/${rel}`, rel })), 'misc');

  console.log(`\ndone · downloaded ${ok} · skipped ${skipped} · failed ${failed.length} → ${ARCHIVE}`);
  if (failed.length) {
    console.log('failed files (re-run to resume):');
    for (const f of failed.slice(0, 30)) console.log(`  ${f.rel}  (${f.err})`);
    if (failed.length > 30) console.log(`  ...and ${failed.length - 30} more`);
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
