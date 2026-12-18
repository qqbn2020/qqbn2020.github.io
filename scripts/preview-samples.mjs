/**
 * preview-samples.mjs — 一次性设计样张生成器（不参与站点构建）
 *
 *   node scripts/preview-samples.mjs
 *
 * 从 dist/day/* 归档页里抽出真实播出条目（标题/海报/日期/时间/平台/评分），
 * 生成三套「平台卡片流」首页骨架样张到 preview/：
 *   v1-cinema.html   深色影院式：Hero 主推 + 每日横向轨
 *   v2-grid.html     浅色信息流：非对称今日区 + 响应式密度网格
 *   v3-channels.html 浅色栏目流：按平台分栏 + 黄金档时间轴
 * 以及 mobile.html（三版 390×844 并排，用来看移动端断点）。
 *
 * 样张只是视觉稿：链接指向 dist 里的真实详情页，样式全部内联，不引用站点 CSS。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'preview');
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/* ---------------- 1. 从归档日页抽真实条目 ---------------- */

function decode(s) {
  return s
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
const strip = (s) => decode(String(s || '').replace(/<[^>]*>/g, '')).trim();

function parseDay(date, file) {
  const html = fs.readFileSync(file, 'utf8');
  const blocks = html.split('<article class="card"').slice(1);
  return blocks.map((b) => {
    const type = (b.match(/data-type="([^"]+)"/) || [])[1] || 'tv';
    const key = (b.match(/data-key="([^"]+)"/) || [])[1] || '';
    const vote = Number((b.match(/data-vote="([^"]*)"/) || [])[1] || 0);
    const href = (b.match(/class="poster[^"]*"\s+href="\.\.\/\.\.\/([^"]+)"/) || [])[1] || '';
    const img = (b.match(/src="\.\.\/\.\.\/(img\/[^"]+)"/) || [])[1] || '';
    const badge = strip((b.match(/<span class="badge">([^<]*)<\/span>/) || [])[1] || '');
    const title = strip((b.match(/<h3><a[^>]*>([\s\S]*?)<\/a><\/h3>/) || [])[1] || '');
    const epRaw = (b.match(/<p class="ep-title"[^>]*>([\s\S]*?)<\/p>/) || [])[1] || '';
    const time = (epRaw.match(/<span class="time">(\d{2}:\d{2})<\/span>/) || [])[1] || '';
    const epText = strip(epRaw.replace(/<span class="time">[\s\S]*?<\/span>/, '').replace(/^[\s·]+/, ''));
    const plat = strip((b.match(/<span class="meta-plat">([\s\S]*?)<\/span>/) || [])[1] || '');
    const genres = decode((b.match(/data-genres="([^"]*)"/) || [])[1] || '');
    const premiere = /class="tag pre"/.test(b);
    const finale = /class="tag fin"/.test(b);
    return { date, type, key, title, url: href, poster: img, badge, time, epText, platform: plat, vote, genres, premiere, finale };
  }).filter((e) => e.title && e.url);
}

const dayDirs = fs.existsSync(path.join(DIST, 'day'))
  ? fs.readdirSync(path.join(DIST, 'day')).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()
  : [];

// 选一个"样张今天"：条目够满、且离真实今天最近的一天，样张看起来才自然
const realToday = new Date().toISOString().slice(0, 10);
const counts = dayDirs.map((d) => ({ d, n: parseDay(d, path.join(DIST, 'day', d, 'index.html')).length }));
const rich = counts.filter((x) => x.n >= 15);
const pool = rich.length ? rich : counts;
pool.sort((a, b) => Math.abs(Date.parse(a.d) - Date.parse(realToday)) - Math.abs(Date.parse(b.d) - Date.parse(realToday)) || b.n - a.n);
const TODAY = pool.length ? pool[0].d : '2026-12-17';

const WINDOW = dayDirs.filter((d) => d >= TODAY && d <= addDays(TODAY, 9));
const items = WINDOW.flatMap((d) => parseDay(d, path.join(DIST, 'day', d, 'index.html')));
const dates = [...new Set(items.map((e) => e.date))].sort();

function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekdayOf = (iso) => WEEK[new Date(iso + 'T00:00:00Z').getUTCDay()];
const shortDate = (iso) => `${Number(iso.slice(5, 7))}月${Number(iso.slice(8, 10))}日`;
const byDate = new Map(dates.map((d) => [d, items.filter((e) => e.date === d)]));

// 样张里的图片/链接指回归档，保证能点开真页面
const asset = (p) => (p ? `../dist/${p}` : '');
const link = (u) => (u ? `../dist/${u}` : '#');

console.log(`sample data: ${items.length} entries / ${dates.length} days / today=${TODAY}`);

/* ---------------- 2. 共用片段 ---------------- */

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function badgeHtml(e) {
  const out = [];
  if (e.type === 'movie') out.push('<span class="p p-mv">电影</span>');
  if (e.premiere) out.push('<span class="p p-pre">首播</span>');
  if (e.finale) out.push('<span class="p p-fin">季终</span>');
  return out.join('');
}

const SAMPLE_BAR = `<div class="sample-bar">设计样张 · 数据取自站内归档 · 仅用于视觉对比</div>`;

/* ---------------- 3. V1 深色影院式 ---------------- */

function v1() {
  const hero = items.find((e) => e.date === TODAY && e.poster) || items[0];
  const days = dates.slice(0, 8);
  const rail = (d) => `
    <section class="rail-sec">
      <div class="rail-head">
        <h2>${d === TODAY ? '今天' : shortDate(d)}<em>${weekdayOf(d)}${d === TODAY ? ' · 北京时间' : ''}</em></h2>
        <a class="more" href="#">全部 ${byDate.get(d).length} 条 →</a>
      </div>
      <div class="rail">${byDate.get(d).map((e) => `
        <a class="rc" href="${link(e.url)}">
          <div class="rc-poster">
            ${e.poster ? `<img src="${asset(e.poster)}" alt="${esc(e.title)}" loading="lazy">` : '<div class="ph"></div>'}
            ${e.time ? `<span class="rc-time">${e.time}</span>` : ''}
            ${badgeHtml(e)}
          </div>
          <h3>${esc(e.title)}</h3>
          <p>${esc(e.platform)}${e.badge ? ' · ' + esc(e.badge) : ''}</p>
        </a>`).join('')}
      </div>
    </section>`;

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>样张 V1 · 影院式 · 追剧日历</title>
<style>
:root{--bg:#0c0f14;--bg2:#12161d;--panel:#171c25;--line:#232a36;--tx:#eef2f8;--tx2:#b9c3d3;--mu:#8695ab;--ac:#ff7a3d;--ac-d:#ffa06b;--tv:#7aa2ff;--mv:#ff7d6b;--ok:#4ed6a4;--r:14px}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--tx);font:16px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
img{display:block;max-width:100%}
.sample-bar{position:sticky;top:0;z-index:50;background:#3a2a12;color:#ffcf99;font-size:12px;letter-spacing:.04em;text-align:center;padding:6px 10px;border-bottom:1px solid #5a4020}
.wrap{max-width:82rem;margin:0 auto;padding:0 1.5rem}
header.top{position:sticky;top:29px;z-index:40;background:linear-gradient(180deg,rgba(12,15,20,.96),rgba(12,15,20,.72) 70%,transparent);backdrop-filter:blur(10px)}
.top-in{display:flex;align-items:center;gap:1.6rem;height:3.9rem}
.logo{display:flex;align-items:center;gap:.5rem;font-weight:700;letter-spacing:.04em}
.logo i{width:.85rem;height:.85rem;border-radius:3px;background:linear-gradient(135deg,var(--ac),#ffb058);box-shadow:0 0 14px rgba(255,122,61,.55)}
nav{display:flex;gap:.2rem;font-size:.85rem;color:var(--tx2);flex:1 1 auto;min-width:0;overflow:auto;scrollbar-width:none;margin-left:1.1rem}
nav a{padding:.4rem .75rem;border-radius:99rem;white-space:nowrap}
nav a.on{background:rgba(255,122,61,.14);color:var(--ac-d);box-shadow:inset 0 0 0 1px rgba(255,122,61,.35);font-weight:600}
nav a:hover{color:var(--tx);background:rgba(255,255,255,.06)}
.searchbox{margin-left:auto;display:flex;align-items:center;gap:.5rem;background:rgba(255,255,255,.06);border:1px solid var(--line);border-radius:99rem;padding:.42rem .9rem;font-size:.82rem;color:var(--mu);min-width:11rem;flex:0 0 auto}
.searchbox:hover{border-color:#3a4455}
.hero{position:relative;min-height:27rem;display:flex;align-items:flex-end;overflow:hidden}
.hero-bg{position:absolute;inset:0}
.hero-bg img{width:100%;height:100%;object-fit:cover;object-position:center 28%;filter:saturate(1.08) brightness(.92)}
.hero-bg::after{content:"";position:absolute;inset:0;background:
  linear-gradient(90deg,rgba(12,15,20,.97) 6%,rgba(12,15,20,.78) 42%,rgba(12,15,20,.35) 72%,rgba(12,15,20,.9)),
  linear-gradient(0deg,var(--bg) 2%,transparent 46%)}
.hero-in{position:relative;padding:3.2rem 0 2.4rem;max-width:34rem}
.tz{display:inline-flex;align-items:center;gap:.4rem;font-size:.72rem;letter-spacing:.06em;color:var(--ac-d);background:rgba(255,122,61,.12);border:1px solid rgba(255,122,61,.3);border-radius:99rem;padding:.12rem .6rem}
.hero h1{font-size:clamp(2rem,4vw,3.05rem);line-height:1.1;margin:.7rem 0 .5rem;letter-spacing:-.02em}
.meta-row{display:flex;align-items:center;gap:.6rem;flex-wrap:wrap;color:var(--tx2);font-size:.86rem}
.p{font-size:.7rem;line-height:1.7;padding:0 .45rem;border-radius:5px;border:1px solid currentColor;background:rgba(255,255,255,.04)}
.p-mv{color:var(--mv)}.p-pre{color:var(--ok)}.p-fin{color:#ff9d8c}
.when{font-variant-numeric:tabular-nums;color:var(--ac-d);font-weight:600}
.hero p.ov{color:var(--tx2);font-size:.9rem;margin:.8rem 0 1.1rem;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cta{display:flex;gap:.6rem;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;gap:.45rem;padding:.6rem 1.2rem;border-radius:99rem;font-size:.86rem;font-weight:600;background:var(--ac);color:#1a0d05;border:1px solid transparent;transition:.18s}
.btn:hover{filter:brightness(1.08);transform:translateY(-1px)}
.btn.ghost{background:rgba(255,255,255,.08);color:var(--tx);border-color:rgba(255,255,255,.16)}
.btn.ghost:hover{background:rgba(255,255,255,.14)}
.daystrip{display:flex;gap:.45rem;overflow:auto;padding:.9rem 0 1.4rem;scrollbar-width:none}
.daystrip::-webkit-scrollbar{display:none}
.dchip{flex:none;display:flex;flex-direction:column;align-items:center;gap:.1rem;min-width:4.4rem;padding:.45rem .5rem;border-radius:10px;border:1px solid var(--line);background:rgba(255,255,255,.03);line-height:1.25;transition:.18s}
.dchip:hover{border-color:#3a4455;transform:translateY(-1px)}
.dchip b{font-size:.82rem;font-variant-numeric:tabular-nums}
.dchip span{font-size:.66rem;color:var(--mu)}
.dchip.on{border-color:var(--ac);background:rgba(255,122,61,.14)}
.dchip.on b{color:var(--ac-d)}
.rail-sec{margin:1.6rem 0 2.2rem}
.rail-head{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;margin-bottom:.85rem}
.rail-head h2{font-size:1.06rem;margin:0;letter-spacing:-.01em}
.rail-head em{font-style:normal;font-weight:400;font-size:.78rem;color:var(--mu);margin-left:.5rem}
.more{font-size:.78rem;color:var(--mu)}
.more:hover{color:var(--ac-d)}
.rail{display:grid;grid-auto-flow:column;grid-auto-columns:8.6rem;gap:.85rem;overflow-x:auto;padding:.2rem .2rem 1rem;margin:0 -.2rem;scroll-snap-type:x proximity;scrollbar-width:none}
.rail::-webkit-scrollbar{display:none}
.rc{scroll-snap-align:start;transition:transform .2s}
.rc:hover{transform:translateY(-4px)}
.rc-poster{position:relative;aspect-ratio:2/3;border-radius:10px;overflow:hidden;background:var(--panel);box-shadow:0 6px 18px rgba(0,0,0,.45)}
.rc-poster img{width:100%;height:100%;object-fit:cover;transition:transform .35s}
.rc:hover .rc-poster img{transform:scale(1.05)}
.rc-poster .ph{width:100%;height:100%;background:linear-gradient(150deg,#1c2431,#131922)}
.rc-time{position:absolute;left:.4rem;top:.4rem;font-size:.68rem;font-weight:600;font-variant-numeric:tabular-nums;padding:.05rem .4rem;border-radius:5px;background:rgba(8,10,14,.78);color:#fff;backdrop-filter:blur(3px)}
.rc-poster .p{position:absolute;right:.35rem;bottom:.35rem;background:rgba(8,10,14,.8);border-color:transparent}
.rc h3{font-size:.82rem;line-height:1.35;margin:.5rem 0 .1rem;font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rc p{font-size:.7rem;color:var(--mu);margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
footer{border-top:1px solid var(--line);margin-top:2rem;padding:2rem 0 2.6rem;color:var(--mu);font-size:.78rem;background:linear-gradient(180deg,transparent,var(--bg2))}
footer .cols{display:grid;grid-template-columns:1.4fr 1fr;gap:2rem}
footer a:hover{color:var(--ac-d)}
@media (max-width:56rem){
  nav{font-size:.78rem;max-width:26rem}
  .searchbox{min-width:0}
  .hero{min-height:24rem}
  .hero-in{padding:2.4rem 0 1.6rem}
  .rail{grid-auto-columns:7.4rem;gap:.6rem}
  footer .cols{grid-template-columns:1fr}
}
@media (max-width:34rem){
  nav{display:none}
  .wrap{padding:0 1rem}
  .rail{grid-auto-columns:6.4rem}
  .hero h1{font-size:1.7rem}
  .dchip{min-width:3.7rem}
}
</style></head><body>
${SAMPLE_BAR}
<header class="top"><div class="wrap top-in">
  <a class="logo" href="#"><i></i>追剧日历</a>
  <nav><a class="on" href="#">首页</a><a href="#">月历</a><a href="#">剧集</a><a href="#">电影</a><a href="#">我的追剧</a><a href="#">订阅</a></nav>
  <div class="searchbox">⌕ 搜索剧集 / 电影</div>
</div></header>

<section class="hero">
  <div class="hero-bg">${hero.poster ? `<img src="${asset(hero.poster)}" alt="">` : ''}</div>
  <div class="wrap hero-in">
    <span class="tz">北京时间 · ${shortDate(hero.date)} ${weekdayOf(hero.date)}</span>
    <h1>${esc(hero.title)}</h1>
    <div class="meta-row">
      ${hero.badge ? `<span class="when">${esc(hero.badge)}</span>` : ''}
      ${hero.time ? `<span class="when">${hero.time}</span>` : ''}
      <span>${esc(hero.platform)}</span>
      ${hero.vote ? `<span>★ ${hero.vote.toFixed(1)}</span>` : ''}
      ${badgeHtml(hero)}
    </div>
    <p class="ov">${esc(hero.epText || '今日播出。')}全部时间均已换算为北京时间，海外剧集的首播时间按原始时区折算。</p>
    <div class="cta"><a class="btn" href="${link(hero.url)}">查看详情</a><a class="btn ghost" href="#">加入我的日历</a></div>
  </div>
</section>

<div class="wrap">
  <div class="daystrip">${dates.slice(0, 9).map((d) => `
    <a class="dchip${d === TODAY ? ' on' : ''}" href="#"><b>${shortDate(d)}</b><span>${weekdayOf(d)} · ${byDate.get(d).length}</span></a>`).join('')}
  </div>
  ${days.map((d) => (byDate.get(d)?.length ? rail(d) : '')).join('')}
</div>

<footer><div class="wrap cols">
  <div><strong>追剧日历</strong><p>所有播出日期与时间均为北京时间（UTC+8）。</p></div>
  <div>数据与海报来自 TMDB ／ 本站未获 TMDB 认可。</div>
</div></footer>
</body></html>`;
}

/* ---------------- 4. V2 浅色密度网格 ---------------- */

function v2() {
  const today = byDate.get(TODAY) || [];
  const lead = today.find((e) => e.poster) || items[0];
  const rest = today.filter((e) => e.key !== lead.key);
  const days = dates.filter((d) => d > TODAY).slice(0, 6);

  const card = (e, big) => `
    <a class="c${big ? ' c-big' : ''}" href="${link(e.url)}">
      <div class="c-img">
        ${e.poster ? `<img src="${asset(e.poster)}" alt="${esc(e.title)}" loading="lazy">` : '<div class="ph"></div>'}
        <div class="c-ov"></div>
        ${e.time ? `<span class="c-time">${e.time}</span>` : ''}
        <div class="c-cap">
          <h3>${esc(e.title)}</h3>
          <p>${esc(e.platform)}${e.badge ? ' · ' + esc(e.badge) : ''}${e.vote ? ' · ★' + e.vote.toFixed(1) : ''}</p>
        </div>
        ${badgeHtml(e)}
      </div>
    </a>`;

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>样张 V2 · 密度网格 · 追剧日历</title>
<style>
:root{--bg:#f6f7fa;--panel:#fff;--line:#e4e8f0;--line2:#cfd7e4;--tx:#12161f;--tx2:#3c4757;--mu:#66748a;--ac:#a45300;--ac-soft:rgba(164,83,0,.09);--tv:#2a5fd0;--mv:#bf4030;--ok:#0b7d52;--r:14px}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--tx);font:16px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
img{display:block;max-width:100%}
.sample-bar{position:sticky;top:0;z-index:50;background:#fff4e2;color:#8a4b00;font-size:12px;letter-spacing:.04em;text-align:center;padding:6px 10px;border-bottom:1px solid #f0dcc0}
.wrap{max-width:78rem;margin:0 auto;padding:0 1.35rem}
header.top{position:sticky;top:29px;z-index:40;background:rgba(246,247,250,.9);backdrop-filter:saturate(160%) blur(12px);border-bottom:1px solid var(--line)}
.top-in{display:flex;align-items:center;gap:1.4rem;height:3.8rem}
.logo{display:flex;align-items:center;gap:.5rem;font-weight:700}
.logo i{width:.85rem;height:.85rem;border-radius:3px;background:linear-gradient(135deg,var(--ac),#e2872b)}
nav{display:flex;gap:.1rem;font-size:.84rem;color:var(--tx2);flex:1 1 auto;min-width:0;overflow:auto;scrollbar-width:none;margin-left:1.1rem}
nav::-webkit-scrollbar{display:none}
nav a{padding:.4rem .7rem;border-radius:99rem;white-space:nowrap}
nav a.on{background:var(--ac-soft);color:var(--ac);font-weight:600;box-shadow:inset 0 0 0 1px rgba(164,83,0,.25)}
nav a:hover{background:#eef1f7}
.tools{display:flex;align-items:center;gap:.5rem;flex:0 0 auto}
.pill{border:1px solid var(--line2);background:var(--panel);border-radius:99rem;padding:.42rem .9rem;font-size:.8rem;color:var(--mu)}
.pill:hover{border-color:var(--ac);color:var(--ac)}
h1{font-size:1.55rem;margin:1.6rem 0 .3rem;letter-spacing:-.02em}
.sub{color:var(--mu);font-size:.86rem;margin:0 0 1.1rem}
.sub b{color:var(--tx2)}
.chips{display:flex;gap:.4rem;flex-wrap:wrap;margin:0 0 1.5rem}
.chip{border:1px solid var(--line);background:var(--panel);color:var(--tx2);border-radius:99rem;padding:.34rem .85rem;font-size:.8rem}
.chip.on{background:var(--tx);border-color:var(--tx);color:#fff;font-weight:600}
.chip:hover{border-color:var(--line2)}
.grid-top{display:grid;grid-template-columns:1.75fr 1fr 1fr;gap:.8rem;align-items:end;margin-bottom:1.9rem}
.grid-top .side{display:contents}
.c{display:block;position:relative;border-radius:var(--r);overflow:hidden;background:#dfe4ee;box-shadow:0 2px 10px rgba(19,24,32,.06);transition:transform .2s,box-shadow .2s}
.c:hover{transform:translateY(-3px);box-shadow:0 12px 26px rgba(19,24,32,.14)}
.c-img{position:relative;aspect-ratio:2/3}
.c-big .c-img{aspect-ratio:3/4}
.c-img img{width:100%;height:100%;object-fit:cover;transition:transform .4s}
.c:hover .c-img img{transform:scale(1.03)}
.c-img .ph{width:100%;height:100%;background:linear-gradient(150deg,#e7ebf3,#d9dfea)}
.c-ov{position:absolute;inset:0;background:linear-gradient(0deg,rgba(8,11,16,.9) 4%,rgba(8,11,16,.45) 32%,transparent 62%)}
.c-time{position:absolute;left:.55rem;top:.55rem;font-size:.72rem;font-weight:700;font-variant-numeric:tabular-nums;color:#fff;background:rgba(10,13,18,.7);backdrop-filter:blur(4px);border-radius:6px;padding:.08rem .45rem}
.c-cap{position:absolute;left:0;right:0;bottom:0;padding:.7rem .8rem .75rem;color:#fff}
.c-cap h3{margin:0;font-size:.92rem;line-height:1.35;font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.c-big .c-cap h3{font-size:1.18rem;letter-spacing:-.01em}
.c-cap p{margin:.2rem 0 0;font-size:.73rem;color:rgba(255,255,255,.78);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.p{position:absolute;right:.55rem;top:.55rem;font-size:.68rem;line-height:1.7;padding:0 .4rem;border-radius:5px;background:rgba(255,255,255,.92);color:#1a1f28;font-weight:600}
.p-mv{color:var(--mv)}.p-pre{color:var(--ok)}.p-fin{color:var(--mv)}
.dayhead{display:flex;align-items:baseline;gap:.6rem;margin:1.9rem 0 .85rem;padding-bottom:.5rem;border-bottom:1px solid var(--line)}
.dayhead h2{font-size:1rem;margin:0;letter-spacing:-.01em}
.dayhead em{font-style:normal;font-size:.76rem;color:var(--mu)}
.dayhead .cnt{margin-left:auto;font-size:.76rem;color:var(--mu)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(9.5rem,1fr));gap:.85rem}
.grid .c-img{aspect-ratio:2/3}
.grid .c-cap h3{font-size:.82rem}
footer{border-top:1px solid var(--line);margin-top:2.6rem;padding:2rem 0 2.6rem;color:var(--mu);font-size:.78rem;background:#eef1f6}
@media (max-width:56rem){
  .grid-top{grid-template-columns:1.5fr 1fr 1fr}
  nav{font-size:.78rem}
  .grid{grid-template-columns:repeat(auto-fill,minmax(8.4rem,1fr));gap:.65rem}
}
@media (max-width:34rem){
  nav{display:none}
  .wrap{padding:0 1rem}
  .grid-top{grid-template-columns:1.35fr 1fr;gap:.65rem}
  .side .c:last-child{display:none}
  .grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:.5rem}
  .c-cap{padding:.45rem .5rem}
  .grid .c-cap h3{font-size:.72rem;-webkit-line-clamp:2}
  .grid .c-cap p{display:none}
  .c-big .c-cap h3{font-size:1.1rem}
  h1{font-size:1.3rem}
}
</style></head><body>
${SAMPLE_BAR}
<header class="top"><div class="wrap top-in">
  <a class="logo" href="#"><i></i>追剧日历</a>
  <nav><a class="on" href="#">首页</a><a href="#">月历</a><a href="#">剧集</a><a href="#">电影</a><a href="#">我的追剧</a><a href="#">订阅</a><a href="#">关于</a></nav>
  <div class="tools"><span class="pill">⌕ 搜索</span></div>
</div></header>

<div class="wrap">
  <h1>今天看什么</h1>
  <p class="sub">${shortDate(TODAY)} ${weekdayOf(TODAY)} · 共 <b>${today.length}</b> 条 · 时间均为北京时间</p>
  <div class="chips">
    <a class="chip on" href="#">全部</a><a class="chip" href="#">剧集</a><a class="chip" href="#">电影</a>
    <a class="chip" href="#">首播</a><a class="chip" href="#">季终</a><a class="chip" href="#">只看收藏</a>
  </div>

  <div class="grid-top">
    ${card(lead, true)}
    <div class="side">${rest.slice(0, 2).map((e) => card(e, false)).join('')}</div>
  </div>

  ${days.map((d) => `
  <div class="dayhead"><h2>${shortDate(d)}</h2><em>${weekdayOf(d)}</em><span class="cnt">${byDate.get(d).length} 条</span></div>
  <div class="grid">${byDate.get(d).map((e) => card(e, false)).join('')}</div>`).join('')}
</div>

<footer><div class="wrap">站内所有播出日期与时间均为北京时间（UTC+8）· 数据与海报来自 TMDB</div></footer>
</body></html>`;
}

/* ---------------- 5. V3 平台栏目流 ---------------- */

function v3() {
  const plats = [...items.reduce((m, e) => m.set(e.platform || '其他', [...(m.get(e.platform || '其他') || []), e]), new Map())]
    .sort((a, b) => b[1].length - a[1].length);
  const tonight = (byDate.get(TODAY) || []).filter((e) => e.time).sort((a, b) => a.time.localeCompare(b.time));
  const rows = plats.slice(0, 6);

  const rowLabel = (n) => (n === '院线' ? '院线新片' : n);
  const row = (name, list) => `
  <section class="chan">
    <div class="chan-head"><h2><i></i>${esc(rowLabel(name))}</h2><span class="ct">${list.length} 部在播</span><a class="more" href="#">全部 →</a></div>
    <div class="strip">${list.slice(0, 12).map((e) => `
      <a class="sc" href="${link(e.url)}">
        <div class="sc-img">
          ${e.poster ? `<img src="${asset(e.poster)}" alt="${esc(e.title)}" loading="lazy">` : '<div class="ph"></div>'}
          ${e.time ? `<span class="sc-d">${e.time}</span>` : ''}
          ${badgeHtml(e)}
        </div>
        <h3>${esc(e.title)}</h3>
        <p>${e.time ? `<b>${e.time}</b>` : '上映'}${e.badge ? ' · ' + esc(e.badge) : ''}</p>
      </a>`).join('')}</div>
  </section>`;

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>样张 V3 · 平台栏目流 · 追剧日历</title>
<style>
:root{--bg:#fbfbfd;--panel:#fff;--line:#e8ebf2;--tx:#111621;--tx2:#3b4553;--mu:#697689;--ac:#a45300;--tv:#2a5fd0;--mv:#bf4030;--ok:#0b7d52;--r:12px;--card:8.2rem}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--tx);font:16px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
img{display:block;max-width:100%}
.sample-bar{position:sticky;top:0;z-index:50;background:#eef4ff;color:#274a8a;font-size:12px;text-align:center;padding:6px 10px;border-bottom:1px solid #d8e3f7}
.wrap{max-width:84rem;margin:0 auto;padding:0 1.4rem}
header.top{position:sticky;top:29px;z-index:40;background:rgba(251,251,253,.94);backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
.top-in{display:flex;align-items:center;gap:1.5rem;height:3.7rem}
.logo{display:flex;align-items:center;gap:.5rem;font-weight:700}
.logo i{width:.85rem;height:.85rem;border-radius:3px;background:linear-gradient(135deg,#2a5fd0,#6f8ff0)}
nav{display:flex;gap:.15rem;font-size:.84rem;color:var(--tx2);flex:1 1 auto;min-width:0;overflow:auto;scrollbar-width:none;margin-left:1.1rem}
nav::-webkit-scrollbar{display:none}
nav a{padding:.38rem .7rem;border-radius:99rem;white-space:nowrap}
nav a.on{color:var(--tv);background:rgba(42,95,208,.09);font-weight:600}
nav a:hover{background:#f0f2f7}
.intro{display:flex;align-items:flex-end;justify-content:space-between;gap:1rem;padding:1.8rem 0 1rem;flex-wrap:wrap}
.intro h1{font-size:1.6rem;margin:0 0 .25rem;letter-spacing:-.02em}
.intro p{margin:0;color:var(--mu);font-size:.86rem}
.switch{display:flex;gap:.35rem;background:#f1f3f8;border:1px solid var(--line);border-radius:99rem;padding:.2rem}
.switch a{font-size:.78rem;padding:.28rem .8rem;border-radius:99rem;color:var(--mu)}
.switch a.on{background:#fff;color:var(--tx);font-weight:600;box-shadow:0 1px 3px rgba(19,24,32,.08)}
.tonight{border:1px solid var(--line);background:linear-gradient(180deg,#fff,#f7f9ff);border-radius:var(--r);padding:1rem 1.1rem;margin:0 0 1.6rem;box-shadow:0 2px 14px rgba(19,24,32,.04)}
.tonight-head{display:flex;align-items:baseline;gap:.6rem;margin-bottom:.7rem}
.tonight-head h2{font-size:.98rem;margin:0}
.tonight-head span{font-size:.76rem;color:var(--mu)}
.tl{display:flex;gap:.7rem;overflow:auto;padding-bottom:.2rem;scrollbar-width:none}
.tl::-webkit-scrollbar{display:none}
.ti{flex:1 1 0;min-width:0;display:flex;align-items:center;gap:.7rem;padding:.55rem .8rem;border:1px solid var(--line);border-radius:10px;background:#fff;transition:.18s}
.ti:hover{border-color:#c9d4e8;transform:translateY(-1px);box-shadow:0 6px 16px rgba(19,24,32,.07)}
.ti b{font-size:1rem;font-variant-numeric:tabular-nums;color:var(--tv);letter-spacing:-.01em}
.ti .who{display:flex;flex-direction:column;min-width:0}
.ti .who span{font-size:.8rem;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ti .who em{font-style:normal;font-size:.7rem;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chan{margin:1.7rem 0}
.chan-head{display:flex;align-items:center;gap:.55rem;margin-bottom:.75rem}
.chan-head h2{font-size:.98rem;margin:0;display:flex;align-items:center;gap:.45rem;letter-spacing:-.01em}
.chan-head i{width:.28rem;height:1rem;border-radius:99rem;background:linear-gradient(180deg,var(--tv),#8aa7f0)}
.chan-head .ct{font-size:.74rem;color:var(--mu)}
.chan-head .more{margin-left:auto;font-size:.76rem;color:var(--mu)}
.chan-head .more:hover{color:var(--tv)}
.strip{display:grid;grid-auto-flow:column;grid-auto-columns:var(--card);gap:.75rem;overflow-x:auto;padding:.15rem .15rem .8rem;margin:0 -.15rem;scroll-snap-type:x proximity;scrollbar-width:none}
.strip::-webkit-scrollbar{display:none}
.sc{scroll-snap-align:start;transition:transform .2s}
.sc:hover{transform:translateY(-3px)}
.sc-img{position:relative;aspect-ratio:2/3;border-radius:10px;overflow:hidden;background:#e5e9f1;box-shadow:0 3px 12px rgba(19,24,32,.09)}
.sc-img img{width:100%;height:100%;object-fit:cover;transition:transform .35s}
.sc:hover .sc-img img{transform:scale(1.04)}
.sc-img .ph{width:100%;height:100%;background:linear-gradient(150deg,#e9edf4,#dde3ee)}
.sc-d{position:absolute;left:.4rem;bottom:.4rem;font-size:.66rem;font-weight:600;color:#fff;background:rgba(10,13,18,.66);backdrop-filter:blur(3px);border-radius:5px;padding:.02rem .38rem}
.p{position:absolute;right:.35rem;bottom:.35rem;font-size:.66rem;padding:0 .35rem;border-radius:4px;background:rgba(255,255,255,.94);font-weight:600}
.p-mv{color:var(--mv)}.p-pre{color:var(--ok)}.p-fin{color:var(--mv)}
.sc h3{font-size:.8rem;margin:.45rem 0 .05rem;line-height:1.35;font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.sc p{font-size:.7rem;margin:0;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sc p b{color:var(--tx2);font-variant-numeric:tabular-nums}
footer{border-top:1px solid var(--line);margin-top:2.2rem;padding:1.9rem 0 2.4rem;color:var(--mu);font-size:.78rem}
@media (max-width:56rem){
  nav{font-size:.78rem}
  :root{--card:7rem}
  .ti{padding:.5rem .65rem}
}
@media (max-width:34rem){
  nav{display:none}
  .wrap{padding:0 1rem}
  :root{--card:5.9rem}
  .intro h1{font-size:1.3rem}
  .ti{padding:.45rem .55rem}
  .tl{flex-direction:column;overflow:visible}
  .ti{flex:0 0 auto}
  .ti b{font-size:.95rem;min-width:3.2rem}
  .ti b{font-size:.9rem}
}
</style></head><body>
${SAMPLE_BAR}
<header class="top"><div class="wrap top-in">
  <a class="logo" href="#"><i></i>追剧日历</a>
  <nav><a class="on" href="#">首页</a><a href="#">平台</a><a href="#">月历</a><a href="#">剧集</a><a href="#">电影</a><a href="#">订阅</a></nav>
</div></header>

<div class="wrap">
  <div class="intro">
    <div>
      <h1>今晚看什么</h1>
      <p>${shortDate(TODAY)} ${weekdayOf(TODAY)} · 共 ${items.length} 条在播 · 北京时间</p>
    </div>
    <div class="switch"><a class="on" href="#">按平台</a><a href="#">按日期</a><a href="#">按类型</a></div>
  </div>

  <div class="tonight">
    <div class="tonight-head"><h2>黄金档时间轴</h2><span>今天的首播与更新</span></div>
    <div class="tl">${tonight.slice(0, 10).map((e) => `
      <a class="ti" href="${link(e.url)}"><b>${e.time}</b><span class="who"><span>${esc(e.title)}</span><em>${esc(e.platform)}${e.badge ? ' · ' + esc(e.badge) : ''}</em></span></a>`).join('')}</div>
  </div>

  ${rows.map(([name, list]) => row(name, list)).join('')}
</div>

<footer><div class="wrap">所有播出日期与时间均为北京时间（UTC+8）· 数据与海报来自 TMDB</div></footer>
</body></html>`;
}

/* ---------------- 6. 输出 ---------------- */

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'v1-cinema.html'), v1(), 'utf8');
fs.writeFileSync(path.join(OUT, 'v2-grid.html'), v2(), 'utf8');
fs.writeFileSync(path.join(OUT, 'v3-channels.html'), v3(), 'utf8');

// 手机宽度预览（m-*.html）：桌面截图工具无法改视口，这里把 56rem/34rem 断点规则
// 强制挂到 html.m56 / html.m34 上，并把 body 限宽 390px，即可在宽屏浏览器里看真实手机布局。
function forceMedia(css, rem, cls) {
  const re = new RegExp('@media \\(max-width:' + rem + 'rem\\)\\{([\\s\\S]*?)\\n\\}');
  return css.replace(re, (m, body) => body.split('\n').map((line) => {
    const t = line.trim();
    if (!t) return '';
    const i = t.indexOf('{');
    if (i < 0) return '';
    const sels = t.slice(0, i).split(',').map((s) => {
      const sel = s.trim().replace(/:root/g, 'html.' + cls);
      return sel.indexOf('html.' + cls) === 0 ? sel : 'html.' + cls + ' ' + sel;
    }).join(',');
    return sels + t.slice(i);
  }).filter(Boolean).join('\n'));
}
const phoneShell = '<style>html{background:#e6e9ef}body{width:390px;margin:0 auto;min-height:100vh;box-shadow:0 0 0 1px #cfd5df;overflow-x:hidden}</style>';
for (const f of ['v1-cinema.html', 'v2-grid.html', 'v3-channels.html']) {
  let css = fs.readFileSync(path.join(OUT, f), 'utf8');
  css = forceMedia(css, 56, 'm56');
  css = forceMedia(css, 34, 'm34');
  css = css.replace('<html lang="zh-CN">', '<html lang="zh-CN" class="m34 m56">')
           .replace('</style></head>', '</style>' + phoneShell + '</head>');
  fs.writeFileSync(path.join(OUT, 'm-' + f), css, 'utf8');
}

// 三版移动端并排（390×844），一张截图即可比较断点表现
const mobile = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>样张移动端对比</title>
<style>
body{margin:0;background:#eef0f4;font:13px/1.5 -apple-system,"Segoe UI","PingFang SC",sans-serif;color:#333}
h2{font-size:14px;margin:14px 0 8px;padding-left:4px}
.row{display:flex;gap:22px;padding:0 22px 22px;align-items:flex-start}
figure{margin:0}
figcaption{font-size:12px;color:#667;margin-bottom:6px;font-weight:600}
iframe{width:390px;height:844px;border:1px solid #ccd2dd;border-radius:18px;background:#fff;box-shadow:0 8px 24px rgba(20,26,36,.12)}
</style></head><body>
<h2>移动端 390 × 844</h2>
<div class="row">
  <figure><figcaption>V1 影院式</figcaption><iframe src="v1-cinema.html" loading="eager"></iframe></figure>
  <figure><figcaption>V2 密度网格</figcaption><iframe src="v2-grid.html" loading="eager"></iframe></figure>
  <figure><figcaption>V3 平台栏目</figcaption><iframe src="v3-channels.html" loading="eager"></iframe></figure>
</div>
</body></html>`;
fs.writeFileSync(path.join(OUT, 'mobile.html'), mobile, 'utf8');

for (const f of ['v1-cinema.html', 'v2-grid.html', 'v3-channels.html', 'mobile.html']) {
  console.log(`wrote preview/${f}  ${(fs.statSync(path.join(OUT, f)).size / 1024).toFixed(1)}KB`);
}
