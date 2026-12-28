/**
 * fetch.js — pull US TV episodes + US theatrical releases from TMDB.
 *
 *   node scripts/fetch.js            # live
 *   node scripts/fetch.js --demo     # offline sample data (layout preview)
 *
 * Output: data/raw.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { api, loadEnv, img, stats } from './tmdb.js';
import { DISPLAY_TZ, dateInTZ, addDays } from './time.js';
import { tvmazeApi, tvmazeStats } from './tvmaze.js';

loadEnv();

const argv = process.argv.slice(2);
const DEMO = argv.includes('--demo');

const CONFIG = JSON.parse(fs.readFileSync(path.resolve('site.config.json'), 'utf8'));
const BACK = Number(process.env.WINDOW_BACK || CONFIG.window.back);
const FORWARD = Number(process.env.WINDOW_FORWARD || CONFIG.window.forward);
const MAX_SHOWS = Number(process.env.MAX_SHOWS || 280);
const GENRE_BLOCK = new Set((CONFIG.genreBlock || []).map((g) => g.toLowerCase()));
// genre names are localized now, so blocking has to work off TMDB genre ids resolved from the English list
let GENRE_BLOCK_IDS = new Set();
// a daily strip occupies ~40+ distinct days inside the window; a binge drop of any size
// lands on 1–3 days. Judge by occupied days, not raw episode count.
const STRIP_MAX_DAYS = Number(process.env.STRIP_MAX_DAYS || CONFIG.maxDaysPerWindow || 18);

// TMDB network ids: broadcast + premium cable + streamers most relevant to a US calendar
// 6631 = "Paramount+ with Showtime" — a separate TMDB entity from Showtime (67) and
// Paramount+ (4330); missing it dropped whole streaming originals like Dexter: Resurrection.
// NOTE: this list is supplemental coverage for long-tail shows — the network-agnostic
// window discover below finds every US show with an episode in the window regardless
// of which TMDB network entity it belongs to.
const US_NETWORKS = [2, 3, 6, 16, 19, 24, 30, 32, 34, 41, 43, 47, 49, 64, 65, 67, 71, 74, 76, 77, 88, 174, 213, 318, 453, 1024, 2739, 3353, 4330, 2552, 6631];
// pages of the network-agnostic window discover (20 shows/page)
const GLOBAL_WINDOW_PAGES = Number(process.env.GLOBAL_WINDOW_PAGES || 10);

// TVMaze is a schedule SUPPLEMENT for US linear TV (one /schedule request per day
// covers every network — no id enumeration). Set TVMAZE_OFF=1 or
// site.config.json tvmaze.enabled=false to disable.
const TVMAZE_ENABLED = !process.env.TVMAZE_OFF && CONFIG.tvmaze?.enabled !== false;

// The published calendar is 北京时间. TMDB and TVMaze publish US calendar dates,
// so every query window is widened by a day on each side; build.js converts each
// airing to 北京时间 and clips the result to the exact CN window. Without the
// buffer an episode airing 21:00 ET on the window's last day (10:00 BJT the day
// after) would be silently lost.
const TZ = CONFIG.timezone || DISPLAY_TZ;
const TODAY = process.env.FETCH_TODAY || dateInTZ(TZ);
const START = addDays(TODAY, -BACK);
const END = addDays(TODAY, FORWARD);
const Q_START = addDays(START, -1);
const Q_END = addDays(END, 1);

const inWindow = (d) => !!d && d >= Q_START && d <= Q_END;

// rejection diagnostics: why a candidate did not make it into raw.json
// (written to data/dropped.json, deployed to dist/data/dropped.json for inspection)
const dropped = [];
const drop = (stage, id, name, extra = '') => {
  dropped.push({ stage, id, name, extra });
  log(`dropped [${stage}] ${name} (${id})${extra ? ' — ' + extra : ''}`);
};

function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }

/* ------------------------------------------------------------------ */
/* TV                                                                  */
/* ------------------------------------------------------------------ */
async function tvCandidates() {
  const seen = new Map();
  // windowHit: the candidate came from a discover query already scoped to the air-date
  // window, so a missing/stale next_episode_to_air later must not veto it.
  // srcs: which candidate sources found it (diagnostics).
  const add = (list = [], windowHit = false, src = '') => {
    for (const s of list) {
      if (!s || !s.id) continue;
      const cur = seen.get(s.id);
      if (!cur) seen.set(s.id, { id: s.id, popularity: s.popularity || 0, name: s.name, windowHit, srcs: [src] });
      else {
        if (windowHit) cur.windowHit = true;
        if (src && !cur.srcs.includes(src)) cur.srcs.push(src);
      }
    }
  };

  // 1) shows airing in the next 7 days / today — highest signal
  for (let page = 1; page <= 3; page++) {
    try { add((await api('/tv/on_the_air', { page })).results, false, 'on_the_air'); }
    catch (e) { log('on_the_air p' + page, e.message); }
  }
  for (let page = 1; page <= 2; page++) {
    try { add((await api('/tv/airing_today', { page })).results, false, 'airing_today'); }
    catch (e) { log('airing_today p' + page, e.message); }
  }

  // 2) currently popular shows (covers returning series outside the 7-day window)
  for (let page = 1; page <= 4; page++) {
    try { add((await api('/tv/popular', { page })).results, false, 'popular'); }
    catch (e) { log('popular p' + page, e.message); }
  }

  // 3) discover by air-date window, scoped to major US networks.
  // One page per network is enough: it is a coverage supplement for long-tail
  // cable shows, and the global window discover below already returns every US
  // show airing in the window. Three pages each cost ~90 requests per run for
  // candidates the global query rediscovers (and the candidate cap drops anyway).
  for (const network of US_NETWORKS) {
    try {
      const r = await api('/discover/tv', {
        with_networks: network,
        with_origin_country: 'US',
        with_original_language: 'en',
        'air_date.gte': Q_START,
        'air_date.lte': Q_END,
        sort_by: 'popularity.desc',
        page: 1,
      });
      add(r.results, true, 'discover:' + network);
    } catch (e) {
      log('discover/tv net' + network, e.message);
    }
  }

  // 4) network-agnostic window discover — the safety net that makes the static
  // US_NETWORKS list non-critical: any US show with an episode inside the window
  // is found here even if its TMDB network entity is missing from the list.
  for (let page = 1; page <= GLOBAL_WINDOW_PAGES; page++) {
    try {
      const r = await api('/discover/tv', {
        with_origin_country: 'US',
        with_original_language: 'en',
        'air_date.gte': Q_START,
        'air_date.lte': Q_END,
        sort_by: 'popularity.desc',
        page,
      });
      add(r.results, true, 'discover:global');
      if (page >= (r.total_pages || 1)) break;
    } catch (e) {
      log('discover/tv global p' + page, e.message);
      break;
    }
  }

  // rank window hits first: with the candidate cap, a merely-popular idle show
  // must never evict a show that provably airs inside the window
  const ranked = [...seen.values()].sort((a, b) => (b.windowHit - a.windowHit) || (b.popularity - a.popularity));
  for (const c of ranked.slice(MAX_SHOWS)) drop('candidate-cap', c.id, c.name || String(c.id));
  // per-source candidate counts — watch these to notice when a source underperforms
  const srcCounts = {};
  for (const c of ranked) for (const s of c.srcs) srcCounts[s] = (srcCounts[s] || 0) + 1;
  log('candidates by source: ' + JSON.stringify(srcCounts));
  return ranked.slice(0, MAX_SHOWS);
}

/**
 * Fetch shows from TMDB candidates.
 *
 * imdbIndex maps "tt..." imdb id → { tmdbId, name, stage, show } for every candidate
 * that got far enough to load its detail (kept or dropped, and at which stage).
 * It is the dedup bridge for TVMaze: schedule entries can only ever merge into
 * or point at a TMDB show that already went through this pipeline — a TVMaze id
 * can never create a second entry for the same series.
 */
async function collectShows(candidates, imdbIndex = new Map()) {
  const shows = [];
  const CONCURRENCY = Math.max(1, Number(process.env.FETCH_CONCURRENCY || 4));
  let cursor = 0;
  let done = 0;

  // Requests stay serialized by the global TMDB throttle (~4 req/s), but a show's
  // detail + up to 3 season calls now overlap with other shows instead of forming
  // one long await chain. This is the difference between a 4-minute fetch and one
  // brushing the CI timeout.
  async function handle(c) {
    try {
      const detail = await api(`/tv/${c.id}`, { append_to_response: 'external_ids' });
      const imdb = detail.external_ids?.imdb_id || '';
      if (imdb && !imdbIndex.has(imdb)) {
        imdbIndex.set(imdb, { tmdbId: detail.id, name: detail.name, stage: 'pending', show: null });
      }
      // keep drop() and the imdb index in sync — TVMaze respects drops (genre/language/
      // country) but may resurrect prefilter/no-episodes/cap misses with schedule evidence
      const fail = (stage, extra = '') => {
        if (imdb && imdbIndex.has(imdb)) imdbIndex.get(imdb).stage = stage;
        drop(stage, c.id, detail.name, extra);
      };
      // Chinese-first: fall back to the English synopsis only when the zh translation is empty
      let overviewFallback = '';
      if (!detail.overview && detail.original_language === 'en') {
        try { overviewFallback = (await api(`/tv/${c.id}`, { language: 'en-US' })).overview || ''; } catch { /* optional */ }
      }
      const countries = detail.origin_country || [];
      // US-produced, English-language scripted / reality only
      if (!countries.includes('US')) { fail('origin-country', countries.join(',')); return; }
      if (detail.original_language !== 'en') { fail('language', detail.original_language); return; }
      if (GENRE_BLOCK.size && (detail.genres || []).some((g) => (GENRE_BLOCK_IDS.size ? GENRE_BLOCK_IDS.has(g.id) : GENRE_BLOCK.has(g.name.toLowerCase())))) {
        fail('genre-block', (detail.genres || []).map((g) => g.name).join(','));
        return;
      }

      // pre-filter with TMDB's episode pointers so we skip season requests for idle shows.
      // Skip the check for shows discovered via a window-scoped query: TMDB's
      // next_episode_to_air can lag behind reality, and discover already proved the show
      // has an episode airing inside the window.
      if (!c.windowHit) {
        const hints = [detail.next_episode_to_air?.air_date, detail.last_episode_to_air?.air_date, detail.last_air_date]
          .filter(Boolean);
        if (!hints.some(inWindow)) { fail('prefilter', hints.join(',')); return; }
      }

      // keep the seasons most likely to hold in-window episodes: the two newest aired
      // seasons plus any season TMDB's episode pointers reference (covers upcoming
      // seasons whose season-level air_date TMDB hasn't filled in yet)
      const hintSeasons = new Set(
        [detail.next_episode_to_air?.season_number, detail.last_episode_to_air?.season_number].filter((v) => v != null)
      );
      const seasons = (detail.seasons || [])
        .filter((s) => s.season_number > 0 && ((s.air_date && s.air_date <= Q_END) || hintSeasons.has(s.season_number)))
        .sort((a, b) => b.season_number - a.season_number)
        .slice(0, 3);

      const episodes = [];
      let inWindowCount = 0;
      for (const s of seasons) {
        let data;
        try {
          data = await api(`/tv/${c.id}/season/${s.season_number}`);
        } catch (e) {
          // one failed season must not discard the whole show
          log(`season ${c.id} S${s.season_number} failed: ${e.message}`);
          continue;
        }
        const seasonEps = data.episodes || [];
        // The season endpoint omits episodes that have not aired yet, so its array
        // length would make the latest aired episode look like a finale. The show
        // detail's season.episode_count holds the planned total for the season.
        const seasonMeta = (detail.seasons || []).find((x) => x.season_number === s.season_number);
        const lastEpNo = seasonEps.reduce((m, x) => Math.max(m, x.episode_number || 0), 0);
        const totalEps = Math.max(Number(seasonMeta?.episode_count) || 0, lastEpNo);
        for (const ep of seasonEps) {
          // Keep past episodes too (the detail page's 播出记录 needs them), but drop
          // undated episodes and anything beyond the forward query horizon.
          if (!ep.air_date || ep.air_date > Q_END) continue;
          if (inWindow(ep.air_date)) inWindowCount++;
          episodes.push({
            season: ep.season_number,
            episode: ep.episode_number,
            name: ep.name && ep.name.trim().toUpperCase() !== 'TBA' ? ep.name : '',
            air_date: ep.air_date,
            // exact UTC instant, filled in later from TVMaze's schedule (airstamp)
            air_at: null,
            premiere: ep.episode_number === 1,
            finale: totalEps > 0 && ep.episode_number === totalEps,
            overview: ep.overview || '',
            still: img(ep.still_path, 'w300'),
            runtime: ep.runtime || null,
            vote: ep.vote_average || null,
          });
        }
      }
      if (!inWindowCount) { fail('no-episodes', `seasons checked: ${seasons.map((s) => s.season_number).join(',')}`); return; }
      // daily strips (game shows, daytime soaps) would flood the calendar, but a
      // full-season binge drop is legit — compare distinct days inside the window,
      // not raw episode count (past retained episodes must not inflate the count).
      const occupiedDays = new Set(episodes.filter((e) => inWindow(e.air_date)).map((e) => e.air_date)).size;
      if (occupiedDays > STRIP_MAX_DAYS) { fail('strip-days', `${occupiedDays} distinct days`); return; }

      const show = {
        id: detail.id,
        name: detail.name,
        original_name: detail.original_name,
        overview: detail.overview || overviewFallback || '',
        poster: img(detail.poster_path, 'w342'),
        backdrop: img(detail.backdrop_path, 'w780'),
        first_air_date: detail.first_air_date || '',
        status: detail.status || '',
        vote: detail.vote_average || null,
        popularity: detail.popularity || c.popularity,
        imdb_id: imdb || '',
        original_language: detail.original_language || '',
        companies: (detail.production_companies || []).map((p) => p.name).filter(Boolean),
        genres: (detail.genres || []).map((g) => g.name),
        networks: (detail.networks || []).map((n) => ({ id: n.id, name: n.name })),
        homepage: detail.homepage || '',
        seasons: detail.number_of_seasons || 0,
        episodes,
      };
      if (imdb && imdbIndex.has(imdb)) {
        const rec = imdbIndex.get(imdb);
        rec.stage = 'kept';
        rec.show = show;
      }
      shows.push(show);
    } catch (e) {
      drop('error', c.id, c.name || String(c.id), e.message);
    } finally {
      // finally, not after the try: early `return`s (dropped shows) must count too
      done++;
      if (done % 20 === 0) log(`shows ${done}/${candidates.length} → kept ${shows.length}`);
    }
  }

  async function worker() {
    while (cursor < candidates.length) {
      const c = candidates[cursor++];
      await handle(c);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length || 1) }, worker));
  // parallel workers finish out of order; keep raw.json byte-stable between runs
  shows.sort((a, b) => a.id - b.id);
  return shows;
}

/* ------------------------------------------------------------------ */
/* TVMaze supplement                                                    */
/* ------------------------------------------------------------------ */

// One /schedule request per window day returns the full US linear-TV lineup for
// that date across ALL networks — the same coverage the per-network discover loop
// tries to approximate with a hand-maintained id list. Aggregated per TVMaze show.
async function tvmazeScheduleGroups() {
  const groups = new Map(); // tvmaze show id → aggregated schedule evidence
  let events = 0;
  let failedDays = 0;
  for (let d = Q_START; d <= Q_END; d = addDays(d, 1)) {
    let list;
    try { list = await tvmazeApi('/schedule', { date: d, country: 'US' }); }
    catch (e) { failedDays++; log(`tvmaze schedule ${d} failed: ${e.message}`); continue; }
    for (const ev of list || []) {
      const show = ev.show || {};
      if (!show.id || ev.season === 0 || ev.number == null) continue; // specials & unnumbered TBA slots are not calendar material
      events++;
      let g = groups.get(show.id);
      if (!g) {
        groups.set(show.id, g = {
          tvmazeId: show.id,
          name: show.name || '',
          status: show.status || '',
          imdb: (show.externals && show.externals.imdb) || '',
          network: show.network?.name || show.webChannel?.name || '',
          events: new Map(),
        });
      }
      const key = `${ev.season}x${ev.number}`;
      if (!g.events.has(key)) {
        g.events.set(key, {
          season: ev.season,
          episode: ev.number,
          name: ev.name && !/^tba$/i.test(ev.name.trim()) ? ev.name : '',
          air_date: ev.airdate,
          runtime: ev.runtime || null,
          airtime: ev.airtime || null,
          // full UTC instant with offset, e.g. "2026-12-16T21:00:00-05:00"
          airstamp: ev.airstamp || null,
        });
      }
    }
  }
  if (failedDays) log(`tvmaze: ${failedDays}/${Math.ceil((Date.parse(Q_END) - Date.parse(Q_START)) / 86400000) + 1} schedule days failed`);
  log(`tvmaze: ${events} schedule events across ${groups.size} shows`);
  return groups;
}

/**
 * Reconcile TVMaze schedule evidence with the shows that already passed the TMDB
 * pipeline. Dedup is structural: a TVMaze group only touches a show when the TVMaze
 * imdb id matches the TMDB detail's imdb id, so the same series can never appear
 * twice. TMDB dates stay authoritative — mismatches are recorded, not overwritten.
 */
function reconcileTvmaze(shows, groups, imdbIndex) {
  const rep = { matched: 0, validated: 0, conflicts: [], added: [], respectedDrops: [], unmatched: [], unmatchedNoImdb: 0, stripRolledBack: [] };
  const byImdb = new Map();
  for (const g of groups.values()) {
    if (!g.imdb) { rep.unmatchedNoImdb++; continue; }
    byImdb.set(g.imdb, g);
  }
  for (const [imdb, g] of byImdb) {
    const rec = imdbIndex.get(imdb);
    if (!rec) { rep.unmatched.push({ name: g.name, imdb, network: g.network, status: g.status, events: g.events.size }); continue; }
    if (rec.stage !== 'kept') {
      // genre/language/country/strip drops stand even with schedule evidence —
      // TVMaze must not resurrect what the TMDB pipeline rejected by policy
      rep.respectedDrops.push({ name: g.name, imdb, stage: rec.stage });
      continue;
    }
    rep.matched++;
    for (const ev of g.events.values()) {
      // schedule entries should stay inside the window; ignore TBA / out-of-window slots
      if (!inWindow(ev.air_date)) continue;
      // match by (season, episode) first; TVMaze and TMDB sometimes use different
      // numbering schemes (e.g. year-based seasons for strips) — a same-date episode
      // in TMDB is the same airing, never a second one
      const existing = rec.show.episodes.find((e) => e.season === ev.season && e.episode === ev.episode)
        || rec.show.episodes.find((e) => e.air_date === ev.air_date);
      if (existing) {
        // schedule date equals canonical airdate → cross-validated; differs → rerun
        // or a source disagreement; TMDB wins either way
        if (existing.air_date === ev.air_date) {
          rep.validated++;
          // Keep both forms: airstamp is the exact UTC instant, airtime is the
          // US local wall-clock time ("21:00"). The site shows original US time,
          // so airtime is what drives the displayed HH:mm.
          if (ev.airstamp && !existing.air_at) existing.air_at = ev.airstamp;
          if (ev.airtime && !existing.air_local_time) existing.air_local_time = ev.airtime;
        } else rep.conflicts.push({ name: rec.show.name, imdb, season: ev.season, episode: ev.episode, tmdb: existing.air_date, tvmaze: ev.air_date });
      } else {
        // nothing aired on that date per TMDB — TMDB hasn't caught up; adopt
        // TVMaze's episode. TMDB dates for kept shows remain untouched.
        rec.show.episodes.push({
          season: ev.season,
          episode: ev.episode,
          name: ev.name,
          air_date: ev.air_date,
          air_at: ev.airstamp || null,
          air_local_time: ev.airtime || null,
          premiere: ev.episode === 1,
          finale: false,
          runtime: ev.runtime || null,
          overview: '', still: '', vote: null, source: 'tvmaze',
        });
        rep.added.push({ name: rec.show.name, season: ev.season, episode: ev.episode, date: ev.air_date });
      }
    }
    rec.show.episodes.sort((a, b) => (a.air_date || '').localeCompare(b.air_date || '') || a.season - b.season || a.episode - b.episode);
    // TVMaze may know about a later episode in the same season than TMDB does —
    // a finale flag contradicted by a higher episode number is not a finale
    const maxBySeason = new Map();
    for (const ep of rec.show.episodes) {
      if (ep.season > 0) maxBySeason.set(ep.season, Math.max(maxBySeason.get(ep.season) || 0, ep.episode || 0));
    }
    for (const ep of rec.show.episodes) {
      if (ep.finale && ep.season > 0 && ep.episode < (maxBySeason.get(ep.season) || 0)) ep.finale = false;
    }
    // strip guard: TVMaze merge happens after the pipeline's strip-days filter, so a
    // daily show whose TMDB data held only a few dated episodes can flood the calendar
    // here. Roll back the TVMaze additions when the merged set looks like a strip.
    const occupiedDays = new Set(rec.show.episodes.map((e) => e.air_date)).size;
    if (occupiedDays > STRIP_MAX_DAYS) {
      rec.show.episodes = rec.show.episodes.filter((e) => e.source !== 'tvmaze');
      rep.stripRolledBack.push({ name: rec.show.name, imdb, occupiedDays });
    }
  }
  return rep;
}

/**
 * TVMaze groups that matched no TMDB candidate (idle on TMDB: candidate cap, stale
 * pointers, or plain popularity misses). Resolve them to a TMDB id via the shared
 * imdb id and let them run through the SAME pipeline — genre/country/language and
 * strip filters still apply. Reruns self-destruct here: TMDB season data holds
 * canonical (first-run) air dates, so a rerun-only show finds no in-window episode
 * and drops out as no-episodes.
 */
async function tvmazeNewCandidates(groups, imdbIndex, existingIds = new Set()) {
  const out = [];
  const seenTmdb = new Set();
  const diag = { lookup: 0, found: 0, notFoundCount: 0, notFound: [], errors: 0, resolved: [] };
  for (const g of groups.values()) {
    if (!g.imdb) continue;
    if (imdbIndex.has(g.imdb)) continue; // already known to the pipeline
    diag.lookup++;
    let tmdb;
    try {
      tmdb = await api('/find/' + g.imdb, { external_source: 'imdb_id' });
    } catch (e) { diag.errors++; log(`tvmaze /find ${g.imdb} failed: ${e.message}`); continue; }
    const hit = (tmdb.tv_results || [])[0];
    if (!hit) {
      diag.notFoundCount++;
      if (diag.notFound.length < 25) diag.notFound.push({ name: g.name, imdb: g.imdb, network: g.network, status: g.status });
      continue;
    }
    diag.found++;
    if (seenTmdb.has(hit.id) || existingIds.has(hit.id) || imdbIndex.get(g.imdb)?.tmdbId === hit.id) continue;
    seenTmdb.add(hit.id);
    out.push({ id: hit.id, popularity: hit.popularity || 0, name: hit.name || g.name, windowHit: true, srcs: ['tvmaze:schedule'] });
    if (diag.resolved.length < 25) diag.resolved.push({ name: hit.name || g.name, imdb: g.imdb, tmdbId: hit.id });
  }
  log(`tvmaze /find: ${diag.lookup} lookups → ${diag.found} found, ${diag.notFoundCount} not on TMDB, ${diag.errors} errors`);
  return { out, diag };
}

/* ------------------------------------------------------------------ */
/* Movies                                                              */
/* ------------------------------------------------------------------ */
async function collectMovies() {
  const seen = new Map();
  const add = (list = []) => {
    for (const m of list) {
      if (!m || !m.id || m.adult) continue;
      if (inWindow(m.release_date) && !seen.has(m.id)) seen.set(m.id, m);
    }
  };

  for (let page = 1; page <= 8; page++) {
    try {
      const r = await api('/discover/movie', {
        region: 'US',
        with_release_type: '2|3',
        'release_date.gte': Q_START,
        'release_date.lte': Q_END,
        sort_by: 'popularity.desc',
        page,
        'vote_count.gte': 0,
      });
      add(r.results);
      if (page >= (r.total_pages || 1)) break;
    } catch (e) { log('discover/movie p' + page, e.message); }
  }
  for (const list of ['/movie/now_playing', '/movie/upcoming']) {
    for (let page = 1; page <= 2; page++) {
      try { add((await api(list, { region: 'US', page })).results); }
      catch (e) { log(list, e.message); }
    }
  }

  const picked = [...seen.values()]
    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
    .slice(0, 120);

  // discover results don't carry imdb id / production companies / language;
  // fetch those per picked movie with the same concurrency budget as TV.
  const MC = Math.max(1, Number(process.env.FETCH_CONCURRENCY || 4));
  const details = new Map();
  let mi = 0;
  async function mworker() {
    while (mi < picked.length) {
      const m = picked[mi++];
      try {
        const d = await api(`/movie/${m.id}`, { append_to_response: 'external_ids' });
        details.set(m.id, d);
      } catch (e) { /* optional enrichment; fall back to discover fields */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(MC, picked.length) }, mworker));

  return picked.map((m) => {
    const d = details.get(m.id) || {};
    return {
      id: m.id,
      title: m.title,
      original_title: m.original_title,
      overview: m.overview || d.overview || '',
      poster: img(m.poster_path, 'w342'),
      backdrop: img(m.backdrop_path, 'w780'),
      release_date: m.release_date,
      vote: m.vote_average || null,
      popularity: m.popularity || 0,
      imdb_id: d.external_ids?.imdb_id || '',
      original_language: d.original_language || m.original_language || '',
      companies: (d.production_companies || []).map((p) => p.name).filter(Boolean),
      genre_ids: m.genre_ids || [],
      adult: !!m.adult,
    };
  });
}

/* ------------------------------------------------------------------ */
/* demo data                                                           */
/* ------------------------------------------------------------------ */
function demoRaw() {
  const day = (n) => addDays(TODAY, n);
  const mk = (id, name, net, episodes, extra = {}) => ({
    id, name, original_name: name, overview: extra.overview || '演示数据条目，用于检查页面布局，不代表真实播出安排。',
    poster: '', backdrop: '', first_air_date: '2023-01-01', status: 'Returning Series',
    vote: extra.vote ?? 7.6, popularity: extra.popularity ?? 100,
    imdb_id: extra.imdb_id || '', original_language: extra.language || 'en',
    companies: extra.companies || [],
    genres: extra.genres || ['剧情'], networks: net ? [{ id: 1, name: net }] : [],
    homepage: '', seasons: 3,
    // air_at is a real UTC instant and the only thing the site trusts:
    // 14:00Z on day d = 22:00 北京时间 on day d = 09:00 US Eastern the same day.
    // air_local_time is kept for diagnostics only; display always converts air_at.
    episodes: episodes.map(([s, e, d, n, flag]) => ({
      season: s, episode: e, name: n, air_date: d,
      air_at: `${d}T14:00:00Z`,
      air_local_time: '09:00',
      premiere: e === 1,
      finale: flag === 'finale',
      overview: '', still: '', runtime: 45, vote: null,
    })),
  });
  const shows = [
    mk(1001, 'The Night Shift', 'NBC', [[8, 4, day(-6), 'Old Timer'], [9, 8, day(-1), 'Signal Lost'], [9, 9, day(2), 'Cold Open'], [9, 10, day(9), 'Blue Hour', 'finale']], { genres: ['剧情', '悬疑'], imdb_id: 'tt0000001', companies: ['Demo Studios'], language: 'en' }),
    mk(1002, 'Harbor Lights', 'HBO', [[2, 1, day(0), 'Pilot'], [2, 2, day(7), 'The Ferry']], { genres: ['剧情'] }),
    mk(1003, 'Kitchen Wars', 'Fox', [[5, 12, day(1), 'Finale Night', 'finale'], [5, 13, day(8), 'Reunion']], { genres: ['真人秀'] }),
    mk(1004, 'Neon Precinct', 'CBS', [[1, 3, day(3), 'Third Rail'], [1, 4, day(10), 'Underpass']], { genres: ['犯罪'] }),
    mk(1005, 'Deep Field', 'Netflix', [[3, 1, day(5), 'Launch Window']], { genres: ['科幻'] }),
    mk(1006, 'The Long Table', 'Hulu', [[4, 6, day(6), 'Harvest']], { genres: ['剧情'] }),
    mk(1007, 'Static', 'AMC', [[2, 4, day(11), 'White Noise']], { genres: ['惊悚'] }),
    mk(1008, 'After School', 'Disney+', [[1, 8, day(12), 'Last Bell']], { genres: ['家庭'] }),
  ];
  const movies = [
    { id: 2001, title: 'Silent Harbor', original_title: 'Silent Harbor', overview: '演示数据，用于检查长简介的展开收起效果。'.repeat(12), poster: '', backdrop: '', release_date: day(0), vote: 7.2, popularity: 500, imdb_id: 'tt0000002', original_language: 'en', companies: ['Demo Pictures'], genre_ids: [18] },
    { id: 2002, title: 'Orbit 9', original_title: 'Orbit 9', overview: '演示数据。', poster: '', backdrop: '', release_date: day(4), vote: 6.8, popularity: 420, genre_ids: [878] },
    { id: 2003, title: 'Paper Tigers', original_title: 'Paper Tigers', overview: '演示数据。', poster: '', backdrop: '', release_date: day(6), vote: 7.9, popularity: 380, genre_ids: [35] },
    { id: 2004, title: 'The Quiet Year', original_title: 'The Quiet Year', overview: '演示数据。', poster: '', backdrop: '', release_date: day(13), vote: 8.1, popularity: 300, genre_ids: [18] },
  ];
  return {
    generated_at: new Date().toISOString(),
    demo: true,
    window: { start: START, end: END, today: TODAY },
    shows, movies,
    genres: { tv: {}, movie: {} },
  };
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */
async function main() {
  log(`window ${START} .. ${END} (today ${TODAY})${DEMO ? ' [DEMO]' : ''}`);

  let raw;
  let candidates = []; // kept at function scope for the dropped.json diagnostics write
  let tvmazeRep = null; // ditto — TVMaze report goes into dropped.json from outside this block
  if (DEMO) {
    raw = demoRaw();
  } else {
    // genre lists are metadata only — degrade gracefully instead of killing the run
    // when TMDB throttles these first requests
    const safe = async (endpoint, params = {}, label) => {
      try { return await api(endpoint, params); }
      catch (e) { log(`genre fetch failed (${label}), continuing without it:`, e.message); return { genres: [] }; }
    };
    const genreTV = await safe('/genre/tv/list', {}, 'tv zh');
    const genreTVen = await safe('/genre/tv/list', { language: 'en-US' }, 'tv en');
    // TMDB genre ids are stable; fall back to them if the English list request failed
    const GENRE_IDS_BY_NAME = { talk: 10767, news: 10763, soap: 10766 };
    GENRE_BLOCK_IDS = new Set(
      (genreTVen.genres || []).length
        ? (genreTVen.genres || []).filter((g) => GENRE_BLOCK.has(g.name.toLowerCase())).map((g) => g.id)
        : [...GENRE_BLOCK].map((g) => GENRE_IDS_BY_NAME[g]).filter(Boolean)
    );
    log('genre block ids: ' + [...GENRE_BLOCK_IDS].join(','));
    const genreMovie = await safe('/genre/movie/list', {}, 'movie zh');
    const genres = {
      tv: Object.fromEntries((genreTV.genres || []).map((g) => [g.id, g.name])),
      movie: Object.fromEntries((genreMovie.genres || []).map((g) => [g.id, g.name])),
    };
    candidates = await tvCandidates();
    log(`tv candidates: ${candidates.length}`);
    const imdbIndex = new Map(); // imdb id → { tmdbId, name, stage, show } — TVMaze dedup bridge
    const shows = await collectShows(candidates, imdbIndex);
    log(`shows kept: ${shows.length}`);

    // TVMaze supplement: linear-TV schedule evidence → merge into kept shows and
    // discover shows the TMDB candidate sources missed. Never creates its own
    // entries — everything resolves back to a TMDB id via imdb, so no duplicates.
    tvmazeRep = null;
    if (TVMAZE_ENABLED) {
      const groups = await tvmazeScheduleGroups();
      // Resolve + collect TVMaze-only shows FIRST, then reconcile once so every
      // kept show (including the newly discovered ones) gets airtime / air_at /
      // TVMaze-only episodes merged from the same schedule evidence.
      const existingIds = new Set(shows.map((s) => s.id));
      const { out: newCands, diag: findDiag } = await tvmazeNewCandidates(groups, imdbIndex, existingIds);
      log(`tvmaze: ${newCands.length} new candidates resolved via imdb`);
      if (newCands.length) {
        const extra = await collectShows(newCands, imdbIndex);
        log(`tvmaze: ${extra.length}/${newCands.length} new shows passed the pipeline`);
        shows.push(...extra);
      }
      tvmazeRep = reconcileTvmaze(shows, groups, imdbIndex);
      log(`tvmaze: matched=${tvmazeRep.matched} validated=${tvmazeRep.validated} added=${tvmazeRep.added.length} conflicts=${tvmazeRep.conflicts.length} respectedDrops=${tvmazeRep.respectedDrops.length} stripRolledBack=${tvmazeRep.stripRolledBack.length} unmatched=${tvmazeRep.unmatched.length}`);
      tvmazeRep.find = findDiag;
      tvmazeRep.requests = tvmazeStats.requests;
      tvmazeRep.failures = tvmazeStats.failures;
    }

    const movies = await collectMovies();
    log(`movies kept: ${movies.length}`);
    raw = {
      generated_at: new Date().toISOString(),
      demo: false,
      window: { start: START, end: END, today: TODAY },
      genres,
      shows,
      movies,
    };
  }

  fs.mkdirSync('data', { recursive: true });
  fs.writeFileSync('data/raw.json', JSON.stringify(raw));
  if (!DEMO) {
    fs.writeFileSync('data/dropped.json', JSON.stringify({
      generated_at: raw.generated_at,
      window: raw.window,
      dropped_count: dropped.length,
      dropped,
      candidates_count: candidates.length,
      candidates: candidates.map((c) => ({ id: c.id, name: c.name, pop: Math.round(c.popularity), wh: c.windowHit, src: c.srcs })),
      tvmaze: tvmazeRep,
    }, null, 2));
    log(`dropped: ${dropped.length} candidates rejected (data/dropped.json)`);
  }

  const epCount = raw.shows.reduce((n, s) => n + s.episodes.length, 0);
  log(`done → data/raw.json  shows=${raw.shows.length} episodes=${epCount} movies=${raw.movies.length}`);
  if (!DEMO) log(`api requests=${stats.requests} cache=${stats.cacheHits} retries=${stats.retries} failures=${stats.failures}`);

  // machine-readable status for local diagnostics
  fs.writeFileSync('data/status.json', JSON.stringify({
    generated_at: raw.generated_at,
    demo: raw.demo,
    window: raw.window,
    shows: raw.shows.length,
    episodes: epCount,
    movies: raw.movies.length,
    api: DEMO ? null : { requests: stats.requests, cacheHits: stats.cacheHits, failures: stats.failures },
  }, null, 2));
}

main().catch((err) => {
  console.error('FATAL', err);
  // surface the reason as a workflow annotation — readable via the public checks API
  // without admin log access
  const msg = String((err && err.stack) || err).slice(0, 3500);
  console.log(`::error title=fetch-fatal::${msg.replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A')}`);
  process.exit(1);
});
