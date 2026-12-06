(function () {
  'use strict';

  var ORDER = ['rooms', 'bath', 'walk', 'super', 'floor', 'kitchen', 'budget'];
  var LABELS = { rooms: '個室', bath: '浴乾', walk: '駅近', super: '買物', floor: '高層', kitchen: '台所', budget: '予算' };
  var TILTS = [-7, 4, -3, 6, -5, 3, -6];
  var STATUS_TEXT = { ok: 'クリア', near: 'あと少し', unknown: '掲載に記載なし', ng: '条件外' };
  var GROUPS = [
    { key: 'clear', title: '全部クリア', seal: '済', desc: '譲れない条件をすべて満たしている部屋です。' },
    { key: 'one', title: 'あと1つ', seal: '1', desc: '1つだけ惜しいか、掲載で確認できないところがある部屋です。' },
    { key: 'more', title: 'あと2つ以上', seal: '2+', desc: '惜しいところや確認できないところが2つ以上ある部屋です。' },
    { key: 'ref', title: '参考：条件から外れる部屋', seal: '参', desc: '浴室乾燥機はあるものの、どこかが条件の外にある部屋です。' }
  ];
  var PRIVATE = { '洋': true, '和': true, 'S': true };
  var FAV_KEY = 'house-hunting:favorites';

  var data = null;
  var evaluated = [];
  var state = { station: 'all', sort: 'recommend', favOnly: false, favs: loadFavs() };

  var els = {
    lede: document.getElementById('lede'),
    rules: document.getElementById('legend-rules'),
    chips: document.getElementById('station-chips'),
    sort: document.getElementById('sort'),
    favFilter: document.getElementById('fav-filter'),
    jump: document.getElementById('jump'),
    list: document.getElementById('list'),
    excluded: document.getElementById('excluded-list'),
    footnote: document.getElementById('footnote')
  };

  /* ---------- 保存（この端末だけ） ---------- */

  function loadFavs() {
    try {
      var raw = window.localStorage.getItem(FAV_KEY);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch (e) {
      return new Set();
    }
  }

  function saveFavs() {
    try {
      window.localStorage.setItem(FAV_KEY, JSON.stringify(Array.from(state.favs)));
    } catch (e) { /* 保存できない環境では何もしない */ }
  }

  /* ---------- 書式 ---------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function jo(n) {
    return String(Math.round(n * 10) / 10);
  }

  function man1(yen) {
    return (Math.round(yen / 1000) / 10).toFixed(1);
  }

  function manExact(yen) {
    return String(Math.round(yen / 100) / 100);
  }

  function yenText(yen) {
    if (yen >= 10000 && yen % 1000 === 0) return manExact(yen) + '万円';
    return yen.toLocaleString('ja-JP') + '円';
  }

  function dateText(iso) {
    var p = iso.split('-');
    return Number(p[0]) + '年' + Number(p[1]) + '月' + (p[2] ? Number(p[2]) + '日' : '');
  }

  function ageYears(built) {
    var b = built.split('-').map(Number);
    var c = data.checkedAt.split('-').map(Number);
    return Math.floor(((c[0] * 12 + c[1]) - (b[0] * 12 + b[1])) / 12);
  }

  function walkFromMeters(m) {
    return Math.ceil(m / 80);
  }

  /* ---------- 判定 ---------- */

  function total(p) {
    return p.rent + (p.fee || 0);
  }

  function minWalk(p) {
    var w = (p.near || []).map(function (n) { return n.walk; });
    return w.length ? Math.min.apply(null, w) : null;
  }

  function nearestSupermarket(p) {
    var ms = (p.supermarkets || []).map(function (s) { return s.m; }).filter(function (m) { return m != null; });
    return ms.length ? Math.min.apply(null, ms) : null;
  }

  function privateRooms(p) {
    return (p.rooms || []).filter(function (r) { return PRIVATE[r.name]; })
      .map(function (r) { return r.jo; })
      .sort(function (a, b) { return b - a; });
  }

  function evaluate(p) {
    var c = data.criteria;
    var r = {};

    var priv = privateRooms(p);
    if (!p.rooms || !p.rooms.length) {
      r.rooms = { s: 'unknown', cap: '要確認' };
    } else if (priv.length < 2) {
      r.rooms = { s: 'ng', cap: '1室' };
    } else {
      var small = priv[1];
      r.rooms = { s: small >= c.rooms.ok ? 'ok' : small >= c.rooms.near ? 'near' : 'ng', cap: jo(small) + '帖' };
    }

    if (p.bathDryer === 'ok') r.bath = { s: 'ok', cap: 'あり' };
    else if (p.bathDryer === 'building') r.bath = { s: 'ok', cap: 'あり※' };
    else if (p.bathDryer === 'ng') r.bath = { s: 'ng', cap: 'なし' };
    else r.bath = { s: 'unknown', cap: '要確認' };

    var w = minWalk(p);
    r.walk = w == null
      ? { s: 'unknown', cap: '要確認' }
      : { s: w <= c.walk.ok ? 'ok' : w <= c.walk.near ? 'near' : 'ng', cap: w + '分' };

    var m = nearestSupermarket(p);
    r.super = m == null
      ? { s: 'unknown', cap: '要確認' }
      : { s: m <= c.supermarket.ok ? 'ok' : m <= c.supermarket.near ? 'near' : 'ng', cap: m + 'm' };

    r.floor = { s: p.floor >= c.floor.ok ? 'ok' : p.floor >= c.floor.near ? 'near' : 'ng', cap: p.floor + '階' };

    var b = p.kitchen ? p.kitchen.burners : null;
    r.kitchen = b == null
      ? { s: 'unknown', cap: '要確認' }
      : { s: b >= c.burners.ok ? 'ok' : 'ng', cap: b + '口' };

    var t = total(p);
    r.budget = { s: t <= c.budget.ok ? 'ok' : t <= c.budget.near ? 'near' : 'ng', cap: man1(t) + '万' };

    var counts = { ok: 0, near: 0, unknown: 0, ng: 0 };
    ORDER.forEach(function (k) { counts[r[k].s] += 1; });
    var misses = counts.near + counts.unknown;
    var group = counts.ng > 0 ? 'ref' : misses === 0 ? 'clear' : misses === 1 ? 'one' : 'more';

    return { p: p, checks: r, counts: counts, misses: misses, group: group, total: t, walk: w };
  }

  /* ---------- 並び替えと絞り込み ---------- */

  var SORTERS = {
    recommend: function (a, b) { return a.misses - b.misses || a.total - b.total; },
    price: function (a, b) { return a.total - b.total; },
    walk: function (a, b) { return (a.walk == null ? 99 : a.walk) - (b.walk == null ? 99 : b.walk) || a.total - b.total; },
    'new': function (a, b) { return b.p.built.localeCompare(a.p.built); },
    area: function (a, b) { return b.p.area - a.p.area; }
  };

  function matchesStation(e, station) {
    if (station === 'all') return true;
    return (e.p.near || []).some(function (n) { return n.station === station; });
  }

  function visibleItems() {
    return evaluated.filter(function (e) {
      if (!matchesStation(e, state.station)) return false;
      if (state.favOnly && !state.favs.has(e.p.id)) return false;
      return true;
    }).sort(SORTERS[state.sort] || SORTERS.recommend);
  }

  /* ---------- 描画 ---------- */

  function renderLegend() {
    var c = data.criteria;
    var rows = [
      ['個室', '2部屋とも' + c.rooms.ok + '帖以上（' + c.rooms.near + '帖台は△）'],
      ['浴乾', '浴室乾燥機あり（必須。記載のない部屋は一覧から外しています）'],
      ['駅近', '候補駅まで徒歩' + c.walk.ok + '分以内（' + c.walk.near + '分までは△）'],
      ['買物', 'スーパーまで' + c.supermarket.ok + 'm以内（' + c.supermarket.near + 'mまでは△）'],
      ['高層', c.floor.ok + '階以上（' + c.floor.near + '〜' + (c.floor.ok - 1) + '階は△）'],
      ['台所', 'コンロ' + c.burners.ok + '口以上'],
      ['予算', '管理費込みで月' + manExact(c.budget.ok) + '万円以内（' + manExact(c.budget.near) + '万円までは△）']
    ];
    els.rules.innerHTML = rows.map(function (r) {
      return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
    }).join('');
  }

  function renderLede() {
    var n = evaluated.length;
    var clear = evaluated.filter(function (e) { return e.group === 'clear'; }).length;
    var one = evaluated.filter(function (e) { return e.group === 'one'; }).length;
    els.lede.textContent = 'HOME\'S の掲載を1件ずつ確認しました（' + dateText(data.checkedAt) + '時点）。浴室乾燥機のある' + n +
      '件のうち、条件を全部満たすのは' + clear + '件、あと1つの部屋が' + one + '件です。';
  }

  function renderChips() {
    var all = ['all'].concat(data.stations);
    els.chips.innerHTML = all.map(function (s) {
      var count = evaluated.filter(function (e) { return matchesStation(e, s); }).length;
      var label = s === 'all' ? 'すべて' : s;
      var pressed = state.station === s;
      return '<button type="button" class="chip" data-station="' + esc(s) + '" aria-pressed="' + pressed + '"' +
        (count === 0 ? ' disabled' : '') + '>' + esc(label) + '<span class="n">' + count + '</span></button>';
    }).join('');
  }

  function stampsHtml(e) {
    return '<ul class="stamps" aria-label="条件の判定">' + ORDER.map(function (k, i) {
      var c = e.checks[k];
      var tilt = c.s === 'ok' ? TILTS[i] : 0;
      var sym = c.s === 'near' ? '△' : c.s === 'ng' ? '×' : '';
      var aria = LABELS[k] + '、' + STATUS_TEXT[c.s] + '、' + c.cap;
      return '<li class="stamp ' + c.s + '" style="--tilt:' + tilt + 'deg;--i:' + i + '" aria-label="' + esc(aria) + '">' +
        '<span class="stamp-ring" aria-hidden="true">' + LABELS[k] + '</span>' +
        '<span class="stamp-cap" aria-hidden="true">' + sym + esc(c.cap) + '</span></li>';
    }).join('') + '</ul>';
  }

  function planHtml(p) {
    if (!p.rooms || !p.rooms.length) return '';
    var c = data.criteria.rooms;
    var label = '間取りの内訳：' + p.rooms.map(function (r) { return r.name + jo(r.jo) + '帖'; }).join('、');
    var segs = p.rooms.map(function (r) {
      var cls = PRIVATE[r.name] ? 'priv ' + (r.jo >= c.ok ? 'ok' : r.jo >= c.near ? 'near' : 'ng') : 'common';
      return '<span class="seg ' + cls + '" style="flex-grow:' + r.jo + '">' + esc(r.name) + ' ' + jo(r.jo) + '</span>';
    }).join('');
    return '<div class="plan" role="img" aria-label="' + esc(label) + '">' + segs + '</div>' +
      '<p class="plan-note" aria-hidden="true">帖数の比率（枠ありが個室）</p>';
  }

  function supermarketHtml(p) {
    var list = (p.supermarkets || []).filter(function (s) { return s.m != null; });
    if (!list.length) return esc(p.supermarketNote || '掲載に記載なし');
    var lines = list.map(function (s) {
      var name = s.name || 'スーパー（店名の記載なし）';
      return esc(name) + ' ' + s.m + 'm（徒歩約' + walkFromMeters(s.m) + '分）';
    });
    return lines[0] + (lines.length > 1 ? '<span class="sub">' + lines.slice(1).join('<br>') + '</span>' : '') +
      (p.supermarketNote ? '<span class="sub">' + esc(p.supermarketNote) + '</span>' : '');
  }

  function stationHtml(p) {
    var near = (p.near || []).slice().sort(function (a, b) { return a.walk - b.walk; });
    var head = near.length
      ? near.map(function (n) { return esc(n.station) + '駅 徒歩' + n.walk + '分'; }).join('、')
      : '候補駅から徒歩10分超';
    var access = (p.access || []).map(esc).join('<br>');
    return head + (access ? '<span class="sub">' + access + '</span>' : '');
  }

  function factsHtml(e) {
    var p = e.p;
    var rows = [
      ['駅', stationHtml(p)],
      ['スーパー', supermarketHtml(p)],
      ['キッチン', esc(p.kitchen ? p.kitchen.text : '掲載に記載なし')],
      ['築年', dateText(p.built) + '（築' + ageYears(p.built) + '年）'],
      ['敷金／礼金', esc(p.deposit) + '／' + esc(p.keyMoney)]
    ];
    if (p.available) rows.push(['入居', esc(p.available)]);
    if (p.facing) rows.push(['窓の向き', esc(p.facing)]);
    if (p.features && p.features.length) rows.push(['設備', esc(p.features.join('、'))]);
    rows.push(['住所', esc(p.address)]);
    return '<details class="more"><summary>くわしく見る（駅・スーパー・設備など）</summary>' +
      '<dl class="facts">' + rows.map(function (r) {
        return '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>';
      }).join('') + '</dl></details>';
  }

  function whereHtml(p) {
    var near = (p.near || []).slice().sort(function (a, b) { return a.walk - b.walk; });
    if (!near.length) return '候補駅から徒歩10分超';
    return near.map(function (n) {
      return esc(n.station) + '駅 徒歩' + n.walk + '分' + (n.line ? '<span class="line">（' + esc(n.line) + '）</span>' : '');
    }).join('　');
  }

  function priceHtml(e) {
    var p = e.p;
    var c = data.criteria.budget;
    var over = e.total > c.ok
      ? '<span class="over">（予算を' + man1(e.total - c.ok) + '万円オーバー）</span>'
      : '';
    return '<p class="price"><span class="num">' + man1(e.total) + '</span><span class="unit">万円／月</span>' +
      '<span class="breakdown">賃料' + yenText(p.rent) + '＋管理費等' + yenText(p.fee || 0) + over + '</span></p>';
  }

  function mapUrl(p) {
    var q = p.nameNote ? p.address : p.address + ' ' + p.name;
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
  }

  function cardHtml(e, index) {
    var p = e.p;
    var fav = state.favs.has(p.id);
    var notes = (p.notes || []).slice();
    if (p.bathDryer === 'building' && !notes.some(function (n) { return n.indexOf('浴室乾燥') !== -1; })) {
      notes.unshift('浴室乾燥機は同じ建物の別の部屋の掲載で確認');
    }
    var extra = (p.links || []).map(function (l) {
      return '<a href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.label) + '（HOME\'S）</a>';
    }).join('');

    return '<article class="sheet g-' + e.group + '" id="p-' + esc(p.id) + '" style="--d:' + Math.min(index, 4) * 140 + 'ms">' +
      '<div class="sheet-head"><div>' +
        '<h3 class="bldg">' + esc(p.name) + (p.nameNote ? '<small>' + esc(p.nameNote) + '</small>' : '') + '</h3>' +
        '<p class="meta"><span>' + esc(p.unit) + '／' + p.floors + '階建</span><span>' + esc(p.layout) + ' ' + p.area + '㎡</span>' +
        '<span>築' + ageYears(p.built) + '年</span></p>' +
        '<p class="where">' + whereHtml(p) + '</p>' +
      '</div>' +
      '<button type="button" class="fav" data-id="' + esc(p.id) + '" aria-pressed="' + fav + '" aria-label="気になるに入れる">' + (fav ? '★' : '☆') + '</button>' +
      '</div>' +
      priceHtml(e) +
      stampsHtml(e) +
      planHtml(p) +
      factsHtml(e) +
      (notes.length ? '<ul class="notes">' + notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' : '') +
      '<div class="actions">' +
        '<a class="btn primary" href="' + esc(p.url) + '" target="_blank" rel="noopener">間取り図と写真を見る</a>' +
        '<a class="btn" href="' + mapUrl(p) + '" target="_blank" rel="noopener">地図で見る</a>' +
      '</div>' +
      (extra ? '<p class="extra-links">' + extra + '</p>' : '') +
      '<p class="checked">掲載元 ' + esc(data.source) + '／掲載の更新日 ' + dateText(p.listingUpdated) + '</p>' +
      '</article>';
  }

  function renderList() {
    var items = visibleItems();
    var html = '';
    var jump = [];
    var shown = 0;

    GROUPS.forEach(function (g) {
      var inGroup = items.filter(function (e) { return e.group === g.key; });
      if (!inGroup.length) return;
      jump.push('<a href="#g-' + g.key + '">' + esc(g.title.replace('参考：条件から外れる部屋', '参考')) + ' ' + inGroup.length + '件</a>');
      html += '<section class="group" id="g-' + g.key + '" aria-labelledby="h-' + g.key + '">' +
        '<div class="group-head"><span class="seal ' + g.key + '" aria-hidden="true">' + g.seal + '</span>' +
        '<h2 id="h-' + g.key + '">' + esc(g.title) + '<span class="count">' + inGroup.length + '件</span></h2></div>' +
        '<p class="group-desc">' + esc(g.desc) + '</p>' +
        inGroup.map(function (e) { return cardHtml(e, shown++); }).join('') +
        '</section>';
    });

    if (!items.length) {
      var reason = state.favOnly ? '「気になる」に入れた部屋がまだありません。☆を押すと、この端末に保存されます。' : 'この駅の近くで条件に合う部屋はありませんでした。';
      html = '<div class="empty"><p>' + esc(reason) + '</p><button type="button" data-reset="1">すべての部屋を表示する</button></div>';
    }

    els.list.innerHTML = html;
    els.jump.innerHTML = jump.join('');
  }

  function renderExcluded() {
    els.excluded.innerHTML = (data.excluded || []).map(function (x) {
      return '<li><a href="' + esc(x.url) + '" target="_blank" rel="noopener">' + esc(x.name) + '</a><br>' + esc(x.summary) + '</li>';
    }).join('');
  }

  function renderAll() {
    renderChips();
    renderList();
  }

  /* ---------- 操作 ---------- */

  els.chips.addEventListener('click', function (ev) {
    var btn = ev.target.closest('.chip');
    if (!btn || btn.disabled) return;
    state.station = btn.getAttribute('data-station');
    renderAll();
  });

  els.sort.addEventListener('change', function () {
    state.sort = els.sort.value;
    renderList();
  });

  els.favFilter.addEventListener('click', function () {
    state.favOnly = !state.favOnly;
    els.favFilter.setAttribute('aria-pressed', String(state.favOnly));
    renderList();
  });

  els.list.addEventListener('click', function (ev) {
    var fav = ev.target.closest('.fav');
    if (fav) {
      var id = fav.getAttribute('data-id');
      if (state.favs.has(id)) state.favs.delete(id); else state.favs.add(id);
      saveFavs();
      var on = state.favs.has(id);
      fav.setAttribute('aria-pressed', String(on));
      fav.textContent = on ? '★' : '☆';
      if (state.favOnly && !on) renderList();
      return;
    }
    if (ev.target.closest('[data-reset]')) {
      state.station = 'all';
      state.favOnly = false;
      els.favFilter.setAttribute('aria-pressed', 'false');
      renderAll();
    }
  });

  /* ---------- 読み込み ---------- */

  fetch('data/properties.json', { cache: 'no-cache' })
    .then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    })
    .then(function (json) {
      data = json;
      evaluated = data.properties.map(evaluate);
      document.body.classList.add('intro');
      renderLegend();
      renderLede();
      renderExcluded();
      renderAll();
      els.footnote.textContent = '掲載の確認日：' + dateText(data.checkedAt) + '。間取り図・写真・最新の空室は掲載元でご確認ください。';
      window.setTimeout(function () { document.body.classList.remove('intro'); }, 2600);
    })
    .catch(function () {
      els.lede.textContent = '物件データ（data/properties.json）を読み込めませんでした。通信状態を確認して、ページを再読み込みしてください。';
    });
})();
