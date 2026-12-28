/**
 * build.js — turn data/raw.json into a fully static site in dist/
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadEnv } from './tmdb.js';
import {
  DISPLAY_TZ, dateInTZ, stampInTZ, episodeWhen, addDays, daysBetween,
  monthOf, dayOf, weekdayOf, fmtCN, fmtShort, relDay as relDayIn, WEEK_CN,
} from './time.js';
import { icsCalendar } from './ics.js';

loadEnv();

const CONFIG = JSON.parse(fs.readFileSync(path.resolve('site.config.json'), 'utf8'));
const RAW = JSON.parse(fs.readFileSync(path.resolve('data/raw.json'), 'utf8'));

// optional image encoder: converts mirrored posters to WebP; falls back to JPEG
let sharp = null;
try { sharp = (await import('sharp')).default; } catch { /* sharp not installed */ }

// content-hashed asset query so a cached styles.css can never serve stale CSS
const ASSET_VER = (() => {
  const h = crypto.createHash('sha1');
  for (const f of ['styles.css', 'app.js', 'sw.js']) h.update(fs.readFileSync(path.resolve('assets', f)));
  return h.digest('hex').slice(0, 8);
})();

const SITE_URL = (process.env.SITE_URL || '').replace(/\/$/, '');
// Every user-visible date/time on this site is 北京时间 (Asia/Shanghai).
const TZ = CONFIG.timezone || DISPLAY_TZ;
// where airtimes come from, only used when an episode has no absolute instant
const SOURCE_TZ = CONFIG.sourceTimezone || 'America/New_York';
const TODAY = RAW.window?.today || dateInTZ(TZ);
// generated_at is a UTC instant; its 北京时间 calendar date is what belongs in
// the sitemap, otherwise pages get a lastmod a day early for the whole CN morning.
const GENERATED_DATE = dateInTZ(TZ, new Date(RAW.generated_at));
// fetch queries a wider US-date window (±1 day) so boundary episodes are not lost
// after the 北京时间 conversion; everything published is clipped to this window.
const START = RAW.window?.start || addDays(TODAY, -(CONFIG.window?.back ?? 3));
const END = RAW.window?.end || addDays(TODAY, CONFIG.window?.forward ?? 42);
const inWindowDate = (d) => !!d && d >= START && d <= END;
// Demo builds go to a throwaway directory so they never pollute the git-tracked
// dist/ archive. Real builds write to dist/ incrementally (old pages are kept).
const DIST = path.resolve(RAW.demo ? 'dist-demo' : 'dist');
const LASTMOD_FILE = path.join(DIST, 'data', 'lastmod.json');

// lastmod history: url → { h: content fingerprint, m: YYYY-MM-DD }
let lastmodMap = {};
try {
  if (fs.existsSync(LASTMOD_FILE)) lastmodMap = JSON.parse(fs.readFileSync(LASTMOD_FILE, 'utf8')) || {};
} catch { /* start fresh */ }

/* ------------------------------------------------------------------ */
/* utils                                                               */
/* ------------------------------------------------------------------ */
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const oneLine = (s = '') => String(s).replace(/\s+/g, ' ').trim();

function slugify(s) {
  const out = String(s || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return out || 'x';
}

// slugify strips non-ASCII, so Chinese platform names ("院线") would all collapse to
// "x" and overwrite each other — override known names, hash the rest
const PLATFORM_SLUG_OVERRIDES = { '院线': 'cinema', '其他': 'other' };
function platformSlug(name) {
  if (PLATFORM_SLUG_OVERRIDES[name]) return PLATFORM_SLUG_OVERRIDES[name];
  const s = slugify(name);
  if (s && s !== 'x') return s;
  return 'p' + crypto.createHash('sha1').update(String(name)).digest('hex').slice(0, 6);
}

// Pages differ only by the build timestamp and the asset cache-buster. Both must be
// normalized out: otherwise changing one line of CSS marks every page as "changed",
// which rewrites the whole archive, bumps every lastmod and floods IndexNow.
const FOOTER_TIME_RE = /<time datetime="[^"]*">[^<]*<\/time>/g;
const ASSET_VER_RE = /\?v=[0-9a-zA-Z]{6,12}/g;
function pageFingerprint(html) {
  return crypto.createHash('sha1')
    .update(String(html).replace(FOOTER_TIME_RE, '<time></time>').replace(ASSET_VER_RE, '?v='))
    .digest('hex');
}

const relDay = (iso) => relDayIn(TODAY, iso);

// "S01E01–E08" for binge drops, "S01E01" for a single episode
function epRangeLabel(eps) {
  const pad = (n) => String(n).padStart(2, '0');
  if (!eps.length) return '';
  if (eps.length === 1) return `S${pad(eps[0].season)}E${pad(eps[0].episode)}`;
  const first = eps[0];
  const last = eps[eps.length - 1];
  if (first.season !== last.season) {
    return `S${pad(first.season)}E${pad(first.episode)}–S${pad(last.season)}E${pad(last.episode)}`;
  }
  const nums = eps.map((e) => e.episode);
  const contiguous = nums.every((v, i) => i === 0 || v === nums[i - 1] + 1);
  return contiguous
    ? `S${pad(first.season)}E${pad(nums[0])}–E${pad(nums[nums.length - 1])}`
    : `S${pad(first.season)}E${pad(nums[0])} 等${eps.length}集`;
}

const writtenPages = new Set(); // guards against two routes writing the same URL

function writePage(urlPath, html) {
  const file = urlPath.endsWith('/') ? path.join(DIST, urlPath, 'index.html') : path.join(DIST, urlPath);
  if (writtenPages.has(file)) {
    console.error(`::error title=duplicate-page::two routes wrote ${urlPath} in one build (slug collision?)`);
    process.exit(1);
  }
  writtenPages.add(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
}

const pagesIndex = []; // for sitemap: {url, lastmod, priority}

/* ------------------------------------------------------------------ */
/* normalize                                                           */
/* ------------------------------------------------------------------ */
// Display zone is 北京时间. An episode carries an absolute instant (TVMaze
// airstamp) or a source wall clock (TVMaze airtime, US local) or only a date.
// episodeWhen() resolves all three into one 北京时间 date + HH:mm, so a 21:00 ET
// broadcast correctly lands on the next day at 10:00 on this site.
function cnWhen(ep) {
  const w = episodeWhen(ep, TZ, SOURCE_TZ);
  if (!w) return null;
  return { date: w.date, time: w.time, at: w.instant ? w.instant.toISOString() : '' };
}

const entries = [];
const titles = new Map(); // key -> title object
// detail-page schedule records (retain past episodes, not clipped to the window)
const recordsByKey = new Map();

for (const show of RAW.shows || []) {
  const key = `tv-${show.id}`;
  const title = show.name || show.original_name || '';
  const titleAlt = show.original_name && show.original_name !== title ? show.original_name : '';
  const url = `title/${key}-${slugify(show.original_name || show.name)}/`;
  const platform = show.networks?.[0]?.name || 'TV';
  const allEps = (show.episodes || []).map((ep) => {
    const cn = cnWhen(ep);
    return {
      ...ep,
      date: cn ? cn.date : '',
      time: cn ? cn.time : '',
      air_at: cn ? cn.at : '',
      source_date: ep.air_date || '',
      source_time: ep.air_local_time || '',
      premiere: !!ep.premiere,
      finale: !!ep.finale,
    };
  }).filter((ep) => ep.date)
    .sort((a, b) => a.date.localeCompare(b.date) || a.season - b.season || a.episode - b.episode);
  // Calendar / feed / ICS stay clipped to the display window; the detail page
  // record keeps past episodes retained by fetch.js.
  const eps = allEps.filter((ep) => inWindowDate(ep.date));
  titles.set(key, {
    key, type: 'tv', id: show.id, title, original: show.original_name, titleAlt,
    poster: show.poster, backdrop: show.backdrop, overview: show.overview,
    vote: show.vote, popularity: show.popularity || 0, genres: show.genres || [], platform,
    imdb_id: show.imdb_id || '', companies: show.companies || [], language: show.original_language || '',
    networks: (show.networks || []).map((n) => n.name),
    status: show.status, first: show.first_air_date, url, seasons: show.seasons || 0,
    episodes: allEps,
    homepage: show.homepage,
  });
  // one record per episode group per date — binge drops collapse into one row.
  // Built from allEps so the detail page still lists previously aired episodes.
  const recordMap = new Map();
  for (const ep of allEps) {
    if (!recordMap.has(ep.date)) recordMap.set(ep.date, []);
    recordMap.get(ep.date).push(ep);
  }
  recordsByKey.set(key, [...recordMap.entries()].map(([date, epsOfDay]) => {
    const sorted = epsOfDay.sort((a, b) => a.season - b.season || a.episode - b.episode);
    return {
      key, type: 'tv', title, titleAlt, date,
      sub: epRangeLabel(sorted),
      epTitle: sorted.length > 1 ? `本日上线 ${sorted.length} 集` : (sorted[0].name || ''),
      time: sorted[0].time || '',
      runtime: sorted[0].runtime || null,
      premiere: sorted.some((e) => e.premiere),
      finale: sorted.some((e) => e.finale),
      season: sorted[0].season, episode: sorted[0].episode,
      count: sorted.length,
    };
  }).sort((a, b) => a.date.localeCompare(b.date)));
  // one entry per episode group per date — binge drops collapse into one card
  const byDateMap = new Map();
  for (const ep of eps) {
    if (!byDateMap.has(ep.date)) byDateMap.set(ep.date, []);
    byDateMap.get(ep.date).push(ep);
  }
  for (const [date, epsOfDay] of byDateMap) {
    const sorted = epsOfDay.sort((a, b) => a.season - b.season || a.episode - b.episode);
    entries.push({
      id: `${key}-${date}`,
      type: 'tv', key,
      title, titleAlt,
      sub: epRangeLabel(sorted),
      epTitle: sorted.length > 1 ? `本日上线 ${sorted.length} 集` : (sorted[0].name || ''),
      date,
      time: sorted[0].time || '',
      airAt: sorted[0].air_at || '',
      premiere: sorted.some((e) => e.premiere),
      finale: sorted.some((e) => e.finale),
      runtime: sorted[0].runtime || null,
      platform,
      poster: show.poster,
      overview: sorted[0].overview || show.overview,
      url, vote: show.vote, genres: show.genres || [],
      season: sorted[0].season, episode: sorted[0].episode,
      count: sorted.length,
    });
  }
}

for (const movie of (RAW.movies || []).filter((m) => inWindowDate(m.release_date))) {
  const key = `mv-${movie.id}`;
  const title = movie.title || movie.original_title || '';
  const titleAlt = movie.original_title && movie.original_title !== title ? movie.original_title : '';
  const url = `title/${key}-${slugify(movie.original_title || movie.title)}/`;
  const genreNames = (movie.genre_ids || []).map((id) => RAW.genres?.movie?.[id]).filter(Boolean);
  titles.set(key, {
    key, type: 'movie', id: movie.id, title, original: movie.original_title, titleAlt,
    poster: movie.poster, backdrop: movie.backdrop, overview: movie.overview,
    vote: movie.vote, popularity: movie.popularity || 0, genres: genreNames, platform: '院线',
    imdb_id: movie.imdb_id || '', companies: movie.companies || [], language: movie.original_language || '',
    status: '院线上映', first: movie.release_date, url, seasons: 0,
    episodes: [{ season: 0, episode: 0, name: '院线上映', date: movie.release_date, time: '', overview: movie.overview }],
    homepage: '',
  });
  entries.push({
    id: key, type: 'movie', key,
    title, titleAlt, sub: '院线上映', epTitle: '',
    date: movie.release_date, time: '', airAt: '',
    premiere: false, finale: false, runtime: null,
    platform: '院线',
    poster: movie.poster, overview: movie.overview,
    url, vote: movie.vote, genres: genreNames,
    season: 0, episode: 0,
  });
}

entries.sort((a, b) => a.date.localeCompare(b.date)
  || (a.time || '99:99').localeCompare(b.time || '99:99')
  || a.type.localeCompare(b.type)
  || (b.vote || 0) - (a.vote || 0));

const byDate = new Map();
for (const e of entries) {
  if (!byDate.has(e.date)) byDate.set(e.date, []);
  byDate.get(e.date).push(e);
}
const dates = [...byDate.keys()].sort();
const months = [...new Set(dates.map(monthOf))].sort();

// per-month buckets, so month pages don't rescan every entry once per month
const entriesByMonth = new Map();
for (const e of entries) {
  const m = monthOf(e.date);
  if (!entriesByMonth.has(m)) entriesByMonth.set(m, []);
  entriesByMonth.get(m).push(e);
}

// pre-indexed lookups (avoid O(titles × entries) scans during page generation)
const entriesByKey = new Map();
for (const e of entries) {
  if (!entriesByKey.has(e.key)) entriesByKey.set(e.key, []);
  entriesByKey.get(e.key).push(e);
}
const nextByKey = new Map(); // first entry on/after TODAY per title (entries are date-sorted)
for (const e of entries) {
  if (e.date >= TODAY && !nextByKey.has(e.key)) nextByKey.set(e.key, e);
}

// platforms with a dedicated page (≥3 entries in the current window)
const platformPages = new Set();
{
  const counts = new Map();
  for (const e of entries) {
    const p = e.platform || '其他';
    counts.set(p, (counts.get(p) || 0) + 1);
  }
  for (const [p, n] of counts) if (n >= 3) platformPages.add(p);
}

// One slug per platform, computed from the NAME ALONE so it never moves when a
// sibling platform drops out of the window ("BET" / "BET+" both slugify to "bet").
// A name whose slugify is lossy (punctuation dropped: "BET+", "Disney+") always
// carries a short hash; a plain name keeps the plain slug. The previous
// first-come-wins scheme flipped a platform between "bet" and "bet-<hash>"
// whenever the other one crossed the 3-entry threshold, and the stale page left
// in the archive then produced a duplicate <title> that failed check.js.
const PLATFORM_SLUGS = new Map();
{
  const taken = new Set();
  for (const p of [...platformPages].sort()) {
    let slug = platformSlug(p);
    const lossy = !PLATFORM_SLUG_OVERRIDES[p] && slug !== String(p).toLowerCase().replace(/\s+/g, '-');
    if (lossy) slug = `${slug}-${crypto.createHash('sha1').update(String(p)).digest('hex').slice(0, 6)}`;
    if (taken.has(slug)) slug = `${slug}-${crypto.createHash('sha1').update(String(p) + '#2').digest('hex').slice(0, 6)}`;
    taken.add(slug);
    PLATFORM_SLUGS.set(p, slug);
  }
}
function platformPageSlug(name) {
  return PLATFORM_SLUGS.get(name) || platformSlug(name);
}

function platformLabel(name, root) {
  if (!name) return '';
  const text = esc(name);
  return platformPages.has(name)
    ? `<a href="${root}platform/${platformPageSlug(name)}/">${text}</a>`
    : text;
}

/* ------------------------------------------------------------------ */
/* layout                                                              */
/* ------------------------------------------------------------------ */
const NAV = [
  ['index.html', '首页', 'home'],
  ['platform/', '平台', 'platform'],
  [`calendar/${monthOf(TODAY)}/`, '月历', 'calendar'],
  ['tv/', '剧集', 'tv'],
  ['movie/', '电影', 'movie'],
  ['follow/', '追剧', 'follow'],
  ['search/', '搜索', 'search'],
  ['subscribe/', '订阅', 'subscribe'],
  ['about/', '关于', 'about'],
];
// footer keeps the indexable pages only (search/follow are noindex utility pages)
const FOOT_LINKS = NAV.filter(([, , key]) => key !== 'search').map(([href, label]) => [href, label]);

function activeKey(url = '') {
  if (!url || url === 'index.html') return 'home';
  if (url.startsWith('calendar') || url.startsWith('day')) return 'calendar';
  if (url.startsWith('platform')) return 'platform';
  if (url.startsWith('tv/')) return 'tv';
  if (url.startsWith('movie/')) return 'movie';
  if (url.startsWith('follow')) return 'follow';
  if (url.startsWith('search')) return 'search';
  if (url.startsWith('subscribe') || url.startsWith('ics')) return 'subscribe';
  if (url.startsWith('about')) return 'about';
  return '';
}

const ogDefault = () => {
  const all = [...titles.values()];
  const t = all.find((x) => x.localPoster && x.type === 'tv') || all.find((x) => x.localPoster);
  return t ? absImg(t) : '';
};

function layout({
  title, desc, url, root = './', body, cls = '', jsonld = null, image = '', type = 'website',
  robots = 'index,follow,max-image-preview:large,max-snippet:-1',
  fullTitle = '', imageW = 0, imageH = 0,
}) {
  const pageTitle = fullTitle || (title ? `${title} · ${CONFIG.name}` : `${CONFIG.name} · ${CONFIG.tagline}`);
  const canonical = SITE_URL ? `<link rel="canonical" href="${SITE_URL}/${url}">` : '';
  const cover = path.resolve('assets/og-cover.png');
  const useCover = !image && SITE_URL && fs.existsSync(cover);
  const ogImg = image || (useCover ? `${SITE_URL}/assets/og-cover.png` : ogDefault());
  const ogW = image ? imageW : (useCover ? 1200 : 342);
  const ogH = image ? imageH : (useCover ? 630 : 513);
  const active = activeKey(url);
  return `<!doctype html>
<html lang="${CONFIG.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(pageTitle)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="robots" content="${robots}">
<meta name="theme-color" content="#fbfbfd">
<meta name="color-scheme" content="light">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="${esc(CONFIG.name)}">
<meta property="og:locale" content="zh_CN">
<meta property="og:title" content="${esc(pageTitle)}">
<meta property="og:description" content="${esc(desc)}">
${SITE_URL ? `<meta property="og:url" content="${SITE_URL}/${url}">` : ''}
${ogImg ? `<meta property="og:image" content="${esc(ogImg)}">
${ogW && ogH ? `<meta property="og:image:width" content="${ogW}">
<meta property="og:image:height" content="${ogH}">
` : ''}<meta property="og:image:alt" content="${esc(pageTitle)}">` : ''}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(pageTitle)}">
<meta name="twitter:description" content="${esc(desc)}">
${ogImg ? `<meta name="twitter:image" content="${esc(ogImg)}">
<meta name="twitter:image:alt" content="${esc(pageTitle)}">` : ''}
${canonical}
<link rel="stylesheet" href="${root}assets/styles.css?v=${ASSET_VER}">
<link rel="alternate" type="application/rss+xml" title="${esc(CONFIG.name)}" href="${root}feed.xml">
<link rel="manifest" href="${root}manifest.webmanifest">
<link rel="icon" href="${root}assets/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" sizes="180x180" href="${root}assets/apple-touch-icon.png">
${jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>` : ''}
</head>
<body class="${cls}">
<a class="skip-link" href="#main">跳到正文</a>
<header class="site-head">
  <div class="wrap head-inner">
    <a class="brand" href="${root}index.html"><span class="logo"></span>${esc(CONFIG.name)}</a>
    <nav class="nav" aria-label="主导航">
      ${NAV.map(([href, label, key]) => `<a href="${root}${href}"${key === active ? ' class="is-on" aria-current="page"' : ''}>${label}</a>`).join('')}
    </nav>
  </div>
</header>
<main class="wrap" id="main">
${body}
</main>
<footer class="site-foot">
  <div class="wrap foot-grid${promoOn ? '' : ' solo'}">
    <div class="foot-col">
      <p class="foot-brand"><span class="logo"></span>${esc(CONFIG.name)}</p>
      <p class="foot-note">数据定时更新，最近构建 <time datetime="${esc(RAW.generated_at)}">${esc(stampInTZ(TZ, new Date(RAW.generated_at)))}</time>（北京时间）${RAW.demo ? ' · <strong>演示数据</strong>' : ''}</p>
      <p class="foot-note">站内所有播出日期与时间均为北京时间（UTC+8）；海外剧集的首播时间已按原始时区换算。</p>
      <p class="foot-note">${esc(CONFIG.attribution.tmdbZh)} <a href="https://www.themoviedb.org/" rel="noopener nofollow" target="_blank">TMDB</a></p>
      <nav class="foot-links" aria-label="页脚导航">
        ${FOOT_LINKS.map(([href, label]) => `<a href="${root}${href}">${label}</a>`).join('')}
      </nav>
    </div>
    ${promoOn ? `<div class="foot-col foot-promo">
      <img class="qr" src="${root}${PROMO.qr}" alt="${esc(PROMO.alt || '二维码')}" width="224" height="224" decoding="async" loading="lazy">
      ${PROMO.label || PROMO.slogan ? `<div class="foot-promo-text">
        ${PROMO.label ? `<p class="foot-promo-label">${esc(PROMO.label)}</p>` : ''}
        ${PROMO.slogan ? `<p class="foot-promo-slogan">${esc(PROMO.slogan)}</p>` : ''}
      </div>` : ''}
    </div>` : ''}
  </div>
</footer>
<div class="toast" role="status" aria-live="polite" aria-atomic="true"></div>
<script src="${root}assets/app.js?v=${ASSET_VER}" defer></script>
</body>
</html>`;
}

/* ------------------------------------------------------------------ */
/* components                                                          */
/* ------------------------------------------------------------------ */
function posterBlock(item, root, { eager = false, small = false, sizes = '(max-width: 30rem) 5.2rem, 4.6rem' } = {}) {
  const remote = item.poster || '';
  // card slots are ~73px wide but the archived poster is 342px: serve a 185px
  // variant to cards and let the browser pick with srcset
  if (small && item.localPosterSm) {
    const srcset = item.localPoster
      ? `${root}${item.localPosterSm} 185w, ${root}${item.localPoster} 342w`
      : '';
    return `<img class="poster-img" src="${root}${item.localPosterSm}"${srcset ? ` srcset="${srcset}" sizes="${sizes}"` : ''} alt="${esc(item.title)} 海报" width="342" height="513" loading="${eager ? 'eager' : 'lazy'}"${eager ? ' fetchpriority="high"' : ''} decoding="async">`;
  }
  const src = item.localPoster ? `${root}${item.localPoster}` : remote;
  if (src) {
    return `<img class="poster-img" src="${esc(src)}" alt="${esc(item.title)} 海报" width="342" height="513"${eager ? ' loading="eager" fetchpriority="high"' : ' loading="lazy"'} decoding="async">`;
  }
  return `<div class="poster-img ph" aria-hidden="true"><span>${esc((item.title || '?').slice(0, 1))}</span></div>`;
}

function badge(e) {
  if (e.type === 'movie') return `<span class="badge movie">电影</span>`;
  return `<span class="badge">${esc(e.sub)}</span>`;
}

// 首播 / 季终 pills — derived from episode numbers at fetch time
function statusTags(e) {
  let out = '';
  if (e.premiere) out += '<span class="tag pre">首播</span>';
  if (e.finale) out += '<span class="tag fin">季终</span>';
  return out;
}

function card(e, root, { showDate = false, cls = '' } = {}) {
  const epLine = e.type === 'movie'
    ? '院线上映'
    : `${e.time ? `<span class="time">${e.time}</span> · ` : ''}${esc(e.epTitle || e.sub)}`;
  return `<article class="card${cls ? ' ' + cls : ''}" data-item data-type="${e.type}" data-key="${e.key}" data-genres="${esc((e.genres || []).join(','))}" data-vote="${e.vote || 0}" data-flags="${e.premiere ? 'p' : ''}${e.finale ? 'f' : ''}" data-title="${esc((e.title + ' ' + (e.titleAlt || '')).toLowerCase())}">
  <a class="poster ${e.poster ? '' : 'empty'}" href="${root}${e.url}" aria-label="${esc(e.title)}">
    ${posterBlock(e, root, { small: true })}
    ${e.time ? `<span class="poster-time">${e.time}</span>` : ''}
    ${badge(e)}
  </a>
  <div class="card-body">
    <h3><a href="${root}${e.url}">${esc(e.title)}</a></h3>
    <p class="ep-title${e.epTitle || e.type === 'movie' ? '' : ' muted'}">${epLine}</p>
    <div class="meta">
      ${showDate ? `<span class="tag date">${fmtShort(e.date)} ${weekdayOf(e.date)}</span>` : ''}
      ${statusTags(e)}
      ${e.platform ? `<span class="meta-plat">${platformLabel(e.platform, root)}</span>` : ''}
      ${e.vote ? `<span class="meta-rate">★ ${Number(e.vote).toFixed(1)}</span>` : ''}
    </div>
  </div>
</article>`;
}

/* V3 channel flow -------------------------------------------------- */
// a strip tile: 2:3 poster, time printed on the poster, status badge in the
// corner, then a two-line title and one line of meta — the unit of a row
function stripTile(e, root = './') {
  const status = e.type === 'movie' ? '电影' : (e.sub || '');
  const meta = [e.platform, e.type === 'movie' ? '院线上映' : '', e.premiere ? '首播' : '', e.finale ? '季终' : '']
    .filter(Boolean).join(' · ');
  return `<a class="sc" href="${root}${e.url}" data-item data-type="${e.type}" data-key="${e.key}" data-title="${esc((e.title + ' ' + (e.titleAlt || '')).toLowerCase())}">
  <div class="sc-img">
    ${posterBlock(e, root, { small: true, sizes: '(max-width: 30rem) 6.2rem, (max-width: 48rem) 7.2rem, 8.4rem' })}
    ${e.time ? `<span class="sc-d">${e.time}</span>` : ''}
    ${status ? `<span class="p${e.type === 'movie' ? ' p-mv' : ''}${e.premiere ? ' p-pre' : ''}${e.finale ? ' p-fin' : ''}">${esc(status)}</span>` : ''}
  </div>
  <h3>${esc(e.title)}</h3>
  <p>${esc(meta || (e.genres || []).slice(0, 2).join(' · '))}</p>
</a>`;
}

// one grouping row: heading + count + "全部" link, then the horizontal strip
function chanRow({ title, meta = '', rel = '', moreHref = '', items = [], root = './', limit = 0 }) {
  if (!items.length) return '';
  const shown = limit > 0 ? items.slice(0, limit) : items;
  return `<section class="chan">
  <div class="chan-head">
    <h2><i></i>${title}${rel ? `<span class="rel-pill">${esc(rel)}</span>` : ''}</h2>
    ${meta ? `<span class="ct">${meta}</span>` : ''}
    ${moreHref ? `<a class="more" href="${moreHref}">全部 →</a>` : ''}
  </div>
  <div class="strip">${shown.map((e) => stripTile(e, root)).join('')}</div>
</section>`;
}

function introBlock({ h1, sub, root = './', view = 'date' }) {
  const on = (k) => (k === view ? ' class="is-on" aria-current="page"' : '');
  return `<section class="intro">
  <div class="intro-main">
    <h1>${h1}</h1>
    <p>${sub}</p>
  </div>
  <div class="switch" role="group" aria-label="浏览方式">
    <a${on('date')} href="${root}index.html">按日期</a>
    <a${on('platform')} href="${root}platform/">按平台</a>
  </div>
</section>`;
}

function titleCard(t, root) {  const next = nextByKey.get(t.key);
  const line2 = t.titleAlt || t.genres.slice(0, 3).join(' · ');
  return `<article class="card" data-item data-type="${t.type}" data-key="${t.key}" data-genres="${esc((t.genres || []).join(','))}" data-vote="${t.vote || 0}" data-next="${next ? next.date : '9999'}" data-name="${esc((t.title + ' ' + (t.titleAlt || '')).toLowerCase())}" data-title="${esc((t.title + ' ' + (t.titleAlt || '')).toLowerCase())}">
  <a class="poster${t.poster ? '' : ' empty'}" href="${root}${t.url}" aria-label="${esc(t.title)}">
    ${posterBlock(t, root, { small: true })}
    ${t.type === 'movie' ? '<span class="badge movie">电影</span>' : ''}
  </a>
  <div class="card-body">
    <h3><a href="${root}${t.url}">${esc(t.title)}</a></h3>
    <p class="ep-title${line2 ? '' : ' muted'}">${esc(line2)}</p>
    <div class="meta">
      ${next ? `<span class="tag date">${fmtShort(next.date)}</span>` : '<span class="tag">暂无排期</span>'}
      ${next ? statusTags(next) : ''}
      ${t.platform ? `<span class="meta-plat">${platformLabel(t.platform, root)}</span>` : ''}
      ${t.vote ? `<span class="meta-rate">★ ${Number(t.vote).toFixed(1)}</span>` : ''}
    </div>
  </div>
</article>`;
}

/* ------------------------------------------------------------------ */
/* poster mirroring                                                    */
/* ------------------------------------------------------------------ */
// TMDB's image CDN is unreliable from mainland China, so posters are copied
// into dist/img during the build and served from the same origin as the site.
// Downloads are best effort: if one fails the page falls back to the remote URL.
const IMG_DIR = path.join(DIST, 'img');

async function mirrorPosters() {
  fs.mkdirSync(IMG_DIR, { recursive: true });
  const list = [...titles.values()].filter((t) => t.poster);
  let cursor = 0;

  async function toWebpSet(buf) {
    if (!sharp) return null;
    try {
      const image = sharp(buf);
      const big = await image.clone().webp({ quality: 74, effort: 4 }).toBuffer();
      const small = await image.clone().resize({ width: 185 }).webp({ quality: 72, effort: 4 }).toBuffer();
      return { big: big.length > 2000 ? big : null, small: small.length > 1000 ? small : null };
    } catch { return null; }
  }

  async function makeSmall(file, out) {
    if (!sharp) return false;
    try {
      const buf = await sharp(fs.readFileSync(file)).resize({ width: 185 }).webp({ quality: 72, effort: 4 }).toBuffer();
      if (buf.length <= 1000) return false;
      fs.writeFileSync(out, buf);
      return true;
    } catch { return false; }
  }

  async function worker() {
    while (cursor < list.length) {
      const t = list[cursor++];
      const webpFile = path.join(IMG_DIR, `${t.key}.webp`);
      const smallFile = path.join(IMG_DIR, `${t.key}-sm.webp`);
      const jpgFile = path.join(IMG_DIR, `${t.key}.jpg`);
      const setSmall = () => {
        if (fs.existsSync(smallFile) && fs.statSync(smallFile).size > 1000) t.localPosterSm = `img/${t.key}-sm.webp`;
        return t.localPosterSm;
      };
      try {
        if (fs.existsSync(webpFile) && fs.statSync(webpFile).size > 2000) {
          t.localPoster = `img/${t.key}.webp`;
          // archive predates the 185px variant — derive it locally, no extra download
          if (!setSmall()) { if (await makeSmall(webpFile, smallFile)) setSmall(); }
          continue;
        }
        if (fs.existsSync(jpgFile) && fs.statSync(jpgFile).size > 2000) {
          // legacy JPEG from earlier builds: keep it for archived pages, add WebP for new pages
          const dir = (await toWebpSet(fs.readFileSync(jpgFile))) || {};
          if (dir.big) {
            fs.writeFileSync(webpFile, dir.big);
            t.localPoster = `img/${t.key}.webp`;
          } else {
            t.localPoster = `img/${t.key}.jpg`;
          }
          if (dir.small) { fs.writeFileSync(smallFile, dir.small); t.localPosterSm = `img/${t.key}-sm.webp`; }
          continue;
        }
        const res = await fetch(t.poster, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 2000) continue;
        const dir = (await toWebpSet(buf)) || {};
        if (dir.big) {
          fs.writeFileSync(webpFile, dir.big);
          t.localPoster = `img/${t.key}.webp`;
        } else {
          fs.writeFileSync(jpgFile, buf);
          t.localPoster = `img/${t.key}.jpg`;
        }
        if (dir.small) { fs.writeFileSync(smallFile, dir.small); t.localPosterSm = `img/${t.key}-sm.webp`; }
      } catch { /* keep the remote URL */ }
    }
  }

  await Promise.all(Array.from({ length: 8 }, worker));

  let mirrored = 0;
  for (const e of entries) {
    const t = titles.get(e.key);
    if (t?.localPoster) { e.localPoster = t.localPoster; mirrored++; }
    if (t?.localPosterSm) e.localPosterSm = t.localPosterSm;
  }
  console.log(`posters mirrored: ${mirrored}/${entries.length}${sharp ? '' : ' (JPEG fallback: sharp not installed)'}`);
}

/**
 * The archive is git-tracked and appended to forever, so poster files would pile
 * up until the repo is unmanageable. Keep an image only while some retained HTML
 * still points at it: pruning is driven by actual references, never by "not in
 * today's window", so archived title pages keep working.
 */
function prunePosters() {
  if (!fs.existsSync(IMG_DIR)) return 0;
  const referenced = new Set();
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'img') continue;
        walk(p);
        continue;
      }
      if (!ent.name.endsWith('.html')) continue;
      const html = fs.readFileSync(p, 'utf8');
      for (const m of html.matchAll(/img\/([A-Za-z0-9_-]+\.(?:webp|jpg))/g)) referenced.add(m[1]);
    }
  };
  walk(DIST);
  let removed = 0;
  for (const f of fs.readdirSync(IMG_DIR)) {
    if (referenced.has(f)) continue;
    try {
      fs.unlinkSync(path.join(IMG_DIR, f));
      removed++;
    } catch { /* best effort */ }
  }
  if (removed) console.log(`posters pruned: ${removed} files no longer referenced by any page`);
  return removed;
}

const absImg = (t) => (t?.localPoster && SITE_URL ? `${SITE_URL}/${t.localPoster}` : (t?.poster || ''));

function daySection(date, root, { showDate = true, lead = 0 } = {}) {
  const list = byDate.get(date) || [];
  if (!list.length) return '';
  const rel = relDay(date);
  const isToday = date === TODAY;
  const leadList = lead > 0 ? list.slice(0, lead) : [];
  const restList = lead > 0 ? list.slice(lead) : list;
  return `<section class="dayblock${isToday ? ' is-today' : ''}" id="${date}">
  <div class="dayhead">
    <h2 class="dhead"><a class="dlink" href="${root}day/${date}/">
      <span class="dnum">${fmtShort(date)}</span>
      <span class="dweek">${weekdayOf(date)}</span>
      ${rel ? `<span class="rel">${rel}</span>` : ''}
    </a></h2>
    <span class="dcount">${list.length} 条</span>
  </div>
  ${leadList.length ? `<div class="cards cards-lead">
    ${leadList.map((e, i) => card(e, root, { showDate: false, cls: i === 0 ? 'is-lead' : '' })).join('')}
  </div>` : ''}
  ${restList.length ? `<div class="cards">
    ${restList.map((e) => card(e, root, { showDate: false })).join('')}
  </div>` : ''}
</section>`;
}

// compact one-line row for the tail of the week: the homepage used to render
// 126 cards/100KB, which pushed the archive rewrite and the first paint needlessly
function dayLine(date, root) {
  const list = byDate.get(date) || [];
  if (!list.length) return '';
  const names = list.slice(0, 3).map((e) => e.title);
  return `<a class="dayline" href="${root}day/${date}/">
    <span class="dl-date">${fmtShort(date)}<em>${weekdayOf(date)}</em></span>
    <span class="dl-names">${esc(names.join('、'))}${list.length > 3 ? ` 等 ${list.length} 条` : ''}</span>
    <span class="dl-count">${list.length} 条</span>
  </a>`;
}

// sticky-free quick jump: today + next 7 days with per-day counts
function dayBar(days, root) {
  return `<nav class="daybar" aria-label="按日期查看">${days.map((d) => {
    const n = (byDate.get(d) || []).length;
    return `<a class="daybar-i${d === TODAY ? ' is-today' : ''}" href="${root}day/${d}/">
      <span class="db-num">${fmtShort(d)}</span>
      <span class="db-week">${weekdayOf(d)}</span>
      <span class="db-count">${n || '—'}</span>
    </a>`;
  }).join('')}</nav>`;
}

function filterBar({ types = ['tv', 'movie'], genres = [], sort = false, placeholder = '筛选本页作品', status = true } = {}) {
  const label = { all: '全部', tv: '剧集', movie: '电影', pre: '首播', fin: '季终', follow: '只看收藏' };
  // on a single-type page a "剧集" chip would do exactly what "全部" does
  const typeKeys = types.length > 1 ? types : [];
  const keys = ['all', ...typeKeys, ...(status ? ['pre', 'fin'] : []), 'follow'];
  return `<div class="filters" data-filterable>
  <div class="filter-row">
    <div class="chips" role="group" aria-label="筛选">
      ${keys.map((k, i) => `<button class="chip${i === 0 ? ' is-on' : ''}" data-filter-value="${k}" aria-pressed="${i === 0}">${label[k]}</button>`).join('')}
    </div>
    <div class="filter-tools">
      ${sort ? `<label class="sort"><span class="sr-only">排序方式</span><select data-sort aria-label="排序方式">
        <option value="date">按播出时间</option>
        <option value="vote">按评分</option>
        <option value="name">按名称</option>
      </select></label>` : ''}
      <div class="search">
        <input type="search" placeholder="${esc(placeholder)}" data-search aria-label="筛选本页">
      </div>
    </div>
  </div>
  ${genres.length ? `<div class="chips genre-chips" role="group" aria-label="类型">
    ${genres.map((g) => `<button class="chip" data-genre-value="${esc(g)}" aria-pressed="false">${esc(g)}</button>`).join('')}
  </div>` : ''}
</div>`;
}

// empty state carries the current query into the site-wide search
// (root must be passed: on day/ and calendar/ pages a bare "search/" 404s)
function compareLine(root = './') {
  return `<div class="empty-hint" hidden data-empty><span data-empty-text>没有匹配的条目，换个关键词或切换筛选。</span> <a href="${root}search/" data-empty-search>去全站搜索 →</a></div>`;
}

const PROMO = CONFIG.promo || {};
const promoOn = PROMO.enabled !== false && !!PROMO.qr;

/* ------------------------------------------------------------------ */
/* pages                                                               */
/* ------------------------------------------------------------------ */
// index
// index — the "by date" view: today's timetable, then one strip per day
function buildIndex() {
  const todayList = byDate.get(TODAY) || [];
  const tvToday = todayList.filter((e) => e.type === 'tv').length;
  const mvToday = todayList.filter((e) => e.type === 'movie').length;
  const totalTv = [...titles.values()].filter((t) => t.type === 'tv').length;
  const totalMv = [...titles.values()].filter((t) => t.type === 'movie').length;
  // today plus the next nine days; each row is capped so the first paint stays small
  const ahead = dates.filter((d) => d >= TODAY).slice(0, 10);

  const body = `
${introBlock({
    h1: '今晚看什么',
    sub: `${fmtCN(TODAY)} ${weekdayOf(TODAY)} · 今日 ${todayList.length} 条（剧集 ${tvToday} · 电影 ${mvToday}） · 收录 ${totalTv} 部剧集、${totalMv} 部电影 · 时间均为北京时间`,
  })}
${ahead.map((d) => chanRow({
    title: `${fmtShort(d)} <span class="dweek">${weekdayOf(d)}</span>`,
    rel: relDay(d),
    meta: `${(byDate.get(d) || []).length} 条`,
    // the whole day is on the page: no cap, no "全部" detour
    items: byDate.get(d) || [],
  })).join('')}
${!ahead.length ? '<p class="muted">今天之后暂时没有排期，可以先看完整月历。</p>' : ''}

<p class="more-link"><a href="calendar/${monthOf(TODAY)}/">完整月历 →</a> <a href="tv/">全部剧集 →</a> <a href="movie/">全部电影 →</a> <a href="subscribe/">订阅日历 →</a></p>`;

  const siteJsonld = {
    '@context': 'https://schema.org', '@type': 'WebSite',
    name: CONFIG.name, alternateName: CONFIG.tagline,
    description: CONFIG.description,
    inLanguage: CONFIG.lang,
    ...(SITE_URL ? {
      url: SITE_URL + '/',
      potentialAction: {
        '@type': 'SearchAction',
        target: { '@type': 'EntryPoint', urlTemplate: `${SITE_URL}/search/?q={search_term_string}` },
        'query-input': 'required name=search_term_string',
      },
    } : {}),
  };
  writePage('index.html', layout({
    title: '',
    fullTitle: `${CONFIG.name} · 今日剧集更新与电影上映日历`,
    url: '',
    desc: `${CONFIG.name}每日更新海外剧集播出时间表与院线电影上映日历：今天更新什么、接下来一周排期、每部剧下一次播出时间与平台，支持 iCal / RSS 订阅。`,
    body,
    jsonld: siteJsonld,
  }));
  pagesIndex.push({ url: 'index.html', lastmod: GENERATED_DATE, priority: '1.0' });
}

// calendar month
function buildMonths() {
  const monthsWithData = months;
  for (const m of monthsWithData) {
    const [y, mm] = m.split('-');
    const first = `${m}-01`;
    const pad = new Date(first + 'T00:00:00Z').getUTCDay();
    const daysInMonth = new Date(Date.UTC(Number(y), Number(mm), 0)).getUTCDate();
    const idx = monthsWithData.indexOf(m);
    const prev = monthsWithData[idx - 1];
    const next = monthsWithData[idx + 1];

    let cells = '';
    for (let i = 0; i < pad; i++) cells += `<div class="cell is-blank"></div>`;
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${m}-${String(d).padStart(2, '0')}`;
      const list = byDate.get(iso) || [];
      const isToday = iso === TODAY;
      const items = list.slice(0, 3).map((e) => `<li><a href="../../${e.url}" class="mini ${e.type}"><span class="mini-t">${esc(e.title)}</span><em>${esc(e.sub)}</em></a></li>`).join('');
      // narrow screens drop the text list; keep type information as coloured dots
      const dots = list.slice(0, 5).map((e) => `<i class="dot ${e.type === 'movie' ? 'movie' : 'tv'}"></i>`).join('')
        + (list.length > 5 ? '<i class="dot more-dot"></i>' : '');
      const cellInner = `<span class="cell-d">${d}</span>
  ${list.length ? `<span class="cell-dots" aria-hidden="true">${dots}</span>` : ''}
  <ul class="mini-list">${items}</ul>
  ${list.length ? `<span class="cell-count">${list.length}</span>` : ''}
  ${list.length > 3 ? `<span class="more">+${list.length - 3}</span>` : ''}`;
      // days with entries get a stretched link to the day page; inner title links sit above it
      cells += list.length
        ? `<div class="cell${isToday ? ' is-today' : ''}">
  <a class="cell-hit" href="../../day/${iso}/" aria-label="${fmtCN(iso)} 当天全部条目"></a>
  ${cellInner}
</div>`
        : `<div class="cell is-empty${isToday ? ' is-today' : ''}"><span class="cell-d">${d}</span></div>`;
    }

    const monthCount = (entriesByMonth.get(m) || []).length;
    const body = `
<section class="page-head">
  <h1>${y} 年 ${Number(mm)} 月剧集播出与电影上映日历</h1>
  <p class="muted">本月共 ${monthCount} 条播出 / 上映记录</p>
</section>
<div class="month-nav">
  ${prev ? `<a href="../${prev}/">← ${prev}</a>` : '<span></span>'}
  <span class="month-title">${y} 年 ${Number(mm)} 月</span>
  ${next ? `<a href="../${next}/">${next} →</a>` : '<span></span>'}
</div>
<div class="month-grid">
  <div class="weekdays">${['日', '一', '二', '三', '四', '五', '六'].map((w) => `<span>${w}</span>`).join('')}</div>
  <div class="grid">${cells}</div>
</div>
<div class="legend"><span class="dot tv"></span>剧集 <span class="dot movie"></span>电影 <span class="dot today"></span>今天</div>
${compareLine('../../')}`;

    writePage(`calendar/${m}/`, layout({
      title: `${y}年${Number(mm)}月剧集播出与电影上映日历`,
      desc: `${y}年${Number(mm)}月海外剧集更新时间表与院线电影上映日历，共 ${monthCount} 条排期，每天更新，点击任意日期查看当天全部条目。`,
      url: `calendar/${m}/`, root: '../../', body, cls: 'page-calendar',
    }));
    pagesIndex.push({ url: `calendar/${m}/`, lastmod: GENERATED_DATE, priority: '0.8' });
  }
}

// day page
function buildDays() {
  for (const date of dates) {
    const list = byDate.get(date) || [];
    const prev = addDays(date, -1);
    const next = addDays(date, 1);
    // adjacent days may have no day page (empty day inside/outside the window) —
    // fall back to the month calendar (if that month has a page) or the homepage
    const monthPageOf = (m) => (months.includes(m) ? `../../calendar/${m}/` : '../../');
    const prevNav = byDate.has(prev)
      ? `<a href="../../day/${prev}/">← 前一天</a>`
      : `<a href="${monthPageOf(monthOf(prev))}">← 前一天</a>`;
    const nextNav = byDate.has(next)
      ? `<a href="../../day/${next}/">后一天 →</a>`
      : `<a href="${monthPageOf(monthOf(next))}">后一天 →</a>`;
    const homeNav = byDate.has(TODAY)
      ? `<a href="../../day/${TODAY}/">回到今天</a>`
      : `<a href="../../">回到今天</a>`;
    const body = `
<section class="page-head">
  <p class="crumb"><a href="../../calendar/${monthOf(date)}/">月历</a> / ${fmtShort(date)}</p>
  <h1>${fmtCN(date)} ${weekdayOf(date)}</h1>
  <p class="muted">${list.length} 条播出 / 上映记录${relDay(date) ? ' · ' + relDay(date) : ''}</p>
</section>
<div class="day-nav">
  ${prevNav}
  ${homeNav}
  ${nextNav}
</div>
${filterBar({ placeholder: '筛选本页条目' })}
${compareLine('../../')}
<div class="cards day-cards">${list.map((e) => card(e, '../../', { showDate: false })).join('')}</div>`;

    const dayNames = [...new Set(list.map((e) => e.title))].slice(0, 4).join('、');
    const dayJsonld = [{
      '@context': 'https://schema.org', '@type': 'ItemList',
      name: `${fmtCN(date)} 剧集更新与电影上映`,
      numberOfItems: list.length,
      itemListElement: list.slice(0, 30).map((e, i) => ({
        '@type': 'ListItem', position: i + 1,
        name: e.type === 'movie' ? e.title : `${e.title} ${e.sub}`,
        url: SITE_URL ? `${SITE_URL}/${e.url}` : `/${e.url}`,
      })),
    }, {
      '@context': 'https://schema.org', '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '首页', item: SITE_URL ? `${SITE_URL}/` : '/' },
        { '@type': 'ListItem', position: 2, name: `${Number(monthOf(date).slice(5))}月播出日历`, item: SITE_URL ? `${SITE_URL}/calendar/${monthOf(date)}/` : `/calendar/${monthOf(date)}/` },
        { '@type': 'ListItem', position: 3, name: `${fmtCN(date)} ${weekdayOf(date)}` },
      ],
    }];

    writePage(`day/${date}/`, layout({
      title: `${fmtCN(date)} ${weekdayOf(date)} 剧集更新与电影上映日历`,
      desc: `${fmtCN(date)}（${weekdayOf(date)}）海外剧集更新与院线电影上映安排，共 ${list.length} 条${dayNames ? `，包括${dayNames}等` : ''}。`,
      url: `day/${date}/`, root: '../../', body, jsonld: dayJsonld,
    }));
    pagesIndex.push({ url: `day/${date}/`, lastmod: GENERATED_DATE, priority: '0.7' });
  }
}

// title page
function buildTitles() {
  const byGenre = new Map();
  for (const x of titles.values()) {
    for (const g of x.genres || []) {
      if (!byGenre.has(g)) byGenre.set(g, new Set());
      byGenre.get(g).add(x);
    }
  }
  for (const t of titles.values()) {
    const list = recordsByKey.get(t.key) || entriesByKey.get(t.key) || [];
    const winList = entriesByKey.get(t.key) || []; // in-window entries; drives the per-title ICS
    // Always emit a detail page, even when no episode survives the CN window.
    // fetch.js widens the US-date query window by a day on each side, while
    // build.js clips to the exact 北京时间 window — so a show can be fetched
    // with metadata but end up with zero in-window entries. The tv index,
    // related recommendations, search.json and previously archived pages all
    // link to these titles; skipping their page left dangling links that made
    // `check.js` fail on every later build (permanently, since archives persist).
    const next = nextByKey.get(t.key) || list[list.length - 1];
    const isMovie = t.type === 'movie';
    const tmdbUrl = `https://www.themoviedb.org/${isMovie ? 'movie' : 'tv'}/${t.id}`;
    const jsonld = [{
      '@context': 'https://schema.org',
      '@type': isMovie ? 'Movie' : 'TVSeries',
      name: t.title,
      ...(t.titleAlt ? { alternateName: t.titleAlt } : {}),
      ...(t.overview ? { description: oneLine(t.overview).slice(0, 300) } : {}),
      ...(absImg(t) ? { image: absImg(t) } : {}),
      url: SITE_URL ? `${SITE_URL}/${t.url}` : `/${t.url}`,
      ...(t.genres?.length ? { genre: t.genres } : {}),
      ...(t.first ? (isMovie ? { datePublished: t.first } : { startDate: t.first }) : {}),
      ...(!isMovie && t.seasons ? { numberOfSeasons: t.seasons } : {}),
      ...(t.id ? { sameAs: tmdbUrl } : {}),
    }, {
      '@context': 'https://schema.org', '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '首页', item: SITE_URL ? `${SITE_URL}/` : '/' },
        { '@type': 'ListItem', position: 2, name: isMovie ? '电影' : '剧集', item: SITE_URL ? `${SITE_URL}/${isMovie ? 'movie' : 'tv'}/` : `/${isMovie ? 'movie' : 'tv'}/` },
        { '@type': 'ListItem', position: 3, name: t.title },
      ],
    }];
    const shareUrl = SITE_URL ? `${SITE_URL}/${t.url}` : t.url;
    const overlap = oneLine(t.overview || '');
    const nextInfo = next
      ? (next.date >= TODAY
        ? `下一次${isMovie ? '上映' : '播出'}：${fmtCN(next.date)}（${weekdayOf(next.date)}）${next.time ? next.time + ' ' : ''}${next.type === 'movie' ? '' : next.sub}${next.type === 'movie' ? '' : next.epTitle ? ' ' + next.epTitle : ''}。`
        : `最近一次${isMovie ? '上映' : '播出'}：${fmtCN(next.date)}。`)
      : '';
    const genreText = t.genres?.length ? t.genres.join('、') : '';
    const pageDesc = isMovie
      ? `《${t.title}》${t.titleAlt ? `（${t.titleAlt}）` : ''}是一部${genreText}电影${t.first ? `，${fmtCN(t.first)}院线上映` : ''}${t.vote ? `，评分 ${Number(t.vote).toFixed(1)}` : ''}。${overlap.slice(0, 100)}`
      : `《${t.title}》${t.titleAlt ? `（${t.titleAlt}）` : ''}是${t.platform}出品的${genreText ? genreText + '类' : ''}剧集${t.seasons ? `，共 ${t.seasons} 季` : ''}。${nextInfo}${overlap.slice(0, 100)}`;
    const candidates = new Set();
    for (const g of t.genres || []) {
      for (const x of byGenre.get(g) || []) if (x.key !== t.key && x.type === t.type) candidates.add(x);
    }
    const related = [...candidates]
      .map((x) => ({ x, shared: x.genres.filter((g) => t.genres.includes(g)).length }))
      .sort((a, b) => b.shared - a.shared || (b.x.vote || 0) - (a.x.vote || 0))
      .slice(0, 4)
      .map(({ x }) => x);
    const followAttrs = [
      `data-follow="${t.key}"`,
      `data-follow-title="${esc(t.title)}"`,
      `data-follow-url="${esc(t.url)}"`,
      `data-follow-type="${t.type}"`,
      `data-follow-platform="${esc(t.platform)}"`,
      `data-follow-poster="${esc(t.localPoster || t.poster || '')}"`,
    ].join(' ');

    // distinct seasons present in the retained record (TV only); drive the
    // per-season tab switcher so a multi-season title does not stretch the page.
    const seasonsInRecord = [...new Set(list.map((e) => e.season))].filter((s) => s > 0).sort((a, b) => a - b);
    const showSeasonTabs = !isMovie && seasonsInRecord.length > 1;
    const latestSeason = seasonsInRecord[seasonsInRecord.length - 1];
    const seasonTabs = showSeasonTabs ? `<div class="chips season-tabs" role="group" aria-label="按季筛选">
      <button class="chip${latestSeason ? '' : ' is-on'}" data-season-value="all" aria-pressed="${latestSeason ? 'false' : 'true'}">全部</button>
      ${seasonsInRecord.map((s) => `<button class="chip${s === latestSeason ? ' is-on' : ''}" data-season-value="${s}" aria-pressed="${s === latestSeason ? 'true' : 'false'}">第${s}季</button>`).join('')}
    </div>` : '';

    const overviewText = t.overview || '暂无简介。';
    const overviewLong = overviewText.length > 120;
    const body = `
<section class="title-hero">
  <div class="title-poster">${posterBlock(t, '../../', { eager: true })}</div>
  <div class="title-info">
    <p class="crumb"><a href="../../${isMovie ? 'movie' : 'tv'}/">${isMovie ? '电影' : '剧集'}</a> / ${platformLabel(t.platform, '../../')}</p>
    <h1>${esc(t.title)}</h1>
    ${t.titleAlt ? `<p class="origin">${esc(t.titleAlt)}</p>` : ''}
    <div class="meta big">
      ${t.vote ? `<span class="tag rate">★ ${Number(t.vote).toFixed(1)}</span>` : ''}
      ${t.popularity ? `<span class="tag pop">热度 ${Math.round(t.popularity)}</span>` : ''}
      ${t.genres.map((g) => `<span class="tag">${esc(g)}</span>`).join('')}
      <span class="tag net">${esc(t.platform)}</span>
      ${!isMovie && t.seasons ? `<span class="tag">共 ${t.seasons} 季</span>` : ''}
      ${t.language ? `<span class="tag">原声 ${esc(t.language.toUpperCase())}</span>` : ''}
      ${t.first ? `<span class="tag">${isMovie ? '上映' : '首播'} ${esc(t.first.slice(0, 4))}</span>` : ''}
      ${t.status && !isMovie ? `<span class="tag">${esc(t.status)}</span>` : ''}
    </div>
    ${t.companies.length ? `<p class="companies">${t.companies.slice(0, 3).map(esc).join(' · ')}</p>` : ''}
    <p class="overview${overviewLong ? ' overview-clamp' : ''}" data-overview>${esc(overviewText)}</p>
    ${overviewLong ? `<button class="btn ghost overview-toggle" data-overview-toggle aria-expanded="false">展开全文</button>` : ''}
    <div class="actions">
      ${winList.length ? `<a class="btn" href="../../ics/${t.key}.ics" download>下载日历 (.ics)</a>` : ''}
      <button class="btn ghost star-btn" ${followAttrs} aria-pressed="false">☆ 收藏</button>
      <button class="btn ghost" data-share data-url="${esc(shareUrl)}" data-title="${esc(t.title)}">分享</button>
      ${t.homepage ? `<a class="btn ghost" href="${esc(t.homepage)}" target="_blank" rel="noopener nofollow">官网</a>` : ''}
      ${t.imdb_id ? `<a class="btn ghost" href="https://www.imdb.com/title/${esc(t.imdb_id)}" target="_blank" rel="noopener nofollow">IMDB</a>` : ''}
      ${t.id ? `<a class="btn ghost" href="${esc(tmdbUrl)}" target="_blank" rel="noopener nofollow">TMDB</a>` : ''}
    </div>
  </div>
</section>

<h2 class="section-title">${isMovie ? '上映信息' : '播出记录'}<span class="section-note">北京时间</span></h2>
${seasonTabs}
<div class="schedule">
  ${list.length ? list.map((e) => {
    // Out-of-window records (retained past episodes) have no day page in this
    // build; render their date as plain text instead of a 404-linked anchor.
    const dayCell = byDate.has(e.date)
      ? `<a class="row-date" href="../../day/${e.date}/">${fmtShort(e.date)}<em>${weekdayOf(e.date)}</em></a>`
      : `<span class="row-date">${fmtShort(e.date)}<em>${weekdayOf(e.date)}</em></span>`;
    const isPast = e.date < TODAY;
    return `<div class="row${isPast ? ' is-past' : ''}" data-item data-type="${e.type}" data-season="${e.season}" data-title="${esc((e.title + ' ' + (e.epTitle || '')).toLowerCase())}">
    ${dayCell}
    <div class="row-main">
      <span class="row-sub">${esc(e.type === 'movie' ? '院线上映' : e.sub)}${e.time ? ` · ${e.time}` : ''}${e.runtime ? ` · ${e.runtime}分钟` : ''}</span>
      ${e.type !== 'movie' && e.epTitle ? `<span class="row-ep">${esc(e.epTitle)}</span>` : ''}
    </div>
    <span class="row-status">${statusTags(e)}</span>
    <span class="row-rel">${relDay(e.date)}</span>
  </div>`;
  }).join('') : `<p class="muted">当前日历范围内暂无${isMovie ? '上映' : '播出'}安排，可先收藏并用日历订阅关注后续更新。</p>`}
</div>
${next ? `<p class="next-hint">${next.date >= TODAY ? '下一次：' : '最近一次：'}${fmtCN(next.date)}（${weekdayOf(next.date)}${next.time ? ' ' + next.time : ''}）</p>` : ''}
${related.length ? `<h2 class="section-title">更多${isMovie ? '电影' : '剧集'}</h2>
<div class="cards">${related.map((x) => titleCard(x, '../../')).join('')}</div>` : ''}`;

    // large social preview: prefer the 16:9 backdrop over the small poster
    const ogImage = t.backdrop || t.poster || '';
    const ogW = t.backdrop ? 780 : (t.poster ? 342 : 0);
    const ogH = t.backdrop ? 439 : (t.poster ? 513 : 0);
    writePage(t.url, layout({
      title: `${t.title} ${isMovie ? '上映日期与排片信息' : '播出时间表与更新时间'}`,
      desc: pageDesc,
      url: t.url, root: '../../', body, jsonld, cls: 'page-title',
      image: ogImage, imageW: ogW, imageH: ogH,
      type: isMovie ? 'video.movie' : 'video.tv_show',
    }));
    pagesIndex.push({ url: t.url, lastmod: GENERATED_DATE, priority: '0.7' });
  }
}

// index pages for tv / movie
function buildTypeIndex(type) {
  const nextDate = (t) => (nextByKey.get(t.key) || {}).date || '9999';
  const list = [...titles.values()].filter((t) => t.type === type).sort((a, b) => {
    return nextDate(a).localeCompare(nextDate(b)) || b.title.localeCompare(a.title);
  });

  const heading = type === 'tv' ? '在播剧集' : '新上映电影';
  const lead = type === 'tv'
    ? `共 ${list.length} 部在播与即将开播的剧集，按下一次播出时间排列，点进任意一部可看完整时间表。`
    : `共 ${list.length} 部正在上映与即将上映的电影，按上映时间排列，点进任意一部可看上映信息。`;

  // genre chips from the data itself — only genres shared by 2+ titles are useful
  const genreCounts = new Map();
  for (const t of list) for (const g of t.genres || []) genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
  const genres = [...genreCounts.entries()].filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1]).slice(0, 10).map(([g]) => g);

  // 200+ cards in one DOM is the single heaviest page on the site: render the
  // first screenful and keep the rest behind a reveal (still in the HTML, so
  // crawlers and in-page search see everything)
  const FIRST = 60;
  const head = list.slice(0, FIRST);
  const tail = list.slice(FIRST);

  const body = `
<section class="page-head">
  <h1>${heading}</h1>
  <p class="muted">${lead}</p>
</section>
${filterBar({ types: [type], genres, sort: true, status: false, placeholder: '筛选本页作品' })}
${compareLine('../')}
<div class="cards" data-filterable data-sortable>
  ${head.map((t) => titleCard(t, '../')).join('')}
</div>
${tail.length ? `<div class="cards" data-filterable data-sortable data-more hidden>
  ${tail.map((t) => titleCard(t, '../')).join('')}
</div>
<p class="more-wrap"><button class="btn ghost" data-more-btn data-more-count="${tail.length}">显示其余 ${tail.length} 部</button></p>` : ''}
<p class="more-link"><a href="../calendar/${monthOf(TODAY)}/">按月查看 →</a></p>`;

  writePage(`${type}/`, layout({
    title: type === 'tv' ? '在播剧集列表｜更新时间与播出平台' : '正在上映与即将上映电影列表｜上映日期与评分',
    desc: type === 'tv'
      ? `共收录 ${list.length} 部在播与即将开播的海外剧集，列出每部剧的下一次播出日期、时间、播出平台与评分，支持按播出时间、评分或名称排序。`
      : `共收录 ${list.length} 部正在上映与即将上映的电影，列出上映日期、发行方与评分，支持按上映时间、评分或名称排序。`,
    url: `${type}/`, root: '../', body, cls: 'page-index',
    jsonld: {
      '@context': 'https://schema.org', '@type': 'ItemList',
      name: heading,
      numberOfItems: list.length,
      itemListElement: list.slice(0, 50).map((t, i) => ({
        '@type': 'ListItem', position: i + 1, name: t.title,
        url: SITE_URL ? `${SITE_URL}/${t.url}` : t.url,
      })),
    },
  }));
  pagesIndex.push({ url: `${type}/`, lastmod: GENERATED_DATE, priority: '0.8' });
}

// platform page
function buildPlatforms() {
  const map = new Map();
  for (const e of entries) {
    const p = e.platform || '其他';
    if (!map.has(p)) map.set(p, []);
    map.get(p).push(e);
  }
  buildPlatformIndex(map);
  writePlatformPages(map);
  retireDuplicatePlatformPages();
}

// dist/ is an archive, but a platform page is a *view* of the current window.
// When a platform's slug moves (before slugs were stable), the old directory
// stayed behind with the identical <title>, and check.js fails on any duplicate
// <title>. Older pages still link to that URL, so it cannot simply be deleted:
// retire it into a small "moved" page that keeps the URL working and carries a
// title of its own.
function retireDuplicatePlatformPages() {
  const dir = path.join(DIST, 'platform');
  if (!fs.existsSync(dir)) return 0;
  const keep = new Set([...platformPages].map((p) => platformPageSlug(p)));
  const byEscapedName = new Map([...PLATFORM_SLUGS].map(([name, slug]) => [esc(name), slug]));
  let retired = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory() || keep.has(ent.name)) continue;
    const file = path.join(dir, ent.name, 'index.html');
    let html = '';
    try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const m = html.match(/<h1>([^<]*) 播出日历<\/h1>/);
    const canonical = m && byEscapedName.get(m[1]);
    // platform no longer in the window: nobody else claims that name, leave the archive as is
    if (!canonical || canonical === ent.name) continue;
    const label = m[1];
    fs.writeFileSync(file, `<!doctype html>
<html lang="${CONFIG.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${label} 播出日历（旧地址：${ent.name}）</title>
<meta name="description" content="${label}的平台页已迁移，请前往新地址查看当前排期。">
<meta name="robots" content="noindex">
<link rel="canonical" href="../../platform/${canonical}/">
<meta http-equiv="refresh" content="0; url=../../platform/${canonical}/">
</head>
<body><p><a href="../../platform/${canonical}/">${label} 播出日历 →</a></p></body>
</html>
`);
    retired++;
  }
  if (retired) console.log(`platform pages retired: ${retired} stale duplicate(s) redirected`);
  return retired;
}

// /platform/ — the "by platform" view the homepage switch points at
function buildPlatformIndex(map) {
  const rows = [...platformPages].sort((a, b) => (map.get(b)?.length || 0) - (map.get(a)?.length || 0) || a.localeCompare(b));
  const body = `
${introBlock({
    h1: '按平台看排期',
    sub: `${rows.length} 个平台 · 共 ${entries.length} 条排期 · 时间均为北京时间`,
    root: '../',
    view: 'platform',
  })}
<div class="plat-grid">
  ${rows.map((p) => `<a class="plat" href="${platformPageSlug(p)}/"><span>${esc(p)}</span><em>${(map.get(p) || []).length}</em></a>`).join('')}
</div>
<p class="more-link"><a href="../calendar/${monthOf(TODAY)}/">完整月历 →</a> <a href="../index.html">回到按日期 →</a></p>`;
  writePage('platform/', layout({
    title: '按平台看排期',
    desc: `按频道与平台浏览剧集更新时间表与院线新片上映排期，共 ${rows.length} 个平台、${entries.length} 条在播条目，时间均为北京时间。`,
    url: 'platform/',
    root: '../',
    body,
  }));
  pagesIndex.push({ url: 'platform/', lastmod: GENERATED_DATE, priority: '0.8' });
}

function writePlatformPages(map) {
  for (const [platform, list] of map) {
    if (!platformPages.has(platform)) continue;
    const slug = platformPageSlug(platform);
    const url = `platform/${slug}/`;
    const byDay = new Map();
    for (const e of list) {
      if (!byDay.has(e.date)) byDay.set(e.date, []);
      byDay.get(e.date).push(e);
    }
    const platformDays = [...byDay.keys()].sort();
    const body = `
<section class="page-head">
  <p class="crumb"><a href="../../">首页</a> / <a href="../">平台</a></p>
  <h1>${esc(platform)} 播出日历</h1>
  <p class="muted">共 ${list.length} 条排期 · ${platformDays.length} 个播出日 · 时间为北京时间</p>
</section>
${platformDays.map((d) => {
  const dayList = byDay.get(d);
  return `<section class="dayblock">
  <div class="dayhead">
    <h2 class="dhead"><a class="dlink" href="../../day/${d}/"><span class="dnum">${fmtShort(d)}</span><span class="dweek">${weekdayOf(d)}</span></a></h2>
    <span class="dcount">${dayList.length} 条</span>
  </div>
  <div class="strip">${dayList.map((e) => stripTile(e, '../../')).join('')}</div>
</section>`;
}).join('')}`;
    writePage(url, layout({
      title: `${platform} 剧集与电影播出日历`,
      desc: `${platform} 旗下剧集更新时间表与电影上映排期，共 ${list.length} 条，按日期排列，每日更新。`,
      url, root: '../../', body,
    }));
    pagesIndex.push({ url, lastmod: GENERATED_DATE, priority: '0.5' });
  }
}

// subscribe page
function buildSubscribe() {
  const nextDate = (t) => (nextByKey.get(t.key) || {}).date || '9999';
  // ordered by next airing: the 40-item list is a shortcut, not a dump of Map order
  const quick = [...titles.values()]
    .sort((a, b) => nextDate(a).localeCompare(nextDate(b)) || b.title.localeCompare(a.title))
    .slice(0, 40);
  const allUrl = SITE_URL ? `${SITE_URL}/ics/all.ics` : '';
  const body = `
<section class="page-head">
  <h1>订阅播出日历</h1>
  <p class="muted">把排期加进你的日历应用，新集数自动出现。日历事件按<b>北京时间</b>写入，在手机和电脑的日历里显示的都是同一时刻。</p>
</section>
<div class="panel">
  <h2>整站日历</h2>
  <p>包含本站当前窗口内全部剧集与电影排期。可直接下载，也可以在日历应用里「订阅日历 / 通过 URL 添加」粘贴链接，之后自动同步。</p>
  <p><a class="btn" href="../ics/all.ics" download>下载 all.ics</a>
    <a class="btn ghost" href="../ics/tv.ics" download>只看剧集</a>
    <a class="btn ghost" href="../ics/movie.ics" download>只看电影</a></p>
  <p class="muted small">按月：${months.map((m) => `<a class="btn ghost" href="../ics/${m}.ics" download>${m}</a>`).join(' ')}</p>
  <pre class="code">${allUrl || 'https://&lt;你的域名&gt;/ics/all.ics'}</pre>
  ${allUrl ? `<p class="muted small">Apple 日历 / iPhone 可直接用：<a href="${allUrl.replace(/^https?:\/\//, 'webcal://')}">webcal 订阅</a></p>` : ''}
</div>
<div class="panel">
  <h2>单部作品</h2>
  <p>在每部剧 / 电影的详情页点「下载日历 (.ics)」，只订阅这一部。下面是最近要播的 40 部。</p>
  <div class="list compact">
    ${quick.map((t) => {
      const n = nextByKey.get(t.key);
      return `<a class="row mini-row" href="../${t.url}"><span class="row-name">${esc(t.title)}</span><span class="row-when">${n ? `${fmtShort(n.date)}<em>${n.time || ''}</em>` : esc(t.platform)}</span></a>`;
    }).join('')}
  </div>
</div>
<div class="panel">
  <h2>RSS</h2>
  <p>按天推送当天排期，时间同样是北京时间。剧集与电影各有一个源，方便只订其中一类。</p>
  <p class="actions">
    <a class="btn ghost" href="../feed.xml">全部更新</a>
    <a class="btn ghost" href="../feed-tv.xml">只看剧集</a>
    <a class="btn ghost" href="../feed-movie.xml">只看电影</a>
  </p>
</div>`;
  writePage('subscribe/', layout({
    title: '订阅剧集与电影日历（iCal / RSS，北京时间）',
    desc: '把剧集更新时间表与电影上映日历加入 Google Calendar、Apple 日历或 Outlook：下载或订阅北京时间的 iCal (.ics) 日历文件，也可通过 RSS 获取每日更新。',
    url: 'subscribe/', root: '../', body,
  }));
  pagesIndex.push({ url: 'subscribe/', lastmod: GENERATED_DATE, priority: '0.6' });
}

// my follows — client-rendered from localStorage + data/entries.json
function buildFollow() {
  const body = `
<section class="page-head">
  <h1>我的追剧</h1>
  <p class="muted">收藏的剧集与电影集中在这里，按时间排好。收藏只保存在当前浏览器，无需登录。</p>
</section>
<div class="panel follow-panel" data-follow-app>
  <p class="empty-hint" data-follow-loading>正在读取收藏…</p>
</div>
<noscript><p class="muted">需要开启 JavaScript 才能查看本地收藏。</p></noscript>`;
  writePage('follow/', layout({
    title: '我的追剧',
    desc: '查看收藏的剧集与电影排期，导出个人日历。',
    url: 'follow/', root: '../', body, cls: 'page-follow',
    robots: 'noindex,follow',
  }));
}

// site-wide search — client-rendered from data/search.json
function buildSearch() {
  const body = `
<section class="page-head">
  <h1>搜索</h1>
  <p class="muted">输入剧名、电影名或平台，支持中英文名。</p>
</section>
<div class="search-page" data-search-page>
  <div class="search-box">
    <input type="search" placeholder="搜索剧集 / 电影 / 平台" data-search-global aria-label="全站搜索" autocomplete="off">
  </div>
  <p class="hint" data-search-hint>共收录 ${titles.size} 部作品</p>
  <div class="list" data-search-results></div>
</div>`;
  writePage('search/', layout({
    title: '搜索',
    desc: '搜索站内剧集与电影，查看播出时间表与上映日期。',
    url: 'search/', root: '../', body, cls: 'page-search',
    robots: 'noindex,follow',
  }));
}

// about
function buildAbout() {
  const body = `
<section class="page-head">
  <h1>关于本站</h1>
  <p class="muted">一个纯静态的剧集 / 电影播出日历，只做排期索引。</p>
</section>
<div class="panel prose">
  <h2>这个站做什么</h2>
  <p>把每周的剧集更新与院线新片排期整理成一张日历：今天有什么可看、接下来一周排了什么、每部剧下一次更新在哪天。全部页面预渲染成静态文件，打开即读，不需要登录。</p>
  <h2>数据来源</h2>
  <p>剧集与电影元数据、海报来自 <a href="https://www.themoviedb.org/" target="_blank" rel="noopener nofollow">TMDB</a>：剧集取每集首播日期，电影取院线上映日期。播出排期另参考 <a href="https://www.tvmaze.com/" target="_blank" rel="noopener nofollow">TVMaze</a> 的美国电视节目表作补充与交叉校验，条目收录仍以 TMDB 数据为准。海报版权归各制片方与发行方所有。</p>
  <h2>更新方式</h2>
  <p>GitHub Actions 定时任务每天运行多次，拉取最新排期后增量生成页面：新页面覆盖旧版，已发布页面的链接长期保留，不会因为排期过期而失效。</p>
  <h2>收录范围</h2>
  <p>剧集收录在播与即将开播的常规剧集，特别篇（Season 0）不收录；电影收录院线上映条目，流媒体独播片不在日历内。脱口秀、新闻、肥皂剧与竞猜类节目默认排除。</p>
  <h2>时间口径</h2>
  <p>站内所有日期与播出时间都是<b>北京时间（UTC+8）</b>。数据源给出的是美国当地的播出时间（如美国东部时间 21:00），构建时按原始时区换算成北京时间，所以一部美东时间周一晚 21:00 播出的剧，在本站显示为周二上午 10:00；夏令时切换期间同样按真实时刻换算，不会差一小时。日历订阅（.ics）写入的是绝对时刻，在任何时区的日历里都是同一瞬间。</p>
  <h2>标题语言</h2>
  <p>标题、简介与集名优先显示 TMDB 的简体中文译名；没有中文译名的作品回落显示英文原名，详情页同时保留原名，方便对照。</p>
  <h2>版权与声明</h2>
  <p>${esc(CONFIG.attribution.tmdbZh)}</p>
</div>`;
  writePage('about/', layout({
    title: '关于本站｜数据来源与更新方式',
    desc: `${CONFIG.name}是一个纯静态的剧集与电影播出日历，数据来自 TMDB 与 TVMaze，GitHub Actions 定时增量更新页面并长期保留已发布链接。`,
    url: 'about/', root: '../', body, cls: 'page-about',
  }));
  pagesIndex.push({ url: 'about/', lastmod: GENERATED_DATE, priority: '0.4' });
}

/* ------------------------------------------------------------------ */
/* feeds                                                               */
/* ------------------------------------------------------------------ */
// ICS writing lives in ics.js (shared, tested). Every event carries an absolute
// UTC instant derived from 北京时间, so calendars show the same moment everywhere.
const ICS_HOST = (SITE_URL || 'tv-date.local').replace(/^https?:\/\//, '');
const DTSTAMP = new Date(RAW.generated_at || Date.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

function buildIcs() {
  const writeIcs = (rel, name, list) => {
    const file = path.join(DIST, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, icsCalendar(name, list, { host: ICS_HOST, siteUrl: SITE_URL, dtstamp: DTSTAMP }));
  };

  writeIcs('ics/all.ics', `${CONFIG.name} · 全部排期`, entries);
  writeIcs('ics/tv.ics', `${CONFIG.name} · 剧集`, entries.filter((e) => e.type === 'tv'));
  writeIcs('ics/movie.ics', `${CONFIG.name} · 电影`, entries.filter((e) => e.type === 'movie'));

  for (const m of months) {
    writeIcs(`ics/${m}.ics`, `${CONFIG.name} · ${m}`, entriesByMonth.get(m) || []);
  }

  for (const t of titles.values()) {
    const list = entriesByKey.get(t.key) || [];
    if (!list.length) continue;
    writeIcs(`ics/${t.key}.ics`, `${CONFIG.name} · ${t.title}`, list);
  }
}

// One feed per taste: everything, TV only, movies only. pubDate is anchored to
// the 北京时间 midnight of the day bucket, so a reader in any zone shows the CN day.
function buildFeed() {
  const base = SITE_URL || '';
  const feedDays = dates.filter((d) => d >= TODAY && d <= addDays(TODAY, CONFIG.feeds.rssItemDays));

  const writeFeed = (file, type, title, desc) => {
    const items = feedDays
      .map((d) => {
        const all = byDate.get(d) || [];
        const list = type ? all.filter((e) => e.type === type) : all;
        const names = list.slice(0, 6).map((e) => `${e.title}${e.type === 'tv' ? ' ' + e.sub : ''}`).join('、');
        const label = type === 'tv' ? '剧集更新' : type === 'movie' ? '电影上映' : '剧集更新与电影上映';
        return { d, list, names, label };
      })
      .filter((x) => x.list.length)
      .map((x) => `<item>
  <title>${esc(fmtCN(x.d))} ${weekdayOf(x.d)} ${x.label}（${x.list.length} 条）</title>
  <link>${base}/day/${x.d}/</link>
  <guid isPermaLink="true">${base}/day/${x.d}/</guid>
  <pubDate>${new Date(x.d + 'T00:00:00+08:00').toUTCString()}</pubDate>
  <description>${esc(x.names)}</description>
</item>`).join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
<title>${esc(title)}</title>
<link>${base}/</link>
<description>${esc(desc)}</description>
<language>zh-cn</language>
<lastBuildDate>${new Date(RAW.generated_at).toUTCString()}</lastBuildDate>
<atom:link href="${base}/${file}" rel="self" type="application/rss+xml"/>
${items}
</channel></rss>`;
    fs.writeFileSync(path.join(DIST, file), xml);
  };

  writeFeed('feed.xml', null, `${CONFIG.name} · 北京时间排期`, CONFIG.description);
  writeFeed('feed-tv.xml', 'tv', `${CONFIG.name} · 剧集更新时间表`, '美剧与剧集的北京时间播出排期。');
  writeFeed('feed-movie.xml', 'movie', `${CONFIG.name} · 电影上映时间表`, '院线电影的北京时间上映排期。');
}

// Keep lastmod stable across builds unless the page content really changed.
// The footer build timestamp is normalized out by pageFingerprint().
function updateLastmods() {
  const next = {};
  for (const p of pagesIndex) {
    const rel = p.url === 'index.html' ? 'index.html' : `${p.url}index.html`;
    const file = path.join(DIST, rel);
    const h = fs.existsSync(file) ? pageFingerprint(fs.readFileSync(file, 'utf8')) : '';
    const prev = lastmodMap[p.url];
    if (prev && prev.h === h && prev.m) p.lastmod = prev.m;
    next[p.url] = { h, m: p.lastmod };
  }
  fs.mkdirSync(path.join(DIST, 'data'), { recursive: true });
  fs.writeFileSync(LASTMOD_FILE, JSON.stringify(next));
}

function buildSitemap() {
  const base = SITE_URL || '';
  // Only current-window pages go into the sitemap. Historical pages keep their
  // files in dist/ (so old URLs still resolve) but are intentionally left out
  // of the index: they are past their useful life for search engines, and this
  // keeps the sitemap bounded at a few hundred URLs instead of growing forever.
  const byUrl = new Map(pagesIndex.map((p) => [p.url, p]));
  const urls = [...byUrl.keys()]
    .filter((url) => url !== '404.html')
    .sort((a, b) => a.localeCompare(b))
    .map((url) => {
      const page = byUrl.get(url);
      return `  <url><loc>${base}/${url}</loc><lastmod>${page.lastmod}</lastmod><priority>${page.priority}</priority></url>`;
    })
    .join('\n');
  fs.writeFileSync(path.join(DIST, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`);

  fs.writeFileSync(path.join(DIST, 'robots.txt'),
    `User-agent: *\nAllow: /\n${base ? `Sitemap: ${base}/sitemap.xml\n` : ''}`);

  // a sitemap that keeps growing means the window filter stopped working
  if (!RAW.demo && CONFIG.maxSitemapUrls && pagesIndex.length > CONFIG.maxSitemapUrls) {
    console.error(`::error title=sitemap-guard::sitemap would list ${pagesIndex.length} URLs, over maxSitemapUrls=${CONFIG.maxSitemapUrls}`);
    process.exit(1);
  }
}

// IndexNow should only ping pages whose content actually changed this run.
// Snapshot the old HTML before any write, then diff after the build.
const previousHashes = new Map();
function snapshotExistingPages() {
  if (!fs.existsSync(DIST)) return;
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (ent.name !== 'data') walk(p); continue; }
      if (ent.name !== 'index.html') continue;
      const rel = path.relative(DIST, p).replace(/\\/g, '/');
      const url = rel === 'index.html' ? 'index.html' : rel.replace(/index\.html$/, '');
      previousHashes.set(url, pageFingerprint(fs.readFileSync(p, 'utf8')));
    }
  };
  walk(DIST);
}

function buildChangedList() {
  const changed = [];
  for (const { url } of pagesIndex) {
    const rel = url === 'index.html' ? 'index.html' : `${url}index.html`;
    const file = path.join(DIST, rel);
    const hash = fs.existsSync(file)
      ? pageFingerprint(fs.readFileSync(file, 'utf8')) : '';
    if (previousHashes.get(url) !== hash) changed.push(url);
  }
  fs.mkdirSync(path.join(DIST, 'data'), { recursive: true });
  fs.writeFileSync(path.join(DIST, 'data', 'changed.txt'), changed.join('\n') + '\n');
  return changed.length;
}

/* ------------------------------------------------------------------ */
/* data + static assets                                                */
/* ------------------------------------------------------------------ */
function buildData() {
  const slim = entries.map((e) => ({
    id: e.id, type: e.type, key: e.key, title: e.title, title_alt: e.titleAlt || '', sub: e.sub, ep: e.epTitle,
    date: e.date, time: e.time || '', air_at: e.airAt || '',
    premiere: !!e.premiere, finale: !!e.finale,
    platform: e.platform, poster: e.localPoster || e.poster || '', url: e.url,
    vote: e.vote || 0, runtime: e.runtime || 0, genres: e.genres || [],
  }));
  fs.mkdirSync(path.join(DIST, 'data'), { recursive: true });
  fs.writeFileSync(path.join(DIST, 'data/entries.json'), JSON.stringify({
    generated_at: RAW.generated_at,
    today: TODAY,
    count: slim.length,
    entries: slim,
  }));

  // compact index for the site-wide search page
  const search = [...titles.values()].map((t) => {
    const next = nextByKey.get(t.key);
    return {
      t: t.title, a: t.titleAlt || '', u: t.url, k: t.key, y: t.type,
      p: t.platform, v: t.vote || 0, g: (t.genres || []).join(' '),
      d: next ? next.date : '', w: next ? (next.time || '') : '',
      l: t.overview ? t.overview.slice(0, 60) : '',
    };
  });
  fs.writeFileSync(path.join(DIST, 'data/search.json'), JSON.stringify(search));
}

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

// conservative JS minify: strip block comments, indentation and blank lines
// (keeps newlines so ASI behavior is unchanged)
function minifyJs(js) {
  return js
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

function copyAssets() {
  const src = path.resolve('assets');
  const dst = path.join(DIST, 'assets');
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    const from = path.join(src, f);
    const to = path.join(dst, f);
    if (f === 'styles.css') fs.writeFileSync(to, minifyCss(fs.readFileSync(from, 'utf8')));
    else if (f === 'app.js') fs.writeFileSync(to, minifyJs(fs.readFileSync(from, 'utf8')));
    else if (f !== 'sw.js') fs.copyFileSync(from, to); // root sw.js is versioned in buildPwa()
  }
}

function buildPwa() {
  const manifest = {
    id: './',
    name: `${CONFIG.name} · ${CONFIG.tagline}`,
    short_name: CONFIG.name,
    description: CONFIG.description,
    lang: CONFIG.lang,
    start_url: './',
    scope: './',
    display: 'standalone',
    background_color: '#fbfbfd',
    theme_color: '#fbfbfd',
    icons: [
      { src: './assets/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: './assets/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: './assets/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  };
  fs.writeFileSync(path.join(DIST, 'manifest.webmanifest'), JSON.stringify(manifest));
  const sw = path.resolve('assets/sw.js');
  if (fs.existsSync(sw)) {
    const src = fs.readFileSync(sw, 'utf8').replace(/__CACHE_VERSION__/g, ASSET_VER);
    fs.writeFileSync(path.join(DIST, 'sw.js'), src);
  }
}

function build404() {
  // GitHub Pages serves 404.html from arbitrary depths — external CSS/JS with
  // relative paths would 404 too, so this page stays fully self-contained
  const html = `<!doctype html>
<html lang="${CONFIG.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>页面不存在 · ${esc(CONFIG.name)}</title>
<meta name="robots" content="noindex">
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fbfbfd;color:#111621;font:15px/1.6 -apple-system,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif}
.box{text-align:center;padding:48px 24px}
h1{font-size:22px;font-weight:500;margin:16px 0 8px}
p{color:#5f5e5a;margin:0 0 24px}
a{display:inline-block;padding:10px 24px;border:1px solid #d3d1c7;border-radius:10px;color:inherit;text-decoration:none}
a:hover{border-color:#888780}
a+a{margin-left:8px}
</style>
</head>
<body>
<div class="box">
  <h1>页面不存在</h1>
  <p>链接可能输错了，或者页面已被移动。可以回首页看看今天的排期，或者搜索想找的作品。</p>
  <a href="/">回到首页</a>
  <a href="/search/">搜索作品</a>
</div>
</body>
</html>`;
  fs.writeFileSync(path.join(DIST, '404.html'), html);
}

/* ------------------------------------------------------------------ */
/* publish guard                                                       */
/* ------------------------------------------------------------------ */
// A half-failed fetch must never reach the public site: an empty or 90%-shrunk
// calendar is worse than yesterday's, and GitHub Pages has no rollback. The
// guard runs before the first write, so a rejected build leaves dist/ untouched.
function assertHealthy() {
  if (RAW.demo) return; // demo builds go to dist-demo
  const fail = (msg) => {
    console.error(`::error title=build-guard::${msg}`);
    process.exit(1);
  };
  const minEntries = Number(CONFIG.minEntries ?? 80);
  const minTitles = Number(CONFIG.minTitles ?? 60);
  let prev = null;
  try {
    const f = path.join(DIST, 'data', 'health.json');
    if (fs.existsSync(f)) prev = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch { /* no baseline yet */ }

  if (!entries.length) fail('0 entries produced — refusing to publish an empty calendar');
  if (!titles.size) fail('0 titles produced');
  if (entries.length < minEntries) fail(`only ${entries.length} entries (floor ${minEntries}) — TMDB window looks broken`);
  if (titles.size < minTitles) fail(`only ${titles.size} titles (floor ${minTitles}) — TMDB window looks broken`);
  if (prev?.entries > 0 && entries.length < prev.entries * 0.6) {
    fail(`entries dropped from ${prev.entries} to ${entries.length} (>40% loss) — treating as a failed fetch`);
  }
  if (prev?.titles > 0 && titles.size < prev.titles * 0.6) {
    fail(`titles dropped from ${prev.titles} to ${titles.size} (>40% loss) — treating as a failed fetch`);
  }
  console.log(`guard ok: ${entries.length} entries / ${titles.size} titles (previous ${prev?.entries ?? '—'}/${prev?.titles ?? '—'})`);
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */
// Incremental build: dist/ is git-tracked and retained across runs. Pages are
// written on top of what is already there, so a URL keeps resolving after its
// source data rolls out of the fetch window.
fs.mkdirSync(DIST, { recursive: true });
assertHealthy();
snapshotExistingPages();

copyAssets();
await mirrorPosters();
buildIndex();
buildMonths();
buildDays();
buildTitles();
buildTypeIndex('tv');
buildTypeIndex('movie');
buildPlatforms();buildSubscribe();
buildFollow();
buildSearch();
buildAbout();
buildIcs();
buildFeed();
updateLastmods();
buildSitemap();
buildData();
buildPwa();
build404();

// IndexNow ownership verification file — must live at https://<host>/<key>.txt
const INDEXNOW_KEY = CONFIG.indexNow?.key || '';
if (INDEXNOW_KEY) fs.writeFileSync(path.join(DIST, `${INDEXNOW_KEY}.txt`), `${INDEXNOW_KEY}\n`);

// fetch-time rejection diagnostics (public, tiny, useful for "why is X missing" questions)
if (fs.existsSync(path.resolve('data/dropped.json'))) {
  fs.mkdirSync(path.join(DIST, 'data'), { recursive: true });
  fs.copyFileSync(path.resolve('data/dropped.json'), path.join(DIST, 'data/dropped.json'));
}

// search-engine site verification files (Google Search Console, Bing Webmaster, ...)
// drop any new verification file into verify/ and it lands at the site root
const VERIFY_DIR = path.resolve('verify');
if (fs.existsSync(VERIFY_DIR)) {
  for (const f of fs.readdirSync(VERIFY_DIR)) {
    fs.copyFileSync(path.join(VERIFY_DIR, f), path.join(DIST, f));
  }
}

fs.writeFileSync(path.join(DIST, '.nojekyll'), '');

// image archive: drop files no retained page refers to any more
prunePosters();

// baseline for the next run's publish guard (tracked in git, unlike the rest of dist/data)
fs.writeFileSync(path.join(DIST, 'data', 'health.json'), JSON.stringify({
  generated_at: RAW.generated_at,
  today: TODAY,
  demo: !!RAW.demo,
  entries: entries.length,
  titles: titles.size,
  months: months.length,
  pages: pagesIndex.length,
}));

const changedCount = buildChangedList();

console.log(`built ${entries.length} entries · ${titles.size} titles · ${months.length} months · ${pagesIndex.length} pages · ${changedCount} changed → ${path.basename(DIST)}/`);
if (RAW.demo) console.log('NOTE: demo data in use — real data comes from the GitHub Actions run.');
