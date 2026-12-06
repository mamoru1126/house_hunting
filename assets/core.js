/* 共通：データの読み込み・条件の判定・書式（各ページから window.HH で使う） */
(function (global) {
  'use strict';

  var REPO = {
    owner: 'mamoru1126',
    name: 'house_hunting',
    branch: 'master',
    conditionsPath: 'data/conditions.json'
  };

  var KEYS = {
    favs: 'house-hunting:favorites',
    local: 'house-hunting:conditions-local',
    pending: 'house-hunting:conditions-pending',
    token: 'house-hunting:github-token'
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
    if (layouts.length && layouts.indexOf(p.layout) === -1) return false;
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
    conditionBanner: conditionBanner
  };
})(window);
