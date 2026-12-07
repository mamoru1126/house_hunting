/* 物件の情報を直す・足す（data/manual.json に保存） */
(function () {
  'use strict';
  var H = window.HH;
  var esc = H.esc;
  var NEW = '__new__';

  var els = {
    lede: document.getElementById('lede'),
    pick: document.getElementById('pick'),
    form: document.getElementById('form'),
    basic: document.getElementById('sec-basic'),
    tokenSec: document.getElementById('sec-token'),
    token: document.getElementById('token'),
    remember: document.getElementById('token-remember'),
    hint: document.getElementById('listed-hint'),
    save: document.getElementById('save'),
    remove: document.getElementById('remove'),
    back: document.getElementById('back-link'),
    toast: document.getElementById('toast')
  };
  var f = els.form.elements;

  var raw = {};        // 掲載の情報（手入力を重ねる前）
  var shown = [];      // 一覧に出ている物件（手入力を重ねたあと）
  var manual = { overrides: {}, added: [] };
  var cond = null;
  var current = null;  // { kind: 'prop' | 'added' | 'new', id }
  var sessionToken = null;
  var toastTimer = null;

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { els.toast.classList.remove('show'); }, 5000);
  }

  function storedToken() {
    return sessionToken || H.readStore(H.KEYS.token);
  }

  function numOrNull(v) {
    if (v === '' || v == null) return null;
    var n = Number(String(v).normalize('NFKC'));
    return isFinite(n) ? n : null;
  }

  function findAdded(id) {
    return (manual.added || []).filter(function (p) { return p.id === id; })[0] || null;
  }

  /* ---------- 物件の選択 ---------- */

  function renderPick() {
    var stations = H.candidateStations(cond);
    var groups = {};
    shown.forEach(function (p) {
      var st = ((p.near || []).filter(function (n) { return stations.indexOf(n.station) !== -1; })[0] || (p.near || [])[0] || {}).station || 'そのほか';
      (groups[st] = groups[st] || []).push(p);
    });
    var order = stations.filter(function (s) { return groups[s]; }).concat(Object.keys(groups).filter(function (s) { return stations.indexOf(s) === -1; }));
    els.pick.innerHTML = '<option value="">選んでください</option>' +
      '<option value="' + NEW + '">＋ 掲載にない物件を追加する</option>' +
      order.map(function (st) {
        return '<optgroup label="' + esc(st) + '">' + groups[st].map(function (p) {
          var mark = p._manual ? '（手入力）' : (manual.overrides || {})[p.id] ? '（直しあり）' : '';
          return '<option value="' + esc(p.id) + '">' + esc(p.name + ' ' + p.unit + '／' + p.layout + ' ' + p.area + '㎡' + mark) + '</option>';
        }).join('') + '</optgroup>';
      }).join('');
  }

  function setRadio(name, value) {
    Array.prototype.forEach.call(els.form.querySelectorAll('input[name="' + name + '"]'), function (r) {
      r.checked = r.value === (value || '');
    });
  }

  function radioValue(name) {
    var r = els.form.querySelector('input[name="' + name + '"]:checked');
    return r ? r.value : '';
  }

  function fillCommon(o) {
    f.status.value = o.status || '';
    f.memo.value = o.memo || '';
    setRadio('bath', o.bathDryer || '');
    f.rooms.value = H.roomsText(o.rooms);
    f.burners.value = o.burners != null ? o.burners : ((o.kitchen && o.kitchen.burners) || '');
    var s = (o.supermarkets || [])[0] || {};
    f.superName.value = s.name || '';
    f.superM.value = s.m != null ? s.m : '';
  }

  function listedHint(p) {
    if (!p) return '空欄のところは入れなくても大丈夫です。';
    var s = (p.supermarkets || []).filter(function (x) { return x.m != null; })[0];
    var parts = [
      '浴室乾燥機 ' + (p.bathDryer === 'ok' ? 'あり' : p.bathDryer === 'none' ? 'なし' : p.bathDryer === 'building' ? '同じ建物の別の部屋であり' : '記載なし'),
      '各部屋 ' + (H.roomsText(p.rooms) || '記載なし'),
      'コンロ ' + ((p.kitchen && p.kitchen.burners) ? p.kitchen.burners + '口' : '記載なし'),
      'スーパー ' + (s ? (s.name || '店名なし') + ' ' + s.m + 'm' : '記載なし')
    ];
    return '掲載の情報：' + parts.join('／') + '。空欄のところは掲載の情報を使います。';
  }

  function select(id) {
    els.form.hidden = !id;
    if (!id) {
      current = null;
      return;
    }
    els.form.reset();
    els.tokenSec.hidden = !!storedToken();
    if (id === NEW) {
      current = { kind: 'new', id: null };
      els.basic.hidden = false;
      els.remove.hidden = true;
      fillCommon({});
      els.hint.textContent = listedHint(null);
      els.back.href = 'properties.html';
      return;
    }
    var added = findAdded(id);
    if (added) {
      current = { kind: 'added', id: id };
      els.basic.hidden = false;
      els.remove.hidden = false;
      els.remove.textContent = 'この物件を消す';
      fillBasic(added);
      fillCommon(added);
      els.hint.textContent = listedHint(null);
    } else {
      current = { kind: 'prop', id: id };
      els.basic.hidden = true;
      var o = (manual.overrides || {})[id];
      els.remove.hidden = !o;
      els.remove.textContent = '手入力の内容を消す';
      fillCommon(o || {});
      els.hint.textContent = listedHint(raw[id]);
    }
    var p = shown.filter(function (x) { return x.id === id; })[0];
    if (p && p.near && p.near[0]) els.back.href = 'properties.html?station=' + encodeURIComponent(p.near[0].station) + '#p-' + encodeURIComponent(id);
  }

  /* ---------- 掲載にない物件 ---------- */

  function fillStationsAndLayouts() {
    f.station.innerHTML = H.candidateStations(cond).map(function (s) { return '<option>' + esc(s) + '</option>'; }).join('');
    f.layout.innerHTML = H.LAYOUT_CHOICES.map(function (l) { return '<option>' + esc(l) + '</option>'; }).join('');
    f.status.innerHTML = '<option value="">（なし）</option>' + H.STATUSES.map(function (s) { return '<option>' + esc(s) + '</option>'; }).join('');
  }

  function fillBasic(p) {
    var n = (p.near || [])[0] || {};
    f.name.value = p.name || '';
    f.url.value = p.url || '';
    f.station.value = n.station || '';
    f.walk.value = n.walk || '';
    f.line.value = n.line || '';
    f.address.value = p.address || '';
    f.rent.value = p.rent || '';
    f.fee.value = p.fee || '';
    f.layout.value = p.layout || '';
    f.area.value = p.area || '';
    f.floor.value = p.floor || '';
    f.floors.value = p.floors || '';
    f.built.value = p.built || '';
    f.money.value = [p.deposit, p.keyMoney].filter(Boolean).join('／');
  }

  function basicFrom(old) {
    var problems = [];
    var need = function (v, label) { if (v === null || v === '') problems.push(label); return v; };
    var name = need(f.name.value.trim(), '物件名');
    var walk = need(numOrNull(f.walk.value), '徒歩');
    var address = need(f.address.value.trim(), '住所');
    var rent = need(numOrNull(f.rent.value), '家賃');
    var area = need(numOrNull(f.area.value), '広さ');
    var floor = need(numOrNull(f.floor.value), '階');
    if (problems.length) return { problems: problems };
    var money = f.money.value.split(/[／/]/);
    var p = H.clone(old || {});
    p.id = (old && old.id) || 'manual-' + H.nowIso().replace(/[^0-9]/g, '').slice(0, 14);
    p.name = name;
    p.unit = floor + '階';
    p.address = address;
    p.near = [{ station: f.station.value, walk: walk, line: f.line.value.trim() }];
    p.access = [(p.near[0].line ? p.near[0].line + ' ' : '') + p.near[0].station + '駅 徒歩' + walk + '分'];
    p.rent = rent;
    p.fee = numOrNull(f.fee.value) || 0;
    p.deposit = (money[0] || '').trim() || '記載なし';
    p.keyMoney = (money[1] || '').trim() || '記載なし';
    p.layout = f.layout.value;
    p.area = area;
    p.floor = floor;
    p.floors = numOrNull(f.floors.value) || floor;
    p.built = f.built.value || '';
    p.url = f.url.value.trim();
    p.features = p.features || [];
    p.available = p.available || '記載なし';
    p.listingUpdated = H.nowIso().slice(0, 10);
    p.notes = p.notes || [];
    return { data: p, problems: [] };
  }

  /* ---------- 入力をまとめる ---------- */

  function commonFrom() {
    var o = {};
    var problems = [];
    if (f.status.value) o.status = f.status.value;
    if (f.memo.value.trim()) o.memo = f.memo.value.trim();
    var bath = radioValue('bath');
    if (bath) o.bathDryer = bath;
    if (f.rooms.value.trim()) {
      var rooms = H.parseRoomsText(f.rooms.value);
      if (!rooms.length) problems.push('各部屋の広さ（「LDK12 洋6」の形）');
      else o.rooms = rooms;
    }
    var b = numOrNull(f.burners.value);
    if (b) o.burners = b;
    var sn = f.superName.value.trim();
    var sm = numOrNull(f.superM.value);
    if (sn || sm != null) o.supermarkets = [{ name: sn || null, m: sm }];
    return { data: o, problems: problems };
  }

  /* ---------- 保存 ---------- */

  function blank(m) {
    m = m || {};
    m.note = m.note || '物件の手入力。overrides＝掲載の物件への上書き（id ごと）、added＝掲載にない物件。毎朝の自動更新はこのファイルに触らない';
    m.overrides = m.overrides || {};
    m.added = m.added || [];
    return m;
  }

  function writeToGitHub(change, message, token, remember) {
    els.save.disabled = true;
    els.remove.disabled = true;
    toast('GitHub に保存しています…');
    return H.updateGitHubJSON(H.REPO.manualPath, token, function (m) { return change(blank(m)); }, message)
      .then(function (next) {
        if (remember) H.writeStore(H.KEYS.token, token);
        else sessionToken = token;
        H.writeStore(H.KEYS.manualPending, { at: Date.now(), data: next });
        manual = next;
        return next;
      })
      .catch(function (err) {
        if (err && err.status === 401) {
          H.removeStore(H.KEYS.token);
          sessionToken = null;
          els.tokenSec.hidden = false;
        }
        toast(H.ghMessage(err));
        throw err;
      })
      .finally(function () {
        els.save.disabled = false;
        els.remove.disabled = false;
      });
  }

  function tokenOrAsk() {
    var t = els.token.value.trim() || storedToken();
    if (!t) {
      els.tokenSec.hidden = false;
      toast('GitHub のトークンを貼ってください。');
      els.token.focus();
      return null;
    }
    return t;
  }

  function refresh(selectId) {
    return Promise.all([H.fetchJSON('data/properties.json')]).then(function (res) {
      build(res[0]);
      renderPick();
      els.pick.value = selectId || '';
      select(selectId || '');
    });
  }

  els.form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (!current) return;
    var common = commonFrom();
    var basic = current.kind === 'prop' ? { problems: [] } : basicFrom(current.kind === 'added' ? findAdded(current.id) : null);
    var problems = (basic.problems || []).concat(common.problems);
    if (problems.length) {
      toast(problems.join('、') + 'を入れてください。');
      return;
    }
    var token = tokenOrAsk();
    if (!token) return;
    var id, change, message;
    if (current.kind === 'prop') {
      id = current.id;
      var o = common.data;
      var empty = !Object.keys(o).length;
      change = function (m) {
        if (empty) delete m.overrides[id];
        else m.overrides[id] = Object.assign(o, { updatedAt: H.nowIso() });
        return m;
      };
      message = '物件の情報を手入力で更新：' + (raw[id] ? raw[id].name + ' ' + raw[id].unit : id);
    } else {
      var p = basic.data;
      ['status', 'memo', 'bathDryer', 'rooms', 'supermarkets'].forEach(function (k) { delete p[k]; });
      Object.assign(p, common.data);
      p.kitchen = { burners: common.data.burners || null, text: '' };
      delete p.burners;
      p.updatedAt = H.nowIso();
      id = p.id;
      change = function (m) {
        m.added = m.added.filter(function (x) { return x.id !== id; }).concat([p]);
        return m;
      };
      message = (current.kind === 'new' ? '掲載にない物件を手入力で追加：' : '手入力の物件を更新：') + p.name + ' ' + p.unit;
    }
    writeToGitHub(change, message, token, els.remember.checked).then(function () {
      toast('保存しました。物件の一覧にはすぐ出ます（ほかの端末は1〜2分後）。');
      return refresh(id);
    }, function () {});
  });

  els.remove.addEventListener('click', function () {
    if (!current || current.kind === 'new') return;
    var isAdded = current.kind === 'added';
    if (!window.confirm(isAdded ? 'この物件を消しますか？' : 'この物件の手入力の内容（状況・メモ・直した情報）を消しますか？')) return;
    var token = tokenOrAsk();
    if (!token) return;
    var id = current.id;
    writeToGitHub(function (m) {
      if (isAdded) m.added = m.added.filter(function (x) { return x.id !== id; });
      else delete m.overrides[id];
      return m;
    }, isAdded ? '手入力の物件を削除：' + id : '手入力の内容を削除：' + id, token, els.remember.checked).then(function () {
      toast('消しました。');
      return refresh(isAdded ? '' : id);
    }, function () {});
  });

  els.pick.addEventListener('change', function () {
    select(els.pick.value);
    var u = new URL(location.href);
    if (els.pick.value && els.pick.value !== NEW) u.searchParams.set('id', els.pick.value); else u.searchParams.delete('id');
    history.replaceState(null, '', u);
  });

  /* ---------- 読み込み ---------- */

  function build(propsData) {
    raw = {};
    (propsData.properties || []).forEach(function (p) { raw[p.id] = H.clone(p); });
    var applied = H.applyManual(H.clone(propsData), manual);
    shown = H.dedupeProperties(applied.properties);
  }

  Promise.all([H.fetchJSON('data/properties.json'), H.loadManual(), H.loadConditions()])
    .then(function (res) {
      manual = blank(res[1]);
      cond = res[2].data;
      build(res[0]);
      fillStationsAndLayouts();
      renderPick();
      var id = new URLSearchParams(location.search).get('id') || '';
      if (id && !shown.some(function (p) { return p.id === id; })) id = '';
      els.pick.value = id;
      select(id);
      els.lede.textContent = '内見の状況やメモ、掲載にない情報（浴室乾燥機・各部屋の広さなど）を入れると、物件の一覧と判定に反映されます。';
    })
    .catch(function () {
      els.lede.textContent = '物件を読み込めませんでした。通信状態を確認して、ページを再読み込みしてください。';
    });
})();
