/* 物件を見る：条件（conditions.json）で判定して一覧を描く */
(function () {
  'use strict';

  var H = window.HH;
  var esc = H.esc;
  var TILTS = [-7, 4, -3, 6, -5, 3, -6, 5];
  var LABELS = { budget: '予算' };
  Object.keys(H.CHECKS).forEach(function (k) { LABELS[k] = H.CHECKS[k].label; });
  var STATUS_TEXT = { ok: 'クリア', near: 'あと少し', unknown: '掲載に記載なし', ng: '条件外' };
  var GROUPS = [
    { key: 'clear', title: '全部クリア', seal: '済', desc: '譲れない条件をすべて満たしている部屋です。' },
    { key: 'one', title: 'あと1つ', seal: '1', desc: '1つだけ惜しいか、掲載で確認できないところがある部屋です。' },
    { key: 'more', title: 'あと2つ以上', seal: '2+', desc: '惜しいところや確認できないところが2つ以上ある部屋です。' },
    { key: 'ref', title: '参考：条件から外れる部屋', seal: '参', desc: '浴室乾燥機はあるものの、どこかが条件の外にある部屋です。' }
  ];

  var data = null;
  var cond = null;
  var evaluated = [];
  var state = { station: null, sort: 'recommend', favOnly: false, favs: new Set(H.readStore(H.KEYS.favs) || []) };

  var els = {
    banner: document.getElementById('banner'),
    lede: document.getElementById('lede'),
    rules: document.getElementById('legend-rules'),
    chips: document.getElementById('station-chips'),
    chipsWrap: document.getElementById('chips-wrap'),
    chipsMore: document.getElementById('chips-more'),
    areaHint: document.getElementById('area-hint'),
    sort: document.getElementById('sort'),
    favFilter: document.getElementById('fav-filter'),
    jump: document.getElementById('jump'),
    list: document.getElementById('list'),
    excluded: document.getElementById('excluded-list'),
    method: document.getElementById('method-search'),
    footnote: document.getElementById('footnote')
  };

  function saveFavs() {
    H.writeStore(H.KEYS.favs, Array.from(state.favs));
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
    var rows = (cond.mustHaves || []).map(function (m) {
      var desc = (m.checks || []).filter(function (k) { return H.CHECKS[k]; })
        .map(function (k) { return H.describeCheck(k, (cond.thresholds || {})[k], cond); });
      return [m.title, desc.length ? desc.join('／') : '自動判定なし（物件ページで確認）'];
    });
    rows.push(['予算', H.describeBudget(cond.budget)]);
    els.rules.innerHTML = rows.map(function (r) {
      return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
    }).join('');
  }

  function renderChips() {
    els.chips.innerHTML = H.candidateStations(cond).map(function (s) {
      var count = evaluated.filter(function (e) { return matchesStation(e, s); }).length;
      var label = s;
      return '<button type="button" class="chip" data-station="' + esc(s) + '" aria-pressed="' + (state.station === s) + '"' +
        (count === 0 ? ' disabled' : '') + '>' + esc(label) + '<span class="n">' + count + '</span></button>';
    }).join('');
    updateChipsOverflow();
  }

  /* 駅のボタンが横にはみ出しているときは、右端をぼかして「›」とひとことを出す */
  function updateChipsOverflow() {
    var c = els.chips;
    var more = c.scrollWidth - c.clientWidth - c.scrollLeft > 4;
    var overflow = c.scrollWidth - c.clientWidth > 4;
    els.chipsWrap.classList.toggle('has-more', more);
    els.chipsMore.hidden = !more;
    els.areaHint.hidden = !overflow;
  }

  function pickStation(requested) {
    var stations = H.candidateStations(cond);
    if (requested && stations.indexOf(requested) !== -1) return requested;
    var withRooms = stations.filter(function (s) {
      return evaluated.some(function (e) { return matchesStation(e, s); });
    });
    return withRooms[0] || stations[0] || null;
  }

  function rememberStation() {
    try {
      var url = new URL(location.href);
      url.searchParams.set('station', state.station);
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (e) { /* 古いブラウザでは URL に残さない */ }
  }

  function scrollChipIntoView() {
    var on = els.chips.querySelector('.chip[aria-pressed="true"]');
    if (!on) return;
    var c = els.chips;
    var left = on.offsetLeft - c.offsetLeft;
    if (left < c.scrollLeft || left + on.offsetWidth > c.scrollLeft + c.clientWidth) {
      c.scrollLeft = Math.max(0, left - 12);
    }
    updateChipsOverflow();
  }

  function stampsHtml(e) {
    return '<ul class="stamps" style="--cols:' + e.keys.length + '" aria-label="条件の判定">' + e.keys.map(function (k, i) {
      var c = e.checks[k];
      var tilt = c.s === 'ok' ? TILTS[i % TILTS.length] : 0;
      var sym = c.s === 'near' ? '△' : c.s === 'ng' ? '×' : '';
      var aria = LABELS[k] + '、' + STATUS_TEXT[c.s] + '、' + c.cap;
      return '<li class="stamp ' + c.s + '" style="--tilt:' + tilt + 'deg;--i:' + i + '" aria-label="' + esc(aria) + '">' +
        '<span class="stamp-ring" aria-hidden="true">' + LABELS[k] + '</span>' +
        '<span class="stamp-cap" aria-hidden="true">' + sym + esc(c.cap) + '</span></li>';
    }).join('') + '</ul>';
  }

  function planHtml(p) {
    if (!p.rooms || !p.rooms.length) return '';
    var t = (cond.thresholds || {}).rooms || { ok: 4.5, near: 4 };
    var label = '間取りの内訳：' + p.rooms.map(function (r) { return r.name + H.jo(r.jo) + '帖'; }).join('、');
    var segs = p.rooms.map(function (r) {
      var cls = H.PRIVATE_ROOMS[r.name]
        ? 'priv ' + (r.jo >= t.ok ? 'ok' : (t.near != null && r.jo >= t.near) ? 'near' : 'ng')
        : 'common';
      return '<span class="seg ' + cls + '" style="flex-grow:' + r.jo + '">' + esc(r.name) + ' ' + H.jo(r.jo) + '</span>';
    }).join('');
    return '<div class="plan" role="img" aria-label="' + esc(label) + '">' + segs + '</div>' +
      '<p class="plan-note" aria-hidden="true">帖数の比率（枠ありが個室）</p>';
  }

  function supermarketHtml(p) {
    var list = (p.supermarkets || []).filter(function (s) { return s.m != null; });
    if (!list.length) return esc(p.supermarketNote || '掲載に記載なし');
    var lines = list.map(function (s) {
      return esc(s.name || 'スーパー（店名の記載なし）') + ' ' + s.m + 'm（徒歩約' + H.walkFromMeters(s.m) + '分' +
        (s.extra ? '・丁目の中心からの目安' : s.map ? '・地図データ（© OpenStreetMap）で丁目の中心から測った目安' : '') + '）';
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

  function whereHtml(p) {
    var near = (p.near || []).slice().sort(function (a, b) { return a.walk - b.walk; });
    if (!near.length) return '候補駅から徒歩10分超';
    return near.map(function (n) {
      return esc(n.station) + '駅 徒歩' + n.walk + '分' + (n.line ? '<span class="line">（' + esc(n.line) + '）</span>' : '');
    }).join('　');
  }

  /* ---------- 初期費用の目安（計算は core.js の initialCost） ---------- */

  function manText(yen) {
    var s = H.man1(yen);
    return (s.slice(-2) === '.0' ? s.slice(0, -2) : s) + '万円';
  }

  function roughMan(yen) {
    return '約' + Math.round(yen / 10000) + '万円';
  }

  /* 敷金・礼金：「敷金なし」「礼金30万円（2ヶ月）」「礼金41万円」 */
  function depositText(i) {
    if (i.yen == null) return i.name + '（' + (i.text || '掲載に記載なし') + '）';
    if (i.yen === 0) return i.name + 'なし';
    return i.name + manText(i.yen) + (/月/.test(String(i.text || '')) ? '（' + i.text + '）' : '');
  }

  function initialHtml(e) {
    var c = e.initial;
    var terms = c.listed.slice(0, 2).map(function (i) {
      if (i.yen == null) return i.name + '要確認';
      return i.name + (i.yen === 0 ? 'なし' : i.text);
    }).join('・');
    return '<p class="initial"><span class="label">初期費用の目安</span><strong>' + roughMan(c.total) + '</strong>' +
      '<span class="terms">' + esc(terms) + '</span></p>';
  }

  /* 項目の途中で折り返さないように1項目ずつ包む */
  function itemsHtml(list) {
    return list.map(function (t) { return '<span class="item">' + esc(t) + '</span>'; }).join('・');
  }

  function initialFactsHtml(e) {
    var c = e.initial;
    var listed = c.listed.map(function (i, n) {
      return n < 2 ? depositText(i) : i.name + manText(i.yen) + '（1ヶ月分）';
    });
    var guessed = c.guessed.map(function (i) { return i.name + manText(i.yen); });
    return roughMan(c.total) + '（目安）' +
      '<span class="sub">掲載の額：' + itemsHtml(listed) + '</span>' +
      '<span class="sub">よくある額で見積もり：' + itemsHtml(guessed) + '</span>' +
      (c.unknown.length ? '<span class="sub">' + esc(c.unknown.join('・')) + 'は掲載から読めなかったので入れていません</span>' : '');
  }

  function factsHtml(e) {
    var p = e.p;
    var rows = [
      ['駅', stationHtml(p)],
      ['スーパー', supermarketHtml(p)],
      ['キッチン', esc(p.kitchen ? p.kitchen.text : '掲載に記載なし')],
      ['築年', H.dateText(p.built) + '（築' + H.ageYears(p.built, data.checkedAt) + '年）'],
      ['初期費用', initialFactsHtml(e)]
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

  function priceHtml(e) {
    var p = e.p;
    var b = cond.budget || {};
    var over = b.limit && e.total > b.limit
      ? '<span class="over">予算を' + H.man1(e.total - b.limit) + '万円オーバー</span>'
      : '';
    return '<p class="price"><span class="num">' + H.man1(e.total) + '</span><span class="unit">万円／月</span>' +
      '<span class="breakdown">賃料' + H.yenText(p.rent) + '＋管理費等' + H.yenText(p.fee || 0) +
      (b.includesFee === false ? '（予算は賃料だけで判定）' : '') + over + '</span></p>';
  }

  /* 掲載元（URL で見分ける） */
  function sourceOf(url) {
    if (/suumo\.jp/.test(url || '')) return { key: 'suumo', label: 'SUUMO' };
    if (/homes\.co\.jp/.test(url || '')) return { key: 'homes', label: 'LIFULL HOME\'S' };
    return { key: '', label: data.source || '' };
  }

  function sourceBadge(url, short) {
    var s = sourceOf(url);
    if (!s.label) return '';
    var label = short && s.key === 'homes' ? 'HOME\'S' : s.label;
    return '<span class="src' + (s.key ? ' src-' + s.key : '') + '">' + esc(label) + '</span>';
  }

  function cardHtml(e, index) {
    var p = e.p;
    var fav = state.favs.has(p.id);
    var notes = (p.notes || []).slice();
    if (p._override) notes.unshift('手入力で直した情報あり');
    var memo = p.memo ? '<p class="memo"><span>メモ</span>' + esc(p.memo).replace(/\n/g, '<br>') + '</p>' : '';
    if (p.bathDryer === 'building' && !notes.some(function (n) { return n.indexOf('浴室乾燥') !== -1; })) {
      notes.unshift('浴室乾燥機は同じ建物の別の部屋の掲載で確認');
    }
    var extra = (p.links || []).map(function (l) {
      return '<a href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.label) + '（' + esc(sourceOf(l.url).key === 'suumo' ? 'SUUMO' : 'HOME\'S') + '）</a>';
    }).join('');

    return '<article class="sheet g-' + e.group + '" id="p-' + esc(p.id) + '" style="--d:' + Math.min(index, 4) * 140 + 'ms">' +
      '<div class="sheet-head"><div>' +
        (p._manual ? '<span class="src src-manual">手入力</span>' : sourceBadge(p.url)) +
        (p.status ? ' <span class="status' + (p.status === '見送り' ? ' off' : '') + '">' + esc(p.status) + '</span>' : '') +
        '<h3 class="bldg">' + esc(p.name) + (p.nameNote ? '<small>' + esc(p.nameNote) + '</small>' : '') + '</h3>' +
        '<p class="meta"><span>' + esc(p.unit) + '／' + p.floors + '階建</span><span>' + esc(p.layout) + ' ' + p.area + '㎡</span>' +
        '<span>築' + H.ageYears(p.built, data.checkedAt) + '年</span></p>' +
        '<p class="where">' + whereHtml(p) + '</p>' +
      '</div>' +
      '<button type="button" class="fav" data-id="' + esc(p.id) + '" aria-pressed="' + fav + '" aria-label="気になるに入れる">' + (fav ? '★' : '☆') + '</button>' +
      '</div>' +
      priceHtml(e) +
      initialHtml(e) +
      stampsHtml(e) +
      planHtml(p) +
      (notes.length ? '<ul class="notes">' + notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' : '') +
      memo +
      factsHtml(e) +
      '<div class="actions">' +
        (p.url ? '<a class="btn primary" href="' + esc(p.url) + '" target="_blank" rel="noopener">間取り図と写真を見る</a>' : '') +
        '<a class="btn" href="map.html?id=' + encodeURIComponent(p.id) + '">地図で見る</a>' +
      '</div>' +
      (extra ? '<p class="extra-links">' + extra + '</p>' : '') +
      '<p class="checked"><span>' + (p._manual ? '手入力の物件' : esc(sourceOf(p.url).label) + ' の掲載の更新日 ' + H.dateText(p.listingUpdated)) + '</span>' +
        '<a class="edit-link" href="edit.html?id=' + encodeURIComponent(p.id) + '">情報を直す・メモ</a></p>' +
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
      jump.push('<a href="#g-' + g.key + '">' + esc(g.key === 'ref' ? '参考' : g.title) + ' ' + inGroup.length + '件</a>');
      html += '<section class="group" id="g-' + g.key + '" aria-labelledby="h-' + g.key + '">' +
        '<div class="group-head"><span class="seal ' + g.key + '" aria-hidden="true">' + g.seal + '</span>' +
        '<h2 id="h-' + g.key + '">' + esc(g.title) + '<span class="count">' + inGroup.length + '件</span></h2></div>' +
        '<p class="group-desc">' + esc(g.desc) + '</p>' +
        inGroup.map(function (e) { return cardHtml(e, shown++); }).join('') +
        '</section>';
    });

    if (!items.length) {
      var reason = state.favOnly
        ? '「気になる」に入れた部屋がまだありません。☆を押すと、この端末に保存されます。'
        : 'この条件に合う部屋はありませんでした。';
      html = '<div class="empty"><p>' + esc(reason) + '</p>' + (state.favOnly ? '<button type="button" data-reset="1">この駅の部屋をすべて表示する</button>' : '') + '</div>';
    }

    els.list.innerHTML = html;
    els.jump.innerHTML = jump.join('');
  }

  function renderExcluded() {
    els.excluded.innerHTML = (data.excluded || []).map(function (x) {
      return '<li>' + sourceBadge(x.url, true) + ' <a href="' + esc(x.url) + '" target="_blank" rel="noopener">' + esc(x.name) + '</a><br>' + esc((x.summary || '').replace(/／(SUUMO|LIFULL HOME'S)$/, '')) + '</li>';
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
    var s = btn.getAttribute('data-station');
    if (s === state.station) return;
    state.station = s;
    rememberStation();
    renderAll();
    scrollChipIntoView();
  });

  els.chips.addEventListener('scroll', updateChipsOverflow, { passive: true });
  window.addEventListener('resize', updateChipsOverflow);
  els.chipsMore.addEventListener('click', function () {
    els.chips.scrollBy({ left: els.chips.clientWidth * 0.7, behavior: 'smooth' });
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
      state.favOnly = false;
      els.favFilter.setAttribute('aria-pressed', 'false');
      renderAll();
    }
  });

  /* ---------- 読み込み ---------- */

  Promise.all([H.fetchJSON('data/properties.json'), H.loadConditions(), H.loadManual()])
    .then(function (res) {
      data = H.applyManual(res[0], res[2]);
      data.properties = H.dedupeProperties(data.properties);
      data.excluded = H.dedupeExcluded(data.excluded, data.properties);
      cond = res[1].data;
      els.banner.innerHTML = H.conditionBanner(res[1].source);
      evaluated = data.properties
        .filter(function (p) { return H.propertyVisible(p, cond); })
        .map(function (p) {
          var e = H.evaluate(p, cond);
          e.initial = H.initialCost(p);
          return e;
        });
      document.body.classList.add('intro');
      renderLegend();
      els.lede.textContent = '';
      els.lede.hidden = true;
      renderExcluded();
      state.station = pickStation(new URLSearchParams(location.search).get('station'));
      if (state.station) rememberStation();
      renderAll();
      scrollChipIntoView();
      if (data.searchedWith) els.method.textContent = H.dateText(data.checkedAt) + '、' + (data.source || 'LIFULL HOME\'S') + ' で' + data.searchedWith + 'しています。';
      els.footnote.textContent = '掲載の確認日：' + H.dateText(data.checkedAt) + '。間取り図・写真・最新の空室は掲載元で確認してください。';
      window.setTimeout(function () { document.body.classList.remove('intro'); }, 2600);
    })
    .catch(function () {
      els.lede.textContent = '物件データを読み込めませんでした。通信状態を確認して、ページを再読み込みしてください。';
    });
})();
