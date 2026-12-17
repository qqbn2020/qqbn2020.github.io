/* tv-date client — search, filters, sorting, favourites (localStorage only) */
(function () {
  'use strict';

  var STORE_KEY = 'tvdate:follow';
  var META_KEY = 'tvdate:follow-meta';
  var follows = loadFollows();
  var followMeta = loadFollowMeta();
  var activeFilter = 'all';
  var activeGenre = '';
  var query = '';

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

  function saveFollowSnapshot(btn) {
    var key = btn.getAttribute('data-follow');
    if (!key) return;
    followMeta[key] = {
      t: btn.getAttribute('data-follow-title') || '',
      u: btn.getAttribute('data-follow-url') || '',
      y: btn.getAttribute('data-follow-type') || 'tv',
      p: btn.getAttribute('data-follow-platform') || '',
      s: btn.getAttribute('data-follow-poster') || ''
    };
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

  var filterItems = null;
  var filterBlocks = null;
  var filterEmpty = null;

  function applyFilters() {
    if (!filterItems) {
      filterItems = document.querySelectorAll('[data-item]');
      filterBlocks = document.querySelectorAll('.dayblock');
      filterEmpty = document.querySelector('[data-empty]');
    }
    var items = filterItems;
    var shown = 0;
    items.forEach(function (el) {
      var type = el.getAttribute('data-type');
      var key = el.getAttribute('data-key') || '';
      var title = (el.getAttribute('data-title') || '').toLowerCase();
      var ok = true;
      if (query && title.indexOf(query) === -1) ok = false;
      if (activeFilter === 'tv' && type !== 'tv') ok = false;
      if (activeFilter === 'movie' && type !== 'movie') ok = false;
      if (activeFilter === 'follow' && !isFollowed(key)) ok = false;
      if (activeGenre) {
        var genres = (el.getAttribute('data-genres') || '').split(',');
        if (genres.indexOf(activeGenre) === -1) ok = false;
      }
      el.hidden = !ok;
      if (ok) shown++;
    });
    var empty = filterEmpty;
    if (empty) empty.hidden = shown > 0 || (!query && activeFilter === 'all' && !activeGenre);
    // hide empty day blocks
    filterBlocks.forEach(function (block) {
      var any = block.querySelector('[data-item]:not([hidden])');
      block.hidden = !any;
    });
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
        if (activeFilter === 'follow') applyFilters();
      });
    });
  }

  function bindChips() {
    document.querySelectorAll('[data-filter-value]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        activeFilter = chip.getAttribute('data-filter-value');
        document.querySelectorAll('[data-filter-value]').forEach(function (c) {
          var on = c === chip;
          c.classList.toggle('is-on', on);
          c.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        applyFilters();
      });
    });
    document.querySelectorAll('[data-genre-value]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var g = chip.getAttribute('data-genre-value');
        activeGenre = activeGenre === g ? '' : g;
        document.querySelectorAll('[data-genre-value]').forEach(function (c) {
          var on = c.getAttribute('data-genre-value') === activeGenre;
          c.classList.toggle('is-on', on);
          c.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        applyFilters();
      });
    });
  }

  function bindSearch() {
    var input = document.querySelector('[data-search]');
    if (!input) return;
    input.addEventListener('input', debounce(function () {
      query = input.value.trim().toLowerCase();
      applyFilters();
    }, 120));
  }

  function bindSort() {
    var sel = document.querySelector('[data-sort]');
    var grid = document.querySelector('[data-sortable]');
    if (!sel || !grid) return;
    sel.addEventListener('change', function () {
      var mode = sel.value;
      var cards = Array.prototype.slice.call(grid.children);
      cards.sort(function (a, b) {
        if (mode === 'vote') return (Number(b.getAttribute('data-vote')) || 0) - (Number(a.getAttribute('data-vote')) || 0);
        if (mode === 'name') return (a.getAttribute('data-name') || '').localeCompare(b.getAttribute('data-name') || '', 'zh-Hans-CN');
        return (a.getAttribute('data-next') || '9999').localeCompare(b.getAttribute('data-next') || '9999');
      });
      cards.forEach(function (c) { grid.appendChild(c); });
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

  function icsUtc(ms) {
    return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  // Floating local time (RFC 5545): no Z / no TZID → every calendar shows the
  // same wall-clock time. Emit the original US local date + airtime verbatim.
  function icsFloating(date, time, plusMinutes) {
    var base = new Date(date + 'T' + (time || '00:00') + ':00Z'); // UTC only for arithmetic
    if (!isFinite(base.getTime())) return null;
    function fmt(d) { return d.toISOString().slice(0, 19).replace(/[-:]/g, ''); }
    return { start: fmt(base), end: fmt(new Date(base.getTime() + plusMinutes * 60000)) };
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

  function buildFollowIcs(entries) {
    var lines = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//tv-date//My Follows//CN',
      'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:我的追剧',
    ];
    var stamp = icsUtc(Date.now());
    entries.forEach(function (e) {
      if (!e.date) return;
      var summary = e.type === 'movie'
        ? '[电影] ' + e.title
        : '[剧] ' + e.title + ' ' + e.sub + (e.ep ? ' ' + e.ep : '');
      var minutes = Number(e.runtime) > 0 ? Number(e.runtime) : 60;
      var fl = e.time ? icsFloating(e.date, e.time, minutes) : null;
      lines.push('BEGIN:VEVENT');
      lines.push('UID:' + e.id + '@tvdate');
      lines.push('DTSTAMP:' + stamp);
      if (fl) {
        lines.push('DTSTART:' + fl.start);
        lines.push('DTEND:' + fl.end);
      } else {
        lines.push('DTSTART;VALUE=DATE:' + e.date.replace(/-/g, ''));
        lines.push('DTEND;VALUE=DATE:' + addDaysIso(e.date, 1).replace(/-/g, ''));
      }
      lines.push('SUMMARY:' + icsEsc(summary));
      lines.push('DESCRIPTION:' + icsEsc((e.platform || '') + (e.time ? ' ' + e.time : '')));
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
        '<span class="muted">已收藏 <strong>' + total + '</strong> 部作品</span>' +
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
          incoming.forEach(function (k) { if (follows.indexOf(k) === -1) { follows.push(k); added++; } });
          saveFollows();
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

    function rowHtml(it) {
      var tags = '<span class="tag">' + (it.y === 'movie' ? '电影' : '剧集') + '</span>' +
        (it.p ? '<span class="tag net">' + escHtml(it.p) + '</span>' : '') +
        (it.v ? '<span class="tag rate">★ ' + Number(it.v).toFixed(1) + '</span>' : '');
      var when = it.d ? (fmtDate(it.d) + (it.w ? ' ' + it.w : '')) : '暂无排期';
      return '<a class="title-row sr-row" href="../' + escHtml(it.u) + '">' +
        '<span class="sr-row-main"><span class="row-name">' + escHtml(it.t) +
        (it.a && it.a !== it.t ? ' <em>' + escHtml(it.a) + '</em>' : '') + '</span>' +
        '<span class="row-tags">' + tags + '</span></span>' +
        '<span class="row-when">' + escHtml(when) + '</span></a>';
    }

    function render() {
      var q = input.value.trim().toLowerCase();
      if (!q) {
        results.innerHTML = '';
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
        ? hits.slice(0, 80).map(rowHtml).join('')
        : '<p class="empty-hint">没有匹配的作品，换个关键词试试。</p>';
    }

    fetch('../data/search.json').then(function (r) { return r.json(); }).then(function (data) {
      items = data || [];
      var qs = new URLSearchParams(location.search).get('q');
      if (qs) input.value = qs;
      render();
      // avoid popping the mobile keyboard on load
      if (!window.matchMedia || window.matchMedia('(min-width: 48rem)').matches) input.focus();
    }).catch(function () {
      hint.textContent = '搜索索引加载失败，请稍后再试。';
    });

    input.addEventListener('input', debounce(render, 100));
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

  function init() {
    refreshStars();
    bindFollow();
    bindChips();
    bindSearch();
    bindSort();
    bindShare();
    if (activeFilter !== 'all') applyFilters();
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
