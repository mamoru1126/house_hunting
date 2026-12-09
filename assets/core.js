/* 共通：データの読み込み・条件の判定・書式（各ページから window.HH で使う） */
(function (global) {
  'use strict';

  var REPO = {
    owner: 'mamoru1126',
    name: 'house_hunting',
    branch: 'master',
    conditionsPath: 'data/conditions.json',
    manualPath: 'data/manual.json'
  };

  var KEYS = {
    favs: 'house-hunting:favorites',
    local: 'house-hunting:conditions-local',
    pending: 'house-hunting:conditions-pending',
    token: 'house-hunting:github-token',
    manualPending: 'house-hunting:manual-pending'
  };

  /* 物件データで自動判定できる項目 */
  var CHECKS = {
    rooms: { label: '個室', name: '個室の広さ', better: 'high', unit: '帖', step: 0.1 },
    bath: { label: '浴乾', name: '浴室乾燥機', fixed: true },
    walk: { label: '駅近', name: '駅までの徒歩', better: 'low', unit: '分', step: 1 },
    super: { label: '買物', name: 'スーパーまでの距離', better: 'low', unit: 'm', step: 10 },
    floor: { label: '高層', name: '部屋の階', better: 'high', unit: '階', step: 1 },
    kitchen: { label: '台所', name: 'コンロの口数', better: 'high', unit: '口', step: 1, noNear: true }
  };
  var CHECK_ORDER = ['rooms', 'bath', 'walk', 'super', 'floor', 'kitchen'];
  var PRIVATE_ROOMS = { '洋': true, '和': true, 'S': true };
  var LAYOUT_CHOICES = ['1LDK', '2K', '2DK', '2LDK', '3K', '3DK', '3LDK', '4LDK'];

  /* ---------- 保存（この端末） ---------- */

  function readStore(key, session) {
    try {
      var raw = (session ? global.sessionStorage : global.localStorage).getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeStore(key, value, session) {
    try {
      (session ? global.sessionStorage : global.localStorage).setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function removeStore(key, session) {
    try {
      (session ? global.sessionStorage : global.localStorage).removeItem(key);
    } catch (e) { /* 何もしない */ }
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
    return Number(yen).toLocaleString('ja-JP') + '円';
  }

  function dateText(iso) {
    if (!iso) return '';
    var d = String(iso).slice(0, 10).split('-');
    return Number(d[0]) + '年' + Number(d[1]) + '月' + (d[2] ? Number(d[2]) + '日' : '');
  }

  function dateTimeText(iso) {
    if (!iso) return '';
    var t = String(iso).slice(11, 16);
    return dateText(iso) + (t ? ' ' + t : '');
  }

  function ageYears(built, at) {
    var b = built.split('-').map(Number);
    var c = String(at).slice(0, 7).split('-').map(Number);
    return Math.floor(((c[0] * 12 + c[1]) - (b[0] * 12 + b[1])) / 12);
  }

  function walkFromMeters(m) {
    return Math.ceil(m / 80);
  }

  function nowIso() {
    var d = new Date();
    var pad = function (n) { return String(Math.floor(Math.abs(n))).padStart(2, '0'); };
    var tz = -d.getTimezoneOffset();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) +
      (tz >= 0 ? '+' : '-') + pad(tz / 60) + ':' + pad(tz % 60);
  }

  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }

  /* ---------- 読み込み ---------- */

  function fetchJSON(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (res) {
      if (!res.ok) throw new Error(url + ' HTTP ' + res.status);
      return res.json();
    });
  }

  function time(iso) {
    var t = Date.parse(iso || '');
    return isNaN(t) ? 0 : t;
  }

  /* 条件は「この端末だけの条件」→「保存直後で反映待ち」→「GitHub の内容」の順に使う */
  function loadConditions() {
    return fetchJSON(REPO.conditionsPath).then(function (remote) {
      var local = readStore(KEYS.local);
      if (local && local.data) return { data: local.data, source: 'local', remote: remote };
      var pending = readStore(KEYS.pending);
      if (pending && pending.data && time(pending.data.updatedAt) > time(remote.updatedAt)) {
        return { data: pending.data, source: 'pending', remote: remote };
      }
      if (pending) removeStore(KEYS.pending);
      return { data: remote, source: 'remote', remote: remote };
    });
  }

  /* ---------- 条件の説明 ---------- */

  function describeCheck(key, t, cond) {
    t = t || {};
    switch (key) {
      case 'rooms': return '2部屋とも' + jo(t.ok) + '帖以上' + (t.near != null && t.near < t.ok ? '（' + jo(t.near) + '帖以上は△）' : '');
      case 'bath': return '浴室乾燥機あり（記載のない部屋は一覧から外す）';
      case 'walk': return '候補駅まで徒歩' + t.ok + '分以内' + (t.near > t.ok ? '（' + t.near + '分までは△）' : '');
      case 'super': return 'スーパーまで' + t.ok + 'm以内' + (t.near > t.ok ? '（' + t.near + 'mまでは△）' : '');
      case 'floor': return t.ok + '階以上' + (t.near != null && t.near < t.ok ? '（' + t.near + '階以上は△）' : '');
      case 'kitchen': return 'コンロ' + t.ok + '口以上';
      case 'budget': return describeBudget(cond && cond.budget);
      default: return '';
    }
  }

  function describeBudget(b) {
    if (!b || !b.limit) return '予算の上限なし';
    return (b.includesFee ? '管理費込みで' : '賃料で') + '月' + manExact(b.limit) + '万円以内' +
      (b.near > b.limit ? '（' + manExact(b.near) + '万円までは△）' : '');
  }

  function activeChecks(cond) {
    var set = {};
    (cond.mustHaves || []).forEach(function (m) {
      (m.checks || []).forEach(function (k) { if (CHECKS[k]) set[k] = true; });
    });
    var keys = CHECK_ORDER.filter(function (k) { return set[k]; });
    if (cond.budget && cond.budget.limit) keys.push('budget');
    return keys;
  }

  function candidateStations(cond) {
    var out = [];
    (cond.stationGroups || []).forEach(function (g) {
      (g.stations || []).forEach(function (s) { if (s && out.indexOf(s) === -1) out.push(s); });
    });
    return out;
  }

  function propertyVisible(p, cond) {
    var layouts = cond.layouts || [];
    if (layouts.length && layouts.indexOf(p.layout) === -1 &&
        layouts.indexOf(String(p.layout || '').replace(/^(\d+)S/, '$1')) === -1) return false;
    var st = candidateStations(cond);
    if (st.length && !(p.near || []).some(function (n) { return st.indexOf(n.station) !== -1; })) return false;
    return true;
  }

  /* ---------- 判定 ---------- */

  function total(p, cond) {
    var withFee = !cond || !cond.budget || cond.budget.includesFee !== false;
    return p.rent + (withFee ? (p.fee || 0) : 0);
  }

  function minWalk(p, cond) {
    var st = cond ? candidateStations(cond) : [];
    var w = (p.near || []).filter(function (n) { return !st.length || st.indexOf(n.station) !== -1; })
      .map(function (n) { return n.walk; });
    return w.length ? Math.min.apply(null, w) : null;
  }

  function nearestSupermarket(p) {
    var ms = (p.supermarkets || []).map(function (s) { return s.m; }).filter(function (m) { return m != null; });
    return ms.length ? Math.min.apply(null, ms) : null;
  }

  function privateRooms(p) {
    return (p.rooms || []).filter(function (r) { return PRIVATE_ROOMS[r.name]; })
      .map(function (r) { return r.jo; })
      .sort(function (a, b) { return b - a; });
  }

  function grade(value, t, better) {
    if (better === 'high') return value >= t.ok ? 'ok' : (t.near != null && value >= t.near) ? 'near' : 'ng';
    return value <= t.ok ? 'ok' : (t.near != null && value <= t.near) ? 'near' : 'ng';
  }

  function judge(key, p, cond) {
    var t = (cond.thresholds || {})[key] || {};
    switch (key) {
      case 'rooms': {
        if (!p.rooms || !p.rooms.length) return { s: 'unknown', cap: '要確認' };
        var priv = privateRooms(p);
        if (priv.length < 2) return { s: 'ng', cap: '1室' };
        return { s: grade(priv[1], t, 'high'), cap: jo(priv[1]) + '帖' };
      }
      case 'bath':
        if (p.bathDryer === 'ok') return { s: 'ok', cap: 'あり' };
        if (p.bathDryer === 'building') return { s: 'ok', cap: 'あり※' };
        if (p.bathDryer === 'ng') return { s: 'ng', cap: 'なし' };
        return { s: 'unknown', cap: '要確認' };
      case 'walk': {
        var w = minWalk(p, cond);
        return w == null ? { s: 'unknown', cap: '要確認' } : { s: grade(w, t, 'low'), cap: w + '分' };
      }
      case 'super': {
        var m = nearestSupermarket(p);
        return m == null ? { s: 'unknown', cap: '要確認' } : { s: grade(m, t, 'low'), cap: m + 'm' };
      }
      case 'floor':
        return { s: grade(p.floor, t, 'high'), cap: p.floor + '階' };
      case 'kitchen': {
        var b = p.kitchen ? p.kitchen.burners : null;
        return b == null ? { s: 'unknown', cap: '要確認' } : { s: b >= t.ok ? 'ok' : 'ng', cap: b + '口' };
      }
      case 'budget': {
        var bt = cond.budget;
        var sum = total(p, cond);
        return { s: grade(sum, { ok: bt.limit, near: bt.near > bt.limit ? bt.near : null }, 'low'), cap: man1(sum) + '万' };
      }
      default:
        return { s: 'unknown', cap: '' };
    }
  }

  function evaluate(p, cond) {
    var keys = activeChecks(cond);
    var checks = {};
    var counts = { ok: 0, near: 0, unknown: 0, ng: 0 };
    keys.forEach(function (k) {
      checks[k] = judge(k, p, cond);
      counts[checks[k].s] += 1;
    });
    var misses = counts.near + counts.unknown;
    var group = counts.ng > 0 ? 'ref' : misses === 0 ? 'clear' : misses === 1 ? 'one' : 'more';
    return { p: p, keys: keys, checks: checks, counts: counts, misses: misses, group: group, total: total(p, cond), walk: minWalk(p, cond) };
  }

  /* ---------- 初期費用の目安 ---------- */

  /* 掲載にない費用は、よくある額で見積もる（実際の額は申し込み前の見積もりで確かめる） */
  var INITIAL_COST = {
    brokerage: 1.1,     // 仲介手数料：賃料1ヶ月分＋消費税（上限の額。半月分の会社もある）
    guarantor: 0.5,     // 保証会社の初回保証料：月額（賃料＋管理費）の半分
    insurance: 20000,   // 火災保険（2年）
    keyChange: 20000    // 鍵交換
  };

  /* 「なし」「1ヶ月」「1.5ヶ月」「15.2万円」「80,000円」→ 円。読めないときは null */
  function moneyYen(text, rent) {
    var s = nfkc(text).replace(/\s/g, '');
    if (/^(なし|無し?|-|ー|―|0|0円|0万円|0ヶ月)$/.test(s)) return 0;
    var m = s.match(/^(\d+(?:\.\d+)?)(?:ヶ|ヵ|か|カ|ケ|箇)?月分?$/);
    if (m) return Math.round(parseFloat(m[1]) * rent);
    m = s.match(/^(\d+(?:\.\d+)?)万円?$/);
    if (m) return Math.round(parseFloat(m[1]) * 10000);
    m = s.match(/^(\d{1,3}(?:,\d{3})+|\d+)円$/);
    if (m) return Number(m[1].replace(/,/g, ''));
    return null;
  }

  /* 入居時に払う額の目安：敷金・礼金・前家賃（1ヶ月分・管理費込み）は掲載の額、ほかはよくある額 */
  function initialCost(p) {
    var rent = p.rent || 0;
    var monthly = rent + (p.fee || 0);
    var listed = [
      { name: '敷金', yen: moneyYen(p.deposit, rent), text: p.deposit },
      { name: '礼金', yen: moneyYen(p.keyMoney, rent), text: p.keyMoney },
      { name: '前家賃', yen: monthly, text: '1ヶ月分・管理費込み' }
    ];
    var guessed = [
      { name: '仲介手数料', yen: Math.round(rent * INITIAL_COST.brokerage) },
      { name: '保証料', yen: Math.round(monthly * INITIAL_COST.guarantor) },
      { name: '火災保険', yen: INITIAL_COST.insurance },
      { name: '鍵交換', yen: INITIAL_COST.keyChange }
    ];
    var sum = listed.concat(guessed).reduce(function (s, i) { return s + (i.yen || 0); }, 0);
    var unknown = listed.filter(function (i) { return i.yen == null; }).map(function (i) { return i.name; });
    return { total: sum, listed: listed, guessed: guessed, unknown: unknown };
  }

  /* ---------- 同じ部屋の重複をまとめる（HOME'S と SUUMO の両方に載っている部屋など） ---------- */

  var KANJI_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

  function nfkc(s) {
    s = String(s == null ? '' : s);
    return s.normalize ? s.normalize('NFKC') : s;
  }

  function kanjiToInt(s) {
    if (s === '十') return 10;
    if (s.charAt(0) === '十') return 10 + (KANJI_NUM[s.slice(1)] || 0);
    if (s.indexOf('十') > 0) {
      var ab = s.split('十');
      return (KANJI_NUM[ab[0]] || 0) * 10 + (KANJI_NUM[ab[1]] || 0);
    }
    return KANJI_NUM[s] || 0;
  }

  function addrKey(address) {
    var s = nfkc(address).replace(/\s/g, '');
    s = s.replace(/^(大阪府|東京都|京都府|北海道|.{2,3}県)/, '');
    s = s.replace(/^[^\d区]*?市(?=[^\d]*?区)/, '');
    s = s.replace(/([一二三四五六七八九十]+)丁目/g, function (m, k) { return kanjiToInt(k) + '丁目'; });
    var m = s.match(/^(.*?\D)(\d+)/);
    return m ? m[1].replace('丁目', '') + m[2] : s.replace('丁目', '');
  }

  function isGenericName(name) {
    return /(駅.*(階建|徒歩|歩\d|分))|(^(賃貸)?(マンション|アパート)$)/.test(nfkc(name));
  }

  function nameKey(name) {
    return nfkc(name)
      .replace(/^(賃貸)?(マンション|アパート)\s*/, '')
      .replace(/\s*\d+階.*$/, '')
      .replace(/[\s・･\-ー－―‐]/g, '')
      .toLowerCase();
  }

  /* 同じ部屋か（tools/common.py の same_room と同じ規則） */
  function sameRoom(a, b) {
    if (a.floor == null || a.floor !== b.floor) return false;
    if (a.area == null || b.area == null) return false;
    var diff = Math.abs(a.area - b.area);
    if (diff > Math.max(a.tol || 0.3, b.tol || 0.3)) return false;
    var named = !a.generic && !b.generic && a.name && b.name;
    if (named && (a.name.indexOf(b.name) !== -1 || b.name.indexOf(a.name) !== -1)) return true;
    if (a.addr && b.addr && a.addr === b.addr) {
      if (!named) return true;
      return diff <= 0.05 && !!a.total && Math.abs(a.total - b.total) <= 5000;
    }
    if ((!a.addr || !b.addr) && !named && a.year && a.year === b.year &&
        (a.stations || []).some(function (s) { return (b.stations || []).indexOf(s) !== -1; })) {
      return !!a.total && Math.abs(a.total - b.total) <= 5000;
    }
    return false;
  }

  function roomOfProperty(p) {
    return { floor: p.floor, area: p.area, addr: addrKey(p.address), name: nameKey(p.name), generic: isGenericName(p.name),
      total: (p.rent || 0) + (p.fee || 0), stations: (p.near || []).map(function (n) { return n.station; }),
      year: String(p.built || '').slice(0, 4) };
  }

  function roomOfExcluded(x) {
    var name = nfkc(x.name);
    var summary = nfkc(x.summary);
    var f = name.match(/(\d+)階/);
    var a = summary.match(/([\d.]+)\s*(㎡|m)/);
    var t = summary.match(/月\s*([\d.]+)\s*万/);
    var st = summary.match(/^(\S+?)\s*徒歩/);
    var y = summary.match(/(\d{4})年築/);
    return { floor: f ? Number(f[1]) : null, area: a ? Number(a[1]) : null, addr: '', name: nameKey(name), generic: isGenericName(name), tol: 1.0,
      total: t ? Math.round(Number(t[1]) * 10000) : 0, stations: st ? [st[1]] : [], year: y ? y[1] : '' };
  }

  function isHomes(p) {
    return /homes\.co\.jp/.test(p.url || '');
  }

  /* ---------- 手入力（data/manual.json） ---------- */

  var STATUSES = ['問い合わせ予定', '問い合わせ済み', '内見予定', '内見済み', '申し込み', '見送り'];

  /* 保存した直後（GitHub Pages に出るまでの1〜2分）は、この端末で保存した内容を使う */
  function loadManual() {
    var pending = readStore(KEYS.manualPending);
    return fetchJSON(REPO.manualPath + '?t=' + Date.now())
      .catch(function () { return { overrides: {}, added: [] }; })
      .then(function (remote) {
        if (pending && pending.data && Date.now() - pending.at < 10 * 60 * 1000) return pending.data;
        if (pending) removeStore(KEYS.manualPending);
        return remote;
      });
  }

  /* 「LDK12 洋6 洋5.5」→ [{name, jo}] */
  function parseRoomsText(text) {
    var out = [];
    String(text || '').normalize('NFKC').replace(/[、,・／/]/g, ' ').split(/\s+/).forEach(function (t) {
      var m = t.match(/^(SLDK|LDK|SDK|DK|LD|K|洋|和|S|納戸)(\d+(?:\.\d+)?)/);
      if (m) out.push({ name: m[1] === '納戸' ? 'S' : m[1], jo: parseFloat(m[2]) });
    });
    return out;
  }

  function roomsText(rooms) {
    return (rooms || []).map(function (r) { return r.name + r.jo; }).join(' ');
  }

  /* 手入力の内容を物件データに重ねる。掲載にない物件（added）も足す */
  function applyManual(data, manual) {
    manual = manual || {};
    var ov = manual.overrides || {};
    var added = (manual.added || []).map(function (p) {
      var q = clone(p);
      q._manual = true;
      return q;
    });
    data.properties = added.concat(data.properties || []);
    data.properties.forEach(function (p) {
      var o = ov[p.id];
      if (!o) return;
      p._override = o;
      if (o.bathDryer === 'ok' || o.bathDryer === 'none') p.bathDryer = o.bathDryer;
      if (o.rooms && o.rooms.length) p.rooms = o.rooms;
      if (o.burners != null && o.burners !== '') {
        p.kitchen = { burners: Number(o.burners), text: (p.kitchen && p.kitchen.text) || '' };
      }
      if (o.supermarkets && o.supermarkets.length) {
        p.supermarkets = o.supermarkets;
        delete p.supermarketNote;
      }
      if (o.status) p.status = o.status;
      if (o.memo) p.memo = o.memo;
    });
    return data;
  }

  /* GitHub のファイルを書き換える（トークンは Contents の Read and write） */
  function b64(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function ghFetch(path, token, method, body) {
    var headers = {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (body) headers['Content-Type'] = 'application/json';
    return fetch('https://api.github.com' + path, {
      method: method || 'GET', headers: headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store'
    });
  }

  function ghError(status) {
    var e = new Error('GitHub ' + status);
    e.status = status;
    return e;
  }

  /* 最新の中身を読んで change(中身) で直し、保存する（ほかの端末の保存を消さないように） */
  function updateGitHubJSON(filePath, token, change, message) {
    var path = '/repos/' + REPO.owner + '/' + REPO.name + '/contents/' + filePath;
    return ghFetch(path + '?ref=' + encodeURIComponent(REPO.branch), token)
      .then(function (res) {
        if (res.status === 404) return { sha: null, json: null };
        if (!res.ok) throw ghError(res.status);
        return res.json().then(function (j) {
          var text = new TextDecoder().decode(Uint8Array.from(atob(String(j.content || '').replace(/\n/g, '')), function (c) { return c.charCodeAt(0); }));
          return { sha: j.sha, json: text ? JSON.parse(text) : null };
        });
      })
      .then(function (cur) {
        var next = change(cur.json);
        var body = { message: message, content: b64(JSON.stringify(next, null, 1) + '\n'), branch: REPO.branch };
        if (cur.sha) body.sha = cur.sha;
        return ghFetch(path, token, 'PUT', body).then(function (res) {
          if (!res.ok) throw ghError(res.status);
          return next;
        });
      });
  }

  function ghMessage(err) {
    switch (err && err.status) {
      case 401: return 'トークンが正しくないか、期限が切れています。新しいトークンを貼ってください。';
      case 403: return 'このトークンには書き込みの権限がありません。Contents を「Read and write」にしてください。';
      case 404: return 'このトークンでは house_hunting にアクセスできません。Repository access を確認してください。';
      case 409:
      case 422: return 'ほかの端末と同時に保存されたようです。もう一度保存してください。';
      default: return '通信できませんでした。電波のよいところで、もう一度試してください。';
    }
  }

  /* 同じ部屋が2件以上あれば1件にする。HOME'S の掲載を優先し、次に先に載っていた方 */
  function dedupeProperties(list) {
    var out = [];
    (list || []).forEach(function (p) {
      var r = roomOfProperty(p);
      for (var i = 0; i < out.length; i++) {
        if (sameRoom(r, roomOfProperty(out[i]))) {
          if (!out[i]._manual && (p._manual || (isHomes(p) && !isHomes(out[i])))) out[i] = p;
          return;
        }
      }
      out.push(p);
    });
    return out;
  }

  /* 外した物件のうち、一覧に出ている部屋や、同じ部屋の2件目を除く */
  function dedupeExcluded(excluded, props) {
    var shownRooms = (props || []).map(roomOfProperty);
    var out = [];
    var urls = {};
    (excluded || []).forEach(function (x) {
      if (x.url && urls[x.url]) return;
      var r = roomOfExcluded(x);
      if (shownRooms.some(function (s) { return sameRoom(r, s); })) return;
      if (out.some(function (o) { return sameRoom(r, roomOfExcluded(o)) || (o.name === x.name && o.summary === x.summary); })) return;
      if (x.url) urls[x.url] = true;
      out.push(x);
    });
    return out;
  }

  /* 「この端末だけの条件」「反映待ち」を知らせる帯 */
  function conditionBanner(source, opts) {
    opts = opts || {};
    if (source === 'local') {
      return '<div class="banner" role="status">この端末だけの条件で表示しています（GitHub には保存されていません）。' +
        (opts.onConditions ? '' : '<a href="conditions.html">条件を確認する</a>') + '</div>';
    }
    if (source === 'pending') {
      return '<div class="banner quiet" role="status">保存した条件を反映中です。GitHub Pages への反映には1〜2分かかります。</div>';
    }
    return '';
  }

  global.HH = {
    REPO: REPO,
    KEYS: KEYS,
    CHECKS: CHECKS,
    CHECK_ORDER: CHECK_ORDER,
    PRIVATE_ROOMS: PRIVATE_ROOMS,
    LAYOUT_CHOICES: LAYOUT_CHOICES,
    readStore: readStore,
    writeStore: writeStore,
    removeStore: removeStore,
    esc: esc,
    jo: jo,
    man1: man1,
    manExact: manExact,
    yenText: yenText,
    dateText: dateText,
    dateTimeText: dateTimeText,
    ageYears: ageYears,
    walkFromMeters: walkFromMeters,
    nowIso: nowIso,
    clone: clone,
    fetchJSON: fetchJSON,
    loadConditions: loadConditions,
    describeCheck: describeCheck,
    describeBudget: describeBudget,
    activeChecks: activeChecks,
    candidateStations: candidateStations,
    propertyVisible: propertyVisible,
    evaluate: evaluate,
    INITIAL_COST: INITIAL_COST,
    initialCost: initialCost,
    dedupeProperties: dedupeProperties,
    STATUSES: STATUSES,
    loadManual: loadManual,
    applyManual: applyManual,
    parseRoomsText: parseRoomsText,
    roomsText: roomsText,
    updateGitHubJSON: updateGitHubJSON,
    ghMessage: ghMessage,
    dedupeExcluded: dedupeExcluded,
    conditionBanner: conditionBanner
  };
})(window);
