/**
 * indexnow.js — submit site URLs to IndexNow (api.indexnow.org, shared by
 * Bing / Yandex / Naver / Seznam / Yep and friends) so new day & title pages
 * get crawled quickly.
 *
 * Runs in CI *after* deployment: it fetches the live data/changed.txt (pages
 * rebuilt this run), falling back to the sitemap, and verifies the key file is
 * reachable before submitting. Intentionally never exits non-zero —
 * a push failure must not fail the deploy job.
 *
 *   node scripts/indexnow.js
 *
 * Env:
 *   SITE_URL      required — e.g. https://qqbn2020.github.io
 *   INDEXNOW_KEY  optional override; falls back to site.config.json indexNow.key
 */
import fs from 'node:fs';
import path from 'node:path';

const CONFIG = JSON.parse(fs.readFileSync(path.resolve('site.config.json'), 'utf8'));
const KEY = (process.env.INDEXNOW_KEY || CONFIG.indexNow?.key || '').trim();
const SITE_URL = (process.env.SITE_URL || '').replace(/\/$/, '');

const warn = (...a) => console.log('::warning::indexnow', ...a);
const log = (...a) => console.log('indexnow:', ...a);

if (!KEY) { warn('no key configured (site.config.json indexNow.key) — skipped'); process.exit(0); }
if (!SITE_URL) { warn('SITE_URL missing — skipped'); process.exit(0); }

const host = new URL(SITE_URL).host;
const keyLocation = `${SITE_URL}/${KEY}.txt`;

// everything below is best effort — an IndexNow hiccup must never fail the deploy
try {
  const check = await fetch(keyLocation);
  if (!check.ok || !(await check.text()).trim().startsWith(KEY)) {
    warn(`key file not live yet at ${keyLocation} — skipped, will retry next run`);
    process.exit(0);
  }
  log(`key file verified: ${keyLocation}`);

  // Prefer the build-generated list of pages that actually changed this run.
  // Fall back to the sitemap only when changed.txt is unavailable (older
  // deployments) — an empty list means "nothing changed", not "fetch all".
  let urls = [];
  let haveChangedList = false;
  const changedRes = await fetch(`${SITE_URL}/data/changed.txt`);
  if (changedRes.ok) {
    haveChangedList = true;
    urls = (await changedRes.text()).split('\n').map((s) => s.trim()).filter(Boolean)
      .map((rel) => `${SITE_URL}/${rel}`);
    log(`changed list: ${urls.length} urls`);
  }
  if (!haveChangedList) {
    const res = await fetch(`${SITE_URL}/sitemap.xml`);
    if (!res.ok) { warn(`sitemap fetch failed HTTP ${res.status} — skipped`); process.exit(0); }
    urls = [...(await res.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    log(`sitemap fallback: ${urls.length} urls`);
  }
  if (!urls.length) { warn('no changed URLs — skipped'); process.exit(0); }

  // Protocol limit: 10,000 URLs per request. Submit every URL in batches,
  // never silently drop the tail as the old slice(0, 10000) did.
  const BATCH = 10000;
  let accepted = 0;
  for (let i = 0; i < urls.length; i += BATCH) {
    const urlList = urls.slice(i, i + BATCH);
    const submit = await fetch('https://api.indexnow.org/IndexNow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host, key: KEY, keyLocation, urlList }),
    });
    if (submit.status === 200 || submit.status === 202) {
      accepted += urlList.length;
    } else {
      warn(`batch ${i / BATCH + 1} rejected HTTP ${submit.status}: ${(await submit.text().catch(() => '')).slice(0, 200)}`);
    }
  }
  log(`submitted ${accepted}/${urls.length} urls to ${host}`);
} catch (err) {
  warn('unexpected error, skipped:', err?.message || err);
}
process.exit(0);
