/* tv-date client — search, filters, sorting, favourites (localStorage only)
   All dates/times rendered here are 北京时间, exactly as built into the HTML. */
(function () {
  'use strict';

  var STORE_KEY = 'tvdate:follow';
  var META_KEY = 'tvdate:follow-meta';
  var follows = loadFollows();
  var followMeta = loadFollowMeta();
  var toggles = { filter: 'all', genre: '', query: '' };

  function loadFollows() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function saveFollows() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(follows)); } catch (e) {}
  }

  // snapshot of followed titles so they stay visible after rolling out of the fetch window
  function loadFollowMeta() {
    try {
      var raw = localStorage.getItem(META_KEY);
      var obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (e) {
      return {};
    }
  }

  function saveFollowMeta() {
    try { localStorage.setItem(META_KEY, JSON.stringify(followMeta)); } catch (e) {}
  }

  function snapshotOf(btn) {
    return {
      t: btn.getAttribute('data-follow-title') || '',
      u: btn.getAttribute('data-follow-url') || '',
      y: btn.getAttribute('data-follow-type') || 'tv',
      p: btn.getAttribute('data-follow-platform') || '',
      s: btn.getAttribute('data-follow-poster') || ''
    };
  }

  function saveFollowSnapshot(btn) {
    var key = btn.getAttribute('data-follow');
    if (!key) return;
    followMeta[key] = snapshotOf(btn);
    saveFollowMeta();
  }

  function removeFollowSnapshot(key) {
    if (followMeta[key]) {
      delete followMeta[key];
      saveFollowMeta();
    }
  }

  function isFollowed(key) { return follows.indexOf(key) !== -1; }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function highlight(text, terms) {
    var out = escHtml(text);
    for (var i = 0; i < terms.length; i++) {
      if (!terms[i]) continue;
      var re = new RegExp(escHtml(terms[i]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      out = out.replace(re, function (m) { return '<mark>' + m + '</mark>'; });
    }
    return out;
  }

  function debounce(fn, ms) {
    var timer = null;
    return function () {
      clearTimeout(timer);
      timer = setTimeout(fn, ms);
    };
  }

  function refreshStars() {
    document.querySelectorAll('[data-follow]').forEach(function (btn) {
      var on = isFollowed(btn.getAttribute('data-follow'));
      btn.textContent = on ? '★ 已收藏' : '☆ 收藏';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.classList.toggle('on', on);
    });
  }

  /* ---------------- filtering ---------------- */
  var cache = null;

  function invalidate() { cache = null; }

  function readCache() {
    if (cache) return cache;
    var emptySearch = document.querySelector('[data-empty-search]');
    // the build wrote this link with the page's own root (./ / ../ / ../../);
    // keep that prefix when the query changes so nested pages don't 404
    var emptyBase = emptySearch
      ? (emptySearch.getAttribute('href') || 'search/').replace(/search\/.*$/, '')
      : '';
    cache = {
      items: Array.prototype.slice.call(document.querySelectorAll('[data-item]')),
      blocks: Array.prototype.slice.call(document.querySelectorAll('.dayblock')),
      empty: document.querySelector('[data-empty]'),
      emptyText: document.querySelector('[data-empty-text]'),
      emptySearch: emptySearch,
      emptyBase: emptyBase,
      weekTitle: document.querySelector('[data-week-title]'),
      weekLines: document.querySelector('[data-week-lines]'),
      moreLink: document.querySelector('[data-more-link]')
    };
    return cache;
  }

  // filter state lives in the URL so a filtered view can be shared or reloaded
  function syncUrl() {
    if (!document.querySelector('[data-filterable]')) return;
    try {
      var params = new URLSearchParams(location.search);
      if (toggles.filter && toggles.filter !== 'all') params.set('f', toggles.filter); else params.delete('f');
      if (toggles.genre) params.set('g', toggles.genre); else params.delete('g');
      if (toggles.query) params.set('q', toggles.query); else params.delete('q');
      var qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
    } catch (e) {}
  }

  function applyFilters() {
    var c = readCache();
    var terms = toggles.query ? toggles.query.split(/\s+/).filter(Boolean) : [];
    var shown = 0;

    c.items.forEach(function (el) {
      var type = el.getAttribute('data-type');
      var key = el.getAttribute('data-key') || '';
      var title = (el.getAttribute('data-title') || '').toLowerCase();
      var flags = el.getAttribute('data-flags') || '';
      var ok = true;
      if (toggles.filter === 'tv' && type !== 'tv') ok = false;
      if (toggles.filter === 'movie' && type !== 'movie') ok = false;
      if (toggles.filter === 'pre' && flags.indexOf('p') === -1) ok = false;
      if (toggles.filter === 'fin' && flags.indexOf('f') === -1) ok = false;
      if (toggles.filter === 'follow' && !isFollowed(key)) ok = false;
      if (toggles.genre) {
        var genres = (el.getAttribute('data-genres') || '').split(',');
        if (genres.indexOf(toggles.genre) === -1) ok = false;
      }
      if (ok && terms.length) {
        for (var i = 0; i < terms.length; i++) {
          if (title.indexOf(terms[i]) === -1) { ok = false; break; }
        }
      }
      el.hidden = !ok;
      if (ok) shown++;
    });

    c.blocks.forEach(function (block) {
      block.hidden = !block.querySelector('[data-item]:not([hidden])');
    });

    var active = toggles.filter !== 'all' || !!toggles.genre || !!toggles.query;
    if (c.empty) {
      c.empty.hidden = shown > 0 || !active;
      if (c.emptyText) {
        if (!shown && toggles.filter === 'follow') {
          c.emptyText.textContent = '还没有收藏任何作品：进入任意剧集或电影的详情页，点「收藏」即可加入。';
        } else if (!shown && toggles.query) {
          c.emptyText.textContent = '本页没有「' + toggles.query + '」相关的条目。';
        } else {
          c.emptyText.textContent = '没有匹配的条目，换个关键词或切换筛选。';
        }
      }
      if (c.emptySearch) {
        var base = typeof c.emptyBase === 'string' ? c.emptyBase : '';
        c.emptySearch.href = base + 'search/' + (toggles.query ? '?q=' + encodeURIComponent(toggles.query) : '');
      }
    }
    // section headings must not survive their own content; the compact week list
    // and "see more" links are unfilterable navigation, so they step aside
    if (c.weekTitle) c.weekTitle.hidden = active && shown === 0;
    if (c.weekLines) c.weekLines.hidden = active;
    if (c.moreLink) c.moreLink.hidden = active;
  }

  function bindFollow() {
    document.querySelectorAll('[data-follow]').forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        var key = btn.getAttribute('data-follow');
        var idx = follows.indexOf(key);
        if (idx === -1) {
          follows.push(key);
          saveFollowSnapshot(btn);
        } else {
          follows.splice(idx, 1);
          removeFollowSnapshot(key);
        }
        saveFollows();
        refreshStars();
        if (toggles.filter === 'follow') applyFilters();
      });
    });
  }

  function bindChips() {
    document.querySelectorAll('[data-filter-value]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        toggles.filter = chip.getAttribute('data-filter-value');
        document.querySelectorAll('[data-filter-value]').forEach(function (c) {
          var on = c === chip;
          c.classList.toggle('is-on', on);
          c.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        applyFilters();
        syncUrl();
      });
    });
    document.querySelectorAll('[data-genre-value]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var g = chip.getAttribute('data-genre-value');
        toggles.genre = toggles.genre === g ? '' : g;
        document.querySelectorAll('[data-genre-value]').forEach(function (c) {
          var on = c.getAttribute('data-genre-value') === toggles.genre;
          c.classList.toggle('is-on', on);
          c.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        applyFilters();
        syncUrl();
      });
    });
  }

  function bindSearch() {
    var input = document.querySelector('[data-search]');
    if (!input) return;
    input.addEventListener('input', debounce(function () {
      toggles.query = input.value.trim().toLowerCase();
      applyFilters();
      syncUrl();
    }, 120));
  }

  function bindSort() {
    var sel = document.querySelector('[data-sort]');
    var grids = document.querySelectorAll('[data-sortable]');
    if (!sel || !grids.length) return;
    sel.addEventListener('change', function () {
      var mode = sel.value;
      var cards = [];
      grids.forEach(function (g) {
        Array.prototype.slice.call(g.children).forEach(function (c) { cards.push(c); });
      });
      cards.sort(function (a, b) {
        if (mode === 'vote') return (Number(b.getAttribute('data-vote')) || 0) - (Number(a.getAttribute('data-vote')) || 0);
        if (mode === 'name') return (a.getAttribute('data-name') || '').localeCompare(b.getAttribute('data-name') || '', 'zh-Hans-CN');
        return (a.getAttribute('data-next') || '9999').localeCompare(b.getAttribute('data-next') || '9999');
      });
      // everything moves into the first grid so the order is visible
      var first = grids[0];
      cards.forEach(function (c) { first.appendChild(c); });
      if (grids.length > 1 && !grids[1].hidden) {
        Array.prototype.slice.call(grids[1].children).forEach(function (c) { first.appendChild(c); });
      }
      // the "show the rest" button no longer has a tail to reveal
      var moreWrap = document.querySelector('.more-wrap');
      if (moreWrap) moreWrap.hidden = true;
      invalidate();
      applyFilters();
    });
  }

  // long type pages keep the tail in the DOM but out of layout/paint
  function bindMore() {
    document.querySelectorAll('[data-more-btn]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var wrap = btn.closest('.more-wrap');
        var panel = document.querySelector('[data-more]');
        if (panel) {
          panel.hidden = false;
        }
        if (wrap) wrap.hidden = true;
        invalidate();
        applyFilters();
      });
    });
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error('copy failed'));
      } catch (e) { reject(e); }
    });
  }

  function toast(msg) {
    var el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.setAttribute('aria-atomic', 'true');
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, 1800);
  }

  function bindSeasonTabs() {
    var tabs = document.querySelectorAll('.season-tabs [data-season-value]');
    if (!tabs.length) return;
    var rows = document.querySelectorAll('.schedule .row');
    function apply(v) {
      rows.forEach(function (row) {
        row.hidden = v !== 'all' && row.getAttribute('data-season') !== v;
      });
    }
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        var v = tab.getAttribute('data-season-value');
        tabs.forEach(function (c) {
          var on = c === tab;
          c.classList.toggle('is-on', on);
          c.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        apply(v);
      });
    });
    var active = document.querySelector('.season-tabs [data-season-value].is-on');
    if (active) apply(active.getAttribute('data-season-value'));
  }

  function bindOverviewToggle() {
    document.querySelectorAll('[data-overview-toggle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var ov = document.querySelector('[data-overview]');
        if (!ov) return;
        var clamped = ov.classList.toggle('overview-clamp');
        btn.textContent = clamped ? '展开全文' : '收起';
        btn.setAttribute('aria-expanded', String(!clamped));
      });
    });
  }

  function bindShare() {
    document.querySelectorAll('[data-share]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var url = btn.getAttribute('data-url') || location.href;
        var title = btn.getAttribute('data-title') || document.title;
        function fallbackCopy() {
          copyText(url).then(function () { toast('链接已复制'); }, function () {
            window.prompt('复制链接', url);
          });
        }
        if (navigator.share) {
          navigator.share({ title: title, url: url }).catch(function (err) {
            if (err && err.name === 'AbortError') return;
            fallbackCopy();
          });
          return;
        }
        fallbackCopy();
      });
    });
  }

  /* ---------------- my follows page ---------------- */
  var CN_WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  function fmtDate(iso) {
    if (!iso) return '';
    var p = iso.split('-');
    var w = CN_WEEK[new Date(iso + 'T00:00:00Z').getUTCDay()];
    return Number(p[1]) + '月' + Number(p[2]) + '日 ' + w;
  }

  function addDaysIso(iso, n) {
    var d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function entryWhen(e) {
    if (e.missing) return '暂无排期';
    if (e.time) return e.time;
    return e.type === 'movie' ? '上映' : '待定';
  }

  function posterSrc(p) {
    if (!p) return '';
    return /^https?:\/\//.test(p) ? p : '../' + p;
  }

  function followRowHtml(e) {
    var sub = e.type === 'movie' ? '院线上映' : (e.sub + (e.ep ? ' · ' + e.ep : ''));
    var dateText = e.date ? fmtDate(e.date) : '—';
    var poster = posterSrc(e.poster);
    var inner =
      (poster ? '<img class="fx-poster" src="' + escHtml(poster) + '" alt="" width="44" height="66" loading="lazy" decoding="async">' : '') +
      '<span class="fx-date">' + escHtml(dateText) + '</span>' +
      '<span class="fx-main"><span class="fx-title">' + escHtml(e.title) + '</span>' +
      '<span class="fx-sub">' + escHtml(sub + (e.platform ? ' · ' + e.platform : '')) + '</span></span>' +
      '<span class="fx-when">' + escHtml(entryWhen(e)) + '</span>';
    var link = e.url
      ? '<a class="fx-link" href="../' + escHtml(e.url) + '">' + inner + '</a>'
      : '<span class="fx-link">' + inner + '</span>';
    return '<div class="fx-row">' + link +
      '<button type="button" class="fx-remove" data-unfollow="' + escHtml(e.key) + '" aria-label="取消收藏 ' + escHtml(e.title) + '">取消</button></div>';
  }

  function icsStamp(ms) {
    return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function icsEsc(s) {
    return String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  }

  // RFC 5545 §3.1 — fold content lines longer than 75 octets
  var textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  function utf8Bytes(s) {
    if (textEncoder) return textEncoder.encode(s).length;
    try { return unescape(encodeURIComponent(s)).length; } catch (e) { return s.length; }
  }
  function foldLine(line) {
    if (utf8Bytes(line) <= 75) return line;
    var out = [];
    var cur = '';
    var chars = Array.from ? Array.from(line) : line.split('');
    for (var i = 0; i < chars.length; i++) {
      var ch = chars[i];
      if (utf8Bytes(cur + ch) > 75) {
        out.push(cur);
        cur = ' ' + ch;
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out.join('\r\n');
  }

  // Absolute UTC instants: a Chinese viewer's calendar shows exactly the 北京时间
  // printed on the site, and nobody sees a floating time in the wrong zone.
  function buildFollowIcs(entries) {
    var lines = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//tv-date//My Follows//CN',
      'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:我的追剧',
      'X-WR-TIMEZONE:Asia/Shanghai',
    ];
    var stamp = icsStamp(Date.now());
    entries.forEach(function (e) {
      if (!e.date) return;
      var summary = e.type === 'movie'
        ? '[电影] ' + e.title
        : '[剧] ' + e.title + ' ' + e.sub + (e.ep ? ' ' + e.ep : '');
      var minutes = Number(e.runtime) > 0 ? Number(e.runtime) : 60;
      var start = e.air_at ? new Date(e.air_at) : null;
      lines.push('BEGIN:VEVENT');
      lines.push('UID:' + e.id + '@tvdate');
      lines.push('DTSTAMP:' + stamp);
      if (start && !isNaN(start.getTime())) {
        lines.push('DTSTART:' + icsStamp(start.getTime()));
        lines.push('DTEND:' + icsStamp(start.getTime() + minutes * 60000));
      } else {
        lines.push('DTSTART;VALUE=DATE:' + e.date.replace(/-/g, ''));
        lines.push('DTEND;VALUE=DATE:' + addDaysIso(e.date, 1).replace(/-/g, ''));
      }
      lines.push('SUMMARY:' + icsEsc(summary));
      lines.push('DESCRIPTION:' + icsEsc((e.platform || '') + (e.time ? ' 北京时间 ' + e.date + ' ' + e.time : ' ' + e.date)));
      lines.push('CATEGORIES:' + (e.type === 'movie' ? '电影' : '剧集'));
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    return lines.map(foldLine).join('\r\n') + '\r\n';
  }

  function downloadText(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function initFollowPage() {
    var app = document.querySelector('[data-follow-app]');
    if (!app) return;
    app.innerHTML = '<p class="empty-hint">正在读取收藏…</p>';

    function render(entries, today, loadError) {
      var byKey = {};
      entries.forEach(function (e) {
        if (!byKey[e.key]) byKey[e.key] = [];
        byKey[e.key].push(e);
      });
      // keep the snapshot in sync with live data, so a follow made on another
      // device (imported as a bare key) still gets a title and poster
      Object.keys(byKey).forEach(function (k) {
        var e = byKey[k][0];
        if (!e) return;
        followMeta[k] = { t: e.title, u: e.url, y: e.type, p: e.platform || '', s: e.poster || ('img/' + k + '.webp') };
      });

      var unique = [];
      var seen = {};
      follows.forEach(function (k) {
        if (!seen[k]) { seen[k] = true; unique.push(k); }
      });

      var upcoming = [];
      var past = [];
      var missing = [];
      unique.forEach(function (k) {
        var list = byKey[k];
        if (!list || !list.length) {
          var m = followMeta[k] || {};
          missing.push({
            id: k, key: k, type: m.y || 'tv', title: m.t || k,
            sub: m.y === 'movie' ? '院线上映' : '已移出当前排期窗口',
            ep: '', date: '', time: '', platform: m.p || '',
            poster: m.s || '', url: m.u || '', missing: true
          });
          return;
        }
        list.forEach(function (e) {
          if (e.date >= today) upcoming.push(e); else past.push(e);
        });
      });
      upcoming.sort(function (a, b) { return a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''); });
      past.sort(function (a, b) { return b.date.localeCompare(a.date) || (b.time || '').localeCompare(a.time || ''); });
      var total = unique.length;

      var html = '<div class="follow-bar">' +
        '<span class="muted">已收藏 <strong>' + total + '</strong> 部作品 · 时间为北京时间</span>' +
        '<div class="actions">' +
        '<button class="btn" data-follow-ics' + (total ? '' : ' disabled') + '>下载我的日历 (.ics)</button>' +
        '<button class="btn ghost" data-follow-export' + (total ? '' : ' disabled') + '>导出收藏</button>' +
        '<button class="btn ghost" data-follow-import>导入收藏</button>' +
        (total ? '<button class="btn ghost" data-follow-clear>清空收藏</button>' : '') +
        '</div></div>';

      if (loadError) html += '<p class="muted small">排期数据加载失败，仅显示本地收藏记录。</p>';

      if (!total) {
        html += '<p class="empty-hint">还没有收藏。进入任意剧集或电影详情页，点「收藏」按钮即可收藏。</p>';
      } else {
        html += '<h2 class="section-title small">接下来播出</h2>';
        html += upcoming.length
          ? '<div class="fx-list">' + upcoming.map(followRowHtml).join('') + '</div>'
          : '<p class="muted">收藏的作品近期没有排期。</p>';
        if (missing.length) {
          html += '<h2 class="section-title small">暂无排期</h2><div class="fx-list past">' + missing.map(followRowHtml).join('') + '</div>';
        }
        if (past.length) {
          html += '<h2 class="section-title small">已播出</h2><div class="fx-list past">' + past.map(followRowHtml).join('') + '</div>';
        }
      }
      html += '<div class="follow-transfer" data-follow-transfer hidden></div>';
      app.innerHTML = html;

      function rerender() { render(entries, today, loadError); }

      app.querySelectorAll('[data-unfollow]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var key = btn.getAttribute('data-unfollow');
          var idx = follows.indexOf(key);
          if (idx !== -1) follows.splice(idx, 1);
          removeFollowSnapshot(key);
          saveFollows();
          refreshStars();
          toast('已取消收藏');
          rerender();
        });
      });

      var icsBtn = app.querySelector('[data-follow-ics]');
      if (icsBtn) icsBtn.addEventListener('click', function () {
        downloadText('my-tv-calendar.ics', buildFollowIcs(upcoming.concat(past)), 'text/calendar;charset=utf-8');
        toast('已导出我的日历');
      });

      var clearBtn = app.querySelector('[data-follow-clear]');
      if (clearBtn) clearBtn.addEventListener('click', function () {
        if (!window.confirm('确定清空全部收藏吗？')) return;
        follows = [];
        followMeta = {};
        saveFollows();
        saveFollowMeta();
        refreshStars();
        toast('收藏已清空');
        rerender();
      });

      var exportBtn = app.querySelector('[data-follow-export]');
      var importBtn = app.querySelector('[data-follow-import]');
      var box = app.querySelector('[data-follow-transfer]');
      if (exportBtn) exportBtn.addEventListener('click', function () {
        box.hidden = false;
        box.innerHTML = '<p class="muted small">复制这段收藏码，在另一台设备的「导入收藏」里粘贴即可。</p>' +
          '<textarea class="code" rows="3" readonly data-follow-code>' + escHtml(unique.join(',')) + '</textarea>' +
          '<div class="actions"><button class="btn ghost" data-follow-copy>复制收藏码</button></div>';
        var copyBtn = box.querySelector('[data-follow-copy]');
        copyBtn.addEventListener('click', function () {
          copyText(unique.join(',')).then(function () { toast('收藏码已复制'); }, function () {});
        });
      });
      if (importBtn) importBtn.addEventListener('click', function () {
        box.hidden = false;
        box.innerHTML = '<p class="muted small">粘贴之前导出的收藏码，导入后合并到当前收藏。</p>' +
          '<textarea class="code" rows="3" data-follow-code-input placeholder="tv-123,mv-456"></textarea>' +
          '<div class="actions"><button class="btn ghost" data-follow-apply>确认导入</button></div>';
        var applyBtn = box.querySelector('[data-follow-apply]');
        applyBtn.addEventListener('click', function () {
          var raw = box.querySelector('[data-follow-code-input]').value || '';
          var incoming = raw.split(/[,\s]+/).map(function (s) { return s.trim(); }).filter(function (s) { return /^(tv|mv)-\d+$/.test(s); });
          if (!incoming.length) { toast('没有识别到有效的收藏码'); return; }
          var added = 0;
          incoming.forEach(function (k) {
            if (follows.indexOf(k) === -1) { follows.push(k); added++; }
            // seed title/poster from the live index so the row is readable right away
            if (!followMeta[k] && byKey[k] && byKey[k][0]) {
              var e = byKey[k][0];
              followMeta[k] = { t: e.title, u: e.url, y: e.type, p: e.platform || '', s: e.poster || ('img/' + k + '.webp') };
            }
          });
          saveFollows();
          saveFollowMeta();
          toast(added ? '已导入 ' + added + ' 部作品' : '全部已在收藏中');
          rerender();
        });
      });
    }

    fetch('../data/entries.json').then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (data) {
      render(data.entries || [], data.today || '', false);
    }).catch(function () {
      render([], '', true);
    });
  }

  /* ---------------- site-wide search page ---------------- */
  function initSearchPage() {
    var page = document.querySelector('[data-search-page]');
    if (!page) return;
    var input = page.querySelector('[data-search-global]');
    var results = page.querySelector('[data-search-results]');
    var hint = page.querySelector('[data-search-hint]');
    var items = null;
    var failed = false;
    var recent = [];

    function rowHtml(it, terms) {
      var tags = '<span class="tag">' + (it.y === 'movie' ? '电影' : '剧集') + '</span>' +
        (it.p ? '<span class="tag net">' + escHtml(it.p) + '</span>' : '') +
        (it.v ? '<span class="tag rate">★ ' + Number(it.v).toFixed(1) + '</span>' : '');
      var when = it.d ? (fmtDate(it.d) + (it.w ? ' ' + it.w : '')) : '暂无排期';
      return '<a class="title-row sr-row" href="../' + escHtml(it.u) + '">' +
        '<span class="sr-row-main"><span class="row-name">' + highlight(it.t, terms) +
        (it.a && it.a !== it.t ? ' <em>' + escHtml(it.a) + '</em>' : '') + '</span>' +
        (it.l ? '<span class="sr-snippet">' + escHtml(it.l) + '</span>' : '') +
        '<span class="row-tags">' + tags + '</span></span>' +
        '<span class="row-when">' + escHtml(when) + '</span></a>';
    }

    function suggestions() {
      var picks = items.slice().sort(function (a, b) { return (b.v || 0) - (a.v || 0); }).slice(0, 8);
      var recentHtml = recent.length
        ? '<p class="hint">最近搜索：' + recent.map(function (q) {
          return '<a href="?q=' + encodeURIComponent(q) + '" data-recent="' + escHtml(q) + '">' + escHtml(q) + '</a>';
        }).join(' · ') + '</p>'
        : '';
      return recentHtml + '<p class="hint">热门作品</p><div class="chips">' + picks.map(function (it) {
        return '<a class="chip" href="?q=' + encodeURIComponent(it.t) + '">' + escHtml(it.t) + '</a>';
      }).join('') + '</div>';
    }

    function syncSearchUrl(q) {
      try {
        var params = new URLSearchParams(location.search);
        if (q) params.set('q', q); else params.delete('q');
        var qs = params.toString();
        history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
      } catch (e) {}
    }

    function render() {
      // never touch items before the index has loaded (or if it never did)
      if (!items) {
        if (failed) hint.textContent = '搜索索引加载失败，请刷新页面重试。';
        return;
      }
      var q = input.value.trim().toLowerCase();
      syncSearchUrl(q);
      if (!q) {
        results.innerHTML = suggestions();
        hint.textContent = '共收录 ' + items.length + ' 部作品';
        return;
      }
      var terms = q.split(/\s+/).filter(Boolean);
      var hits = items.filter(function (it) {
        var hay = (it.t + ' ' + (it.a || '') + ' ' + (it.p || '') + ' ' + (it.g || '')).toLowerCase();
        return terms.every(function (t) { return hay.indexOf(t) !== -1; });
      }).sort(function (a, b) {
        var an = String(a.t).toLowerCase(), bn = String(b.t).toLowerCase();
        var ap = an.indexOf(q) === 0 ? 2 : (an.indexOf(q) !== -1 ? 1 : 0);
        var bp = bn.indexOf(q) === 0 ? 2 : (bn.indexOf(q) !== -1 ? 1 : 0);
        return bp - ap || (b.v || 0) - (a.v || 0);
      });
      hint.textContent = '找到 ' + hits.length + ' 部作品' + (hits.length > 80 ? '（显示前 80 条，请细化关键词）' : '');
      results.innerHTML = hits.length
        ? hits.slice(0, 80).map(function (it) { return rowHtml(it, terms); }).join('')
        : '<p class="empty-hint">没有匹配的作品，换个关键词试试。<a href="../tv/">浏览全部剧集 →</a></p>';
    }

    function remember(q) {
      q = String(q || '').trim();
      if (!q) return;
      recent = [q].concat(recent.filter(function (x) { return x !== q; })).slice(0, 6);
      try { localStorage.setItem('tvdate:search-recent', JSON.stringify(recent)); } catch (e) {}
    }

    try {
      var saved = JSON.parse(localStorage.getItem('tvdate:search-recent') || '[]');
      if (Array.isArray(saved)) recent = saved.slice(0, 6);
    } catch (e) {}

    fetch('../data/search.json').then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (data) {
      items = Array.isArray(data) ? data : [];
      var qs = new URLSearchParams(location.search).get('q');
      if (qs) input.value = qs;
      render();
      // avoid popping the mobile keyboard on load
      if (!window.matchMedia || window.matchMedia('(min-width: 48rem)').matches) input.focus();
    }).catch(function () {
      failed = true;
      input.disabled = true;
      hint.textContent = '搜索索引加载失败，请刷新页面重试。';
    });

    input.addEventListener('input', debounce(function () {
      render();
      remember(input.value);
    }, 100));

    document.addEventListener('keydown', function (ev) {
      if (ev.key !== '/' || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (/^(input|textarea|select)$/i.test((ev.target.tagName || ''))) return;
      ev.preventDefault();
      input.focus();
    });
  }

  function initServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    var script = document.currentScript || document.querySelector('script[src*="assets/app.js"]');
    var src = script ? script.getAttribute('src') || '' : '';
    var root = src.replace(/assets\/app\.js.*$/, '') || './';
    try {
      // default scope = the sw.js directory, which is the site root
      navigator.serviceWorker.register(root + 'sw.js').catch(function () {});
    } catch (e) {}
  }

  function restoreState() {
    var params = new URLSearchParams(location.search);
    var f = params.get('f');
    var g = params.get('g');
    var q = params.get('q');
    if (f) {
      var chip = document.querySelector('[data-filter-value="' + f.replace(/["\\]/g, '') + '"]');
      if (chip) chip.click();
    }
    if (g) {
      var gchip = document.querySelector('[data-genre-value="' + g.replace(/["\\]/g, '') + '"]');
      if (gchip) gchip.click();
    }
    if (q) {
      var input = document.querySelector('[data-search]');
      if (input) { input.value = q; toggles.query = q.trim().toLowerCase(); applyFilters(); }
    }
  }

  function init() {
    refreshStars();
    bindFollow();
    bindChips();
    bindSearch();
    bindSort();
    bindMore();
    bindShare();
    bindSeasonTabs();
    bindOverviewToggle();
    restoreState();
    initFollowPage();
    initSearchPage();
    initServiceWorker();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
