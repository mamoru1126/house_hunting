/* 家賃の相場：SUUMO と HOME'S に載っている部屋から出した中央値・平均・最大値を駅ごとにグラフにする */
(function () {
  'use strict';
  var H = window.HH;
  var NS = 'http://www.w3.org/2000/svg';
  var state = { layout: '2LDK' };
  var data = { suumo: null, homes: null, soba: null, budget: null };
  var tip = document.getElementById('viz-tip');

  /* ---------- 書式 ---------- */

  function man(v) {
    return v == null ? '—' : (v / 10000).toFixed(1) + '万';
  }

  function manAxis(v) {
    var x = v / 10000;
    return (Math.round(x * 10) / 10) + '万';
  }

  function svg(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(e);
    return e;
  }

  function text(parent, x, y, str, cls, anchor) {
    var t = svg('text', { x: x, y: y, 'class': cls || '', 'text-anchor': anchor || 'start' }, parent);
    t.textContent = str;
    return t;
  }

  function el(tag, cls, str) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (str != null) e.textContent = str;
    return e;
  }

  /* 目盛り：文字が重ならない（約48pxおき・6本以内）きりのいい間隔 */
  function niceStep(max, plotW) {
    var room = Math.max(2, Math.min(6, Math.floor((plotW || 240) / 48)));
    var steps = [10000, 20000, 50000, 100000, 200000, 500000, 1000000];
    for (var i = 0; i < steps.length; i++) if (max / steps[i] <= room) return steps[i];
    return 2000000;
  }

  /* ---------- 吹き出し（なぞる・タップ・キーボードで出す） ---------- */

  function showTip(target, lines) {
    tip.textContent = '';
    lines.forEach(function (l, i) {
      var row = el('div', i === 0 ? 'tip-title' : 'tip-row');
      if (i === 0) {
        row.textContent = l;
      } else {
        if (l.key) row.appendChild(el('span', 'tip-key ' + l.key));
        row.appendChild(el('strong', null, l.value));
        row.appendChild(el('span', 'tip-name', l.name));
      }
      tip.appendChild(row);
    });
    tip.hidden = false;
    var r = target.getBoundingClientRect();
    var tw = tip.offsetWidth;
    var th = tip.offsetHeight;
    var left = Math.min(Math.max(8, r.left + r.width / 2 - tw / 2), window.innerWidth - tw - 8);
    var top = r.top - th - 8;
    if (top < 8) top = r.bottom + 8;
    tip.style.left = left + window.scrollX + 'px';
    tip.style.top = top + window.scrollY + 'px';
  }

  function hideTip() {
    tip.hidden = true;
  }

  function hover(target, linesFn) {
    target.setAttribute('tabindex', '0');
    var show = function () { target.classList.add('on'); showTip(target, linesFn()); };
    var hide = function () { target.classList.remove('on'); hideTip(); };
    target.addEventListener('pointerenter', show);
    target.addEventListener('pointerleave', hide);
    target.addEventListener('focus', show);
    target.addEventListener('blur', hide);
    target.addEventListener('click', show);
  }

  /* ---------- グラフの枠 ---------- */

  var ROW = 40;
  var LEFT = 92;
  var RIGHT = 56;
  var TOP = 22;
  var AXIS = 26;

  function frame(box, rows, max, label) {
    box.textContent = '';
    var width = Math.max(300, box.clientWidth || 340);
    var height = TOP + rows.length * ROW + AXIS;
    var plotW = width - LEFT - RIGHT;
    var step = niceStep(max, plotW);
    var top = Math.ceil(max / step) * step;
    var x = function (v) { return LEFT + (v / top) * plotW; };
    var root = svg('svg', { width: width, height: height, viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': label }, box);
    var grid = svg('g', { 'class': 'grid' }, root);
    for (var v = 0; v <= top + 1; v += step) {
      svg('line', { x1: x(v), x2: x(v), y1: TOP - 6, y2: height - AXIS, 'class': v === 0 ? 'axis' : 'gridline' }, grid);
      text(grid, x(v), height - AXIS + 16, manAxis(v), 'tick', v === 0 ? 'start' : 'middle');
    }
    return { root: root, x: x, width: width, height: height, plotW: plotW };
  }

  function budgetBand(f) {
    var b = data.budget;
    if (!b || !b.limit) return;
    var g = svg('g', { 'class': 'budget' }, f.root);
    var y2 = f.height - AXIS;
    if (b.near && b.near > b.limit) {
      svg('rect', { x: f.x(b.limit), y: TOP - 6, width: Math.max(1, f.x(b.near) - f.x(b.limit)), height: y2 - TOP + 6, 'class': 'band' }, g);
    }
    svg('line', { x1: f.x(b.limit), x2: f.x(b.limit), y1: TOP - 6, y2: y2, 'class': 'mk-budget' }, g);
    text(g, f.x(b.limit) + 4, TOP - 10, '予算' + man(b.limit), 'budget-label');
  }

  /* 1行ぶんのまとまり（なぞる範囲の下地 → 駅名）。下地が駅名を隠さないよう先に置く */
  function rowGroup(f, i, name, sub) {
    var y = TOP + i * ROW;
    var g = svg('g', { 'class': 'row' }, f.root);
    svg('rect', { x: 0, y: y, width: f.width, height: ROW, 'class': 'hit' }, g);
    text(g, LEFT - 10, y + ROW / 2 - (sub ? 1 : -4), name, 'row-label', 'end');
    if (sub) text(g, LEFT - 10, y + ROW / 2 + 12, sub, 'row-sub', 'end');
    return g;
  }

  /* ---------- 中央値と平均（点のグラフ） ---------- */

  function dotPlot(box, rows) {
    if (!rows.length) { box.textContent = 'この間取りのデータはありません。'; return; }
    var max = Math.max.apply(null, rows.map(function (r) { return Math.max(r.median, r.mean); }).concat([(data.budget && data.budget.near) || 0]));
    var f = frame(box, rows, max * 1.05, '駅ごとの家賃の中央値と平均');
    budgetBand(f);
    rows.forEach(function (r, i) {
      var y = TOP + i * ROW + ROW / 2;
      var g = rowGroup(f, i, r.station, r.n + '室');
      svg('line', { x1: f.x(Math.min(r.median, r.mean)), x2: f.x(Math.max(r.median, r.mean)), y1: y, y2: y, 'class': 'link' }, g);
      var mx = f.x(r.mean);
      svg('path', { d: 'M' + mx + ' ' + (y - 6) + ' L' + (mx + 6) + ' ' + y + ' L' + mx + ' ' + (y + 6) + ' L' + (mx - 6) + ' ' + y + ' Z', 'class': 'mk-mean ring' }, g);
      svg('circle', { cx: f.x(r.median), cy: y, r: 5, 'class': 'mk-median ring' }, g);
      text(g, f.width - 4, y + 4, man(r.median), 'value', 'end');
      hover(g, function () {
        var lines = [r.station + '（' + r.n + '室）',
          { key: 'k-median', value: man(r.median), name: '中央値' },
          { key: 'k-mean', value: man(r.mean), name: '平均' }];
        if (r.max != null) lines.push({ value: man(r.max), name: '最大値' });
        return lines;
      });
    });
  }

  /* ---------- 横棒（最大値） ---------- */

  function barPath(x0, x1, y, h) {
    var r = Math.min(4, Math.max(0, x1 - x0));
    return 'M' + x0 + ' ' + y + ' H' + (x1 - r) + ' Q' + x1 + ' ' + y + ' ' + x1 + ' ' + (y + r) +
      ' V' + (y + h - r) + ' Q' + x1 + ' ' + (y + h) + ' ' + (x1 - r) + ' ' + (y + h) + ' H' + x0 + ' Z';
  }

  function barChart(box, rows, cls, label, tipName) {
    if (!rows.length) { box.textContent = 'この間取りのデータはありません。'; return; }
    var vals = rows.filter(function (r) { return r.value != null; }).map(function (r) { return r.value; });
    var max = Math.max.apply(null, vals.concat([(data.budget && data.budget.near) || 0]));
    var f = frame(box, rows, max * 1.04, label);
    budgetBand(f);
    rows.forEach(function (r, i) {
      var y = TOP + i * ROW + ROW / 2;
      var g = rowGroup(f, i, r.station, r.sub);
      if (r.value == null) {
        text(g, LEFT + 4, y + 4, 'データなし', 'row-sub');
      } else {
        svg('path', { d: barPath(f.x(0), f.x(r.value), y - 7, 14), 'class': cls }, g);
        text(g, f.width - 4, y + 4, man(r.value), 'value', 'end');
      }
      hover(g, function () {
        return [r.station + (r.sub ? '（' + r.sub + '）' : ''), { key: r.value == null ? null : 'k-' + cls, value: man(r.value), name: tipName }];
      });
    });
  }

  /* ---------- 数字の表 ---------- */

  function table(box, head, rows) {
    box.textContent = '';
    var t = el('table', 'viz-num');
    var tr = el('tr');
    head.forEach(function (h, i) { tr.appendChild(el('th', i ? 'num' : null, h)); });
    var thead = el('thead');
    thead.appendChild(tr);
    t.appendChild(thead);
    var tb = el('tbody');
    rows.forEach(function (r) {
      var row = el('tr');
      r.forEach(function (c, i) { row.appendChild(el(i ? 'td' : 'th', i ? 'num' : null, c)); });
      tb.appendChild(row);
    });
    t.appendChild(tb);
    box.appendChild(t);
  }

  /* ---------- 掲載中の部屋から出した集計（SUUMO・HOME'S 共通） ---------- */

  function kpi(label, value, sub) {
    var d = el('div', 'kpi');
    d.appendChild(el('span', 'kpi-label', label));
    d.appendChild(el('span', 'kpi-value', value));
    if (sub) d.appendChild(el('span', 'kpi-sub', sub));
    return d;
  }

  function renderSource(id, s, opts) {
    var basis = document.getElementById(id + '-basis');
    var kpis = document.getElementById(id + '-kpis');
    var center = document.getElementById(id + '-center');
    var maxBox = document.getElementById(id + '-max');
    var tableBox = document.getElementById(id + '-table');
    if (!s || !s.result) {
      basis.textContent = opts.missing;
      [kpis, center, maxBox, tableBox].forEach(function (b) { b.textContent = ''; });
      return;
    }
    var lay = state.layout;
    var all = (s.result.layouts || {})[lay] || {};
    var f3 = (s.result.floor3plus || {})[lay] || {};
    var cap = s.cap || 170000;
    basis.textContent = opts.basis(s, lay);

    kpis.textContent = '';
    var t = all.total || {};
    var r = all.rent || {};
    kpis.appendChild(kpi('中央値', man(t.median), '家賃のみ ' + man(r.median)));
    kpis.appendChild(kpi('平均', man(t.mean), '家賃のみ ' + man(r.mean)));
    kpis.appendChild(kpi('最大値', man(t.max), '家賃のみ ' + man(r.max)));
    kpis.appendChild(kpi(man(cap) + '円以下', all.underCap != null ? all.underCap + '%' : '—', (t.n || 0) + '室のうち'));
    var note = el('p', 'kpi-note', '金額は管理費込み。' + (f3.total && f3.total.n ? '3階以上だけだと中央値' + man(f3.total.median) + '・平均' + man(f3.total.mean) + '（' + f3.total.n + '室）。' : '') +
      (t.p25 != null ? '真ん中半分の部屋は' + man(t.p25) + '〜' + man(t.p75) + '。' : ''));
    kpis.appendChild(note);

    var rows = [];
    Object.keys(s.result.stations || {}).forEach(function (st) {
      var c = s.result.stations[st][lay];
      if (!c) return;
      var tot = c.total || {};
      rows.push({ station: st, n: c.n, median: tot.median != null ? tot.median : c.totalMedian, mean: tot.mean != null ? tot.mean : c.totalMean, max: tot.max != null ? tot.max : null });
    });
    rows.sort(function (a, b) { return a.median - b.median; });
    dotPlot(center, rows);

    var hasMax = rows.some(function (r) { return r.max != null; });
    if (hasMax) {
      var mrows = rows.map(function (r) { return { station: r.station, value: r.max, sub: r.n + '室' }; })
        .sort(function (a, b) { return (a.value || 0) - (b.value || 0); });
      barChart(maxBox, mrows, 'mk-max', '駅ごとの家賃の最大値', '最大値');
    } else {
      maxBox.textContent = '';
      maxBox.appendChild(el('p', 'viz-empty', '駅ごとの最大値は、次に集計したときから出ます（いまは全体の最大値 ' + man(t.max) + ' だけ）。'));
    }

    table(tableBox, ['駅', '室数', '中央値', '平均', '最大値'],
      rows.map(function (r) { return [r.station, String(r.n), man(r.median), man(r.mean), man(r.max)]; })
        .concat([['全体', String(t.n || 0), man(t.median), man(t.mean), man(t.max)]]));
  }

  function renderSuumo() {
    renderSource('suumo', data.suumo, {
      missing: 'SUUMO の集計がまだありません。サーバーで python3 tools/suumo/suumo.py --stats を実行すると作られます。',
      basis: function (s, lay) {
        return H.dateText(s.fetchedAt) + 'に、候補駅から徒歩10分以内の' + lay + 'を全部数えました（家賃の上限・階の条件なし、同じ部屋の重複はまとめた）。駅は、物件からいちばん近い候補駅で分けています。';
      }
    });
  }

  function renderHomes() {
    renderSource('homes', data.homes, {
      missing: 'HOME\'S の集計が読み込めませんでした。',
      basis: function (s, lay) {
        return H.dateText(s.fetchedAt) + 'に、HOME\'S の一覧から候補駅の徒歩10分以内の' + lay + 'を全部書き出して数えました（家賃の上限・階の条件なし。同じ建物・階・広さ・家賃の部屋は1室にまとめた）。駅は、物件からいちばん近い候補駅で分けています。HOME\'S の一覧は1つの建物につき15件までしか出ないので、大きい新築マンションでは少し数え漏れがあります。';
      }
    });
    renderSoba();
  }

  /* HOME'S が駅ごとに公表している家賃相場（参考） */
  function renderSoba() {
    var box = document.getElementById('homes-soba');
    if (!box) return;
    var h = data.soba;
    if (!h || !h.stations) { box.textContent = ''; return; }
    var lay = state.layout;
    var rows = Object.keys(h.stations).map(function (st) {
      var v = h.stations[st];
      return { station: st, value: v[lay] != null ? v[lay] : null, asOf: v.asOf ? H.dateText(v.asOf).replace(/^\d+年/, '') : '' };
    });
    rows.sort(function (a, b) { return (a.value == null) - (b.value == null) || (a.value || 0) - (b.value || 0); });
    table(box, ['駅', '公表の相場（家賃のみ・平均）', '確認日'],
      rows.map(function (r) { return [r.station, man(r.value), r.asOf]; }));
  }

  /* ---------- 全体 ---------- */

  function render() {
    hideTip();
    renderSuumo();
    renderHomes();
  }

  Array.prototype.forEach.call(document.querySelectorAll('input[name="layout"]'), function (r) {
    r.addEventListener('change', function () {
      if (r.checked) {
        state.layout = r.value;
        render();
      }
    });
  });

  var resizeTimer = null;
  var lastWidth = window.innerWidth;
  window.addEventListener('resize', function () {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(render, 150);
  });
  document.addEventListener('scroll', hideTip, { passive: true });
  document.addEventListener('click', function (ev) {
    if (!ev.target.closest('.row')) hideTip();
  });

  Promise.all([
    H.fetchJSON('data/raw/suumo_rent_stats.json').catch(function () { return null; }),
    H.fetchJSON('data/raw/homes_rent_stats.json').catch(function () { return null; }),
    H.fetchJSON('data/raw/homes_rent_soba.json').catch(function () { return null; }),
    H.loadConditions().catch(function () { return null; })
  ]).then(function (res) {
    data.suumo = res[0];
    data.homes = res[1];
    data.soba = res[2];
    data.budget = res[3] && res[3].data ? res[3].data.budget : null;
    render();
  });
})();
