/* 条件を確認する：表示・追加・修正・保存 */
(function () {
  'use strict';

  var H = window.HH;
  var esc = H.esc;
  var R = H.REPO;
  var DRAFT_KEY = 'house-hunting:conditions-draft';
  var EDIT_URL = 'https://github.com/' + R.owner + '/' + R.name + '/edit/' + R.branch + '/' + R.conditionsPath;
  var THRESHOLD_KEYS = ['rooms', 'walk', 'super', 'floor', 'kitchen'];

  var state = {
    saved: null,
    remote: null,
    source: 'remote',
    draft: null,
    editing: false,
    dirty: false,
    sessionToken: null,
    searchedWith: '',
    checkedAt: ''
  };

  var els = {
    banner: document.getElementById('banner'),
    lede: document.getElementById('lede'),
    main: document.getElementById('cond'),
    editbar: document.getElementById('editbar'),
    cancel: document.getElementById('edit-cancel'),
    save: document.getElementById('edit-save'),
    dialog: document.getElementById('save-dialog'),
    tokenInput: document.getElementById('token-input'),
    tokenRemember: document.getElementById('token-remember'),
    saveGithub: document.getElementById('save-github'),
    saveLocal: document.getElementById('save-local'),
    saveCopy: document.getElementById('save-copy'),
    copyFallback: document.getElementById('copy-fallback'),
    saveCancel: document.getElementById('save-cancel'),
    toast: document.getElementById('toast'),
    footnote: document.getElementById('footnote')
  };

  /* ---------- 小物 ---------- */

  var toastTimer = null;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { els.toast.classList.remove('show'); }, 5000);
  }

  function storedToken() {
    return state.sessionToken || H.readStore(H.KEYS.token);
  }

  function checkStamp(k) {
    return '<span class="stamp-mini ok" aria-hidden="true">' + esc(H.CHECKS[k].label) + '</span>';
  }

  /* ---------- 表示 ---------- */

  function renderView() {
    var c = state.saved;
    var html = '';

    html += '<section class="cond-sec" aria-labelledby="s-musts"><h2 id="s-musts">譲れない条件</h2><ul class="musts">' +
      (c.mustHaves || []).map(function (m) {
        var checks = (m.checks || []).filter(function (k) { return H.CHECKS[k]; });
        var stamps = checks.length
          ? checks.map(checkStamp).join('')
          : '<span class="stamp-mini unknown" aria-hidden="true">' + esc(Array.from(m.title || '他')[0]) + '</span>';
        var rules = checks.length
          ? checks.map(function (k) { return '<li>' + esc(H.describeCheck(k, (c.thresholds || {})[k], c)) + '</li>'; }).join('')
          : '<li>自動判定なし（物件ごとに目で確認）</li>';
        return '<li class="must"><div class="must-stamps">' + stamps + '</div><div class="must-body">' +
          '<p class="must-title">' + esc(m.title) + '</p>' +
          '<ul class="must-rules">' + rules + '</ul>' +
          (m.memo ? '<p class="must-memo">' + esc(m.memo) + '</p>' : '') +
          '</div></li>';
      }).join('') + '</ul></section>';

    html += '<section class="cond-sec" aria-labelledby="s-st"><h2 id="s-st">候補駅</h2><dl class="lines">' +
      (c.stationGroups || []).map(function (g) {
        return '<dt>' + esc(g.line || '（路線名なし）') + '</dt><dd>' +
          (g.stations || []).map(function (s) { return '<span class="station">' + esc(s) + '</span>'; }).join('') + '</dd>';
      }).join('') + '</dl></section>';

    html += '<section class="cond-sec" aria-labelledby="s-lay"><h2 id="s-lay">間取り</h2><p class="tags">' +
      ((c.layouts || []).length
        ? c.layouts.map(function (l) { return '<span class="station">' + esc(l) + '</span>'; }).join('')
        : '<span class="muted">指定なし（すべて）</span>') +
      '</p></section>';

    var b = c.budget || {};
    html += '<section class="cond-sec" aria-labelledby="s-bud"><h2 id="s-bud">予算上限</h2>' +
      ((b.notes || []).length ? '<ul class="budget-notes">' + b.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' : '') +
      '<ul class="must-rules"><li>' + esc(H.describeBudget(b)) + '</li></ul></section>';

    if (c.memo) {
      html += '<section class="cond-sec" aria-labelledby="s-memo"><h2 id="s-memo">メモ</h2><p class="memo-text">' + esc(c.memo) + '</p></section>';
    }

    html += '<div class="cond-actions"><button type="button" class="btn primary wide" data-act="edit">条件を追加・修正する</button>';
    if (state.source === 'local') {
      html += '<button type="button" class="btn wide" data-act="push-local">この内容を GitHub に保存する</button>' +
        '<button type="button" class="btn ghost wide" data-act="drop-local">GitHub の内容に戻す</button>';
    }
    html += '</div>';

    html += '<div class="cond-notes">' +
      (state.searchedWith ? '<p>いまの物件データは' + esc(H.dateText(state.checkedAt)) + 'に、' + esc(state.searchedWith) + 'して集めたものです。条件を変えると物件の判定はすぐ変わりますが、条件を広げた分の物件は探し直すまで一覧に出てきません。</p>' : '') +
      (storedToken() ? '<p>この端末には GitHub に保存するためのトークンが登録されています。<button type="button" class="linkish" data-act="forget-token">登録を消す</button></p>' : '') +
      '</div>';

    els.main.innerHTML = html;
    els.editbar.hidden = true;
    document.body.classList.remove('editing');
  }

  /* ---------- 編集フォーム ---------- */

  function thresholdRow(k) {
    var t = (state.draft.thresholds || {})[k] || {};
    var d = H.CHECKS[k];
    var step = d.step || 1;
    var okWord = d.better === 'high' ? d.unit + '以上' : d.unit + '以内';
    var nearWord = d.better === 'high' ? d.unit + '以上は△' : d.unit + 'までは△';
    return '<div class="th-row"><p class="th-name">' + esc(d.name) + '（' + esc(d.label) + '）</p><div class="th-inputs">' +
      '<label><span class="visually-hidden">' + esc(d.name) + 'のクリア条件</span>' +
      '<input type="number" inputmode="decimal" step="' + step + '" min="0" data-th="' + k + '.ok" value="' + esc(t.ok) + '">' + esc(okWord) + '</label>' +
      (d.noNear ? '' :
        '<label><span class="visually-hidden">' + esc(d.name) + 'のあと少しの範囲</span>' +
        '<input type="number" inputmode="decimal" step="' + step + '" min="0" data-th="' + k + '.near" value="' + esc(t.near == null ? '' : t.near) + '">' + esc(nearWord) + '</label>') +
      '</div></div>';
  }

  function renderEdit() {
    var c = state.draft;
    var html = '<form class="cond-form" id="cond-form" novalidate>';

    html += '<section class="cond-sec"><h2>譲れない条件</h2><ul class="musts-edit">' +
      (c.mustHaves || []).map(function (m, i) {
        var toggles = H.CHECK_ORDER.map(function (k) {
          var on = (m.checks || []).indexOf(k) !== -1;
          return '<button type="button" class="toggle" data-act="toggle-check" data-check="' + k + '" aria-pressed="' + on + '">' + esc(H.CHECKS[k].label) + '</button>';
        }).join('');
        return '<li class="must-edit" data-i="' + i + '">' +
          '<label class="field"><span>条件</span><input type="text" data-f="title" value="' + esc(m.title) + '" placeholder="例：南向き"></label>' +
          '<div class="field"><span id="tg-' + i + '">自動で判定する項目</span><div class="toggles" role="group" aria-labelledby="tg-' + i + '">' + toggles + '</div></div>' +
          '<label class="field"><span>メモ</span><textarea data-f="memo" rows="2" placeholder="例：できれば">' + esc(m.memo || '') + '</textarea></label>' +
          '<div class="row-actions">' +
            '<button type="button" class="linkish" data-act="up"' + (i === 0 ? ' disabled' : '') + '>上へ</button>' +
            '<button type="button" class="linkish" data-act="down"' + (i === c.mustHaves.length - 1 ? ' disabled' : '') + '>下へ</button>' +
            '<button type="button" class="linkish danger" data-act="rm-must">この条件を消す</button>' +
          '</div></li>';
      }).join('') + '</ul>' +
      '<button type="button" class="btn wide" data-act="add-must">条件を追加する</button>' +
      '<p class="hint">自動で判定できるのは、個室・浴乾・駅近・買物・高層・台所の6つです。それ以外の条件は、物件を見るときの目安として残ります。</p>' +
      '</section>';

    html += '<section class="cond-sec"><h2>判定の基準</h2>' +
      THRESHOLD_KEYS.map(thresholdRow).join('') +
      '<p class="hint">浴室乾燥機は「あり」かどうかだけで判定します。</p></section>';

    html += '<section class="cond-sec"><h2>候補駅</h2>' +
      (c.stationGroups || []).map(function (g, gi) {
        return '<div class="line-edit" data-g="' + gi + '">' +
          '<label class="field"><span>路線</span><input type="text" data-gf="line" value="' + esc(g.line) + '" placeholder="例：谷町線"></label>' +
          '<div class="station-chips">' + (g.stations || []).map(function (s, si) {
            return '<span class="station removable">' + esc(s) +
              '<button type="button" data-act="rm-station" data-s="' + si + '" aria-label="' + esc(s) + 'を外す">×</button></span>';
          }).join('') + '</div>' +
          '<div class="add-row"><label class="visually-hidden" for="add-st-' + gi + '">' + esc(g.line || 'この路線') + 'に駅を追加</label>' +
            '<input type="text" id="add-st-' + gi + '" data-add-station placeholder="駅名を追加（例：天満）">' +
            '<button type="button" class="btn" data-act="add-station">追加</button></div>' +
          '<button type="button" class="linkish danger" data-act="rm-line">この路線を消す</button>' +
          '</div>';
      }).join('') +
      '<button type="button" class="btn wide" data-act="add-line">路線を追加する</button></section>';

    html += '<section class="cond-sec"><h2>間取り</h2><div class="toggles" role="group" aria-label="探す間取り">' +
      H.LAYOUT_CHOICES.map(function (l) {
        var on = (c.layouts || []).indexOf(l) !== -1;
        return '<button type="button" class="toggle" data-act="toggle-layout" data-layout="' + l + '" aria-pressed="' + on + '">' + l + '</button>';
      }).join('') + '</div><p class="hint">何も選ばないと、すべての間取りが対象になります。</p></section>';

    var b = c.budget || {};
    html += '<section class="cond-sec"><h2>予算上限</h2>' +
      '<label class="field"><span>メモ（1行ずつ）</span><textarea data-b="notes" rows="3">' + esc((b.notes || []).join('\n')) + '</textarea></label>' +
      '<div class="th-inputs budget-inputs">' +
        '<label>上限 <input type="number" inputmode="decimal" step="0.1" min="0" data-b="limit" value="' + esc(b.limit ? H.manExact(b.limit) : '') + '">万円</label>' +
        '<label><input type="number" inputmode="decimal" step="0.1" min="0" data-b="near" value="' + esc(b.near ? H.manExact(b.near) : '') + '">万円までは△</label>' +
      '</div>' +
      '<label class="check"><input type="checkbox" data-b="includesFee"' + (b.includesFee !== false ? ' checked' : '') + '> 管理費込みで判定する</label>' +
      '</section>';

    html += '<section class="cond-sec"><h2>メモ</h2><label class="field"><span class="visually-hidden">メモ</span>' +
      '<textarea data-memo rows="4" placeholder="ふたりで話したことなど">' + esc(c.memo || '') + '</textarea></label></section>';

    html += '</form>';

    els.main.innerHTML = html;
    els.editbar.hidden = false;
    document.body.classList.add('editing');
  }

  function rerenderEdit(focusSelector) {
    var y = window.scrollY;
    renderEdit();
    window.scrollTo(0, y);
    if (focusSelector) {
      var el = els.main.querySelector(focusSelector);
      if (el) el.focus();
    }
  }

  function markDirty() {
    state.dirty = true;
    H.writeStore(DRAFT_KEY, { base: state.saved.updatedAt, draft: state.draft }, true);
  }

  function startEdit(draft) {
    state.draft = draft || H.clone(state.saved);
    state.editing = true;
    state.dirty = !!draft;
    renderEdit();
    window.scrollTo(0, 0);
    els.main.focus();
  }

  function stopEdit() {
    state.editing = false;
    state.dirty = false;
    state.draft = null;
    H.removeStore(DRAFT_KEY, true);
    renderView();
    window.scrollTo(0, 0);
  }

  /* ---------- 入力の反映 ---------- */

  els.main.addEventListener('input', function (ev) {
    if (!state.editing) return;
    var t = ev.target;
    var c = state.draft;
    var must = t.closest('.must-edit');
    var line = t.closest('.line-edit');

    if (must && t.dataset.f) {
      c.mustHaves[Number(must.dataset.i)][t.dataset.f] = t.value;
    } else if (t.dataset.th) {
      var parts = t.dataset.th.split('.');
      c.thresholds = c.thresholds || {};
      c.thresholds[parts[0]] = c.thresholds[parts[0]] || {};
      c.thresholds[parts[0]][parts[1]] = t.value === '' ? null : Number(t.value);
    } else if (line && t.dataset.gf) {
      c.stationGroups[Number(line.dataset.g)].line = t.value;
    } else if (t.dataset.b) {
      c.budget = c.budget || {};
      if (t.dataset.b === 'notes') c.budget.notes = t.value.split('\n');
      else if (t.dataset.b === 'includesFee') c.budget.includesFee = t.checked;
      else c.budget[t.dataset.b] = t.value === '' ? null : Math.round(Number(t.value) * 10000);
    } else if (t.hasAttribute('data-memo')) {
      c.memo = t.value;
    } else {
      return;
    }
    markDirty();
  });

  els.main.addEventListener('change', function (ev) {
    if (state.editing && ev.target.dataset && ev.target.dataset.b === 'includesFee') {
      state.draft.budget.includesFee = ev.target.checked;
      markDirty();
    }
  });

  function addStation(lineEl) {
    var input = lineEl.querySelector('[data-add-station]');
    var name = input.value.trim().replace(/駅$/, '');
    if (!name) return;
    var g = state.draft.stationGroups[Number(lineEl.dataset.g)];
    g.stations = g.stations || [];
    if (g.stations.indexOf(name) === -1) g.stations.push(name);
    markDirty();
    rerenderEdit('.line-edit[data-g="' + lineEl.dataset.g + '"] [data-add-station]');
  }

  els.main.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && ev.target.hasAttribute && ev.target.hasAttribute('data-add-station')) {
      ev.preventDefault();
      addStation(ev.target.closest('.line-edit'));
    }
  });

  els.main.addEventListener('submit', function (ev) { ev.preventDefault(); });

  els.main.addEventListener('click', function (ev) {
    var btn = ev.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.dataset.act;
    var c = state.draft;

    if (act === 'edit') { startEdit(); return; }
    if (act === 'push-local') { openDialog(); return; }
    if (act === 'drop-local') {
      H.removeStore(H.KEYS.local);
      state.saved = state.remote;
      state.source = 'remote';
      render();
      toast('GitHub に保存されている条件に戻しました。');
      return;
    }
    if (act === 'forget-token') {
      H.removeStore(H.KEYS.token);
      state.sessionToken = null;
      renderView();
      toast('この端末からトークンの登録を消しました。');
      return;
    }
    if (!state.editing) return;

    var must = btn.closest('.must-edit');
    var i = must ? Number(must.dataset.i) : -1;
    var line = btn.closest('.line-edit');

    switch (act) {
      case 'add-must':
        c.mustHaves.push({ id: 'm' + Date.now().toString(36), title: '', memo: '', checks: [] });
        markDirty();
        rerenderEdit('.must-edit[data-i="' + (c.mustHaves.length - 1) + '"] [data-f="title"]');
        return;
      case 'rm-must':
        if (c.mustHaves[i].title && !window.confirm('「' + c.mustHaves[i].title + '」を消しますか？')) return;
        c.mustHaves.splice(i, 1);
        break;
      case 'up':
      case 'down': {
        var j = act === 'up' ? i - 1 : i + 1;
        if (j < 0 || j >= c.mustHaves.length) return;
        var tmp = c.mustHaves[i];
        c.mustHaves[i] = c.mustHaves[j];
        c.mustHaves[j] = tmp;
        break;
      }
      case 'toggle-check': {
        var k = btn.dataset.check;
        var list = c.mustHaves[i].checks = c.mustHaves[i].checks || [];
        var at = list.indexOf(k);
        if (at === -1) list.push(k); else list.splice(at, 1);
        break;
      }
      case 'add-station':
        addStation(line);
        return;
      case 'rm-station':
        c.stationGroups[Number(line.dataset.g)].stations.splice(Number(btn.dataset.s), 1);
        break;
      case 'add-line':
        c.stationGroups.push({ line: '', stations: [] });
        markDirty();
        rerenderEdit('.line-edit[data-g="' + (c.stationGroups.length - 1) + '"] [data-gf="line"]');
        return;
      case 'rm-line': {
        var g = c.stationGroups[Number(line.dataset.g)];
        if ((g.stations || []).length && !window.confirm('「' + (g.line || 'この路線') + '」と駅をまとめて消しますか？')) return;
        c.stationGroups.splice(Number(line.dataset.g), 1);
        break;
      }
      case 'toggle-layout': {
        c.layouts = c.layouts || [];
        var li = c.layouts.indexOf(btn.dataset.layout);
        if (li === -1) c.layouts.push(btn.dataset.layout); else c.layouts.splice(li, 1);
        c.layouts.sort(function (a, b) { return H.LAYOUT_CHOICES.indexOf(a) - H.LAYOUT_CHOICES.indexOf(b); });
        break;
      }
      default:
        return;
    }
    markDirty();
    rerenderEdit();
  });

  /* ---------- 保存前の整え ---------- */

  function num(v) {
    return typeof v === 'number' && isFinite(v) ? v : null;
  }

  function normalize(d) {
    var out = H.clone(d);
    var problems = [];

    out.mustHaves = (out.mustHaves || [])
      .map(function (m) {
        return {
          id: m.id || 'm' + Math.random().toString(36).slice(2, 8),
          title: String(m.title || '').trim(),
          memo: String(m.memo || '').trim(),
          checks: (m.checks || []).filter(function (k, idx, arr) { return H.CHECKS[k] && arr.indexOf(k) === idx; })
        };
      })
      .filter(function (m) { return m.title; });

    out.thresholds = out.thresholds || {};
    THRESHOLD_KEYS.forEach(function (k) {
      var t = out.thresholds[k] || {};
      var d = H.CHECKS[k];
      var ok = num(t.ok);
      var near = d.noNear ? null : num(t.near);
      if (ok == null || ok < 0) problems.push(d.name + 'の基準');
      if (near != null) {
        if (d.better === 'high' && near > ok) near = ok;
        if (d.better === 'low' && near < ok) near = ok;
      }
      out.thresholds[k] = d.noNear ? { ok: ok } : { ok: ok, near: near };
    });

    out.stationGroups = (out.stationGroups || [])
      .map(function (g) {
        var seen = [];
        return {
          line: String(g.line || '').trim(),
          stations: (g.stations || []).map(function (s) { return String(s).trim(); })
            .filter(function (s) { if (!s || seen.indexOf(s) !== -1) return false; seen.push(s); return true; })
        };
      })
      .filter(function (g) { return g.line || g.stations.length; });

    out.layouts = (out.layouts || []).filter(function (l) { return H.LAYOUT_CHOICES.indexOf(l) !== -1; });

    var b = out.budget || {};
    var limit = num(b.limit);
    var near = num(b.near);
    if (limit != null && near != null && near < limit) near = limit;
    out.budget = {
      notes: (b.notes || []).map(function (n) { return String(n).trim(); }).filter(Boolean),
      limit: limit,
      near: near,
      includesFee: b.includesFee !== false
    };

    out.memo = String(out.memo || '').trim();
    out.updatedAt = H.nowIso();
    return { data: out, problems: problems };
  }

  /* ---------- GitHub に保存 ---------- */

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
      method: method || 'GET',
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    });
  }

  function ghError(status) {
    var e = new Error('GitHub ' + status);
    e.status = status;
    return e;
  }

  function saveToGitHub(json, token) {
    var path = '/repos/' + R.owner + '/' + R.name + '/contents/' + R.conditionsPath;
    return ghFetch(path + '?ref=' + encodeURIComponent(R.branch), token)
      .then(function (res) {
        if (res.status === 404) return null;
        if (!res.ok) throw ghError(res.status);
        return res.json().then(function (j) { return j.sha; });
      })
      .then(function (sha) {
        var body = {
          message: '条件を更新（条件ページから）',
          content: b64(JSON.stringify(json, null, 2) + '\n'),
          branch: R.branch
        };
        if (sha) body.sha = sha;
        return ghFetch(path, token, 'PUT', body);
      })
      .then(function (res) {
        if (!res.ok) throw ghError(res.status);
        return res.json();
      });
  }

  function ghMessage(err) {
    switch (err && err.status) {
      case 401: return 'トークンが正しくないか、期限が切れています。新しいトークンを貼ってください。';
      case 403: return 'このトークンには書き込みの権限がありません。Contents を「Read and write」にしてください。';
      case 404: return 'このトークンでは house_hunting にアクセスできません。Repository access を確認してください。';
      case 409:
      case 422: return 'ほかの端末で先に保存されたようです。ページを再読み込みしてから、もう一度保存してください。';
      default: return '通信できませんでした。電波のよいところで、もう一度試してください。';
    }
  }

  /* ---------- 保存の流れ ---------- */

  var pendingSave = null;

  function prepare() {
    var source = state.editing ? state.draft : state.saved;
    var n = normalize(source);
    if (n.problems.length) {
      toast(n.problems.join('、') + 'に数字を入れてください。');
      return null;
    }
    if (!n.data.mustHaves.length) {
      toast('譲れない条件を1つ以上入れてください。');
      return null;
    }
    return n.data;
  }

  function finishSaved(data, source, message) {
    state.saved = data;
    state.source = source;
    if (source === 'pending') state.remote = data;
    closeDialog();
    stopEdit();
    render();
    toast(message);
  }

  function commit(data, token, remember) {
    els.saveGithub.disabled = true;
    els.save.disabled = true;
    toast('GitHub に保存しています…');
    return saveToGitHub(data, token)
      .then(function () {
        if (remember) H.writeStore(H.KEYS.token, token);
        else state.sessionToken = token;
        H.removeStore(H.KEYS.local);
        H.writeStore(H.KEYS.pending, { data: data });
        finishSaved(data, 'pending', 'GitHub に保存しました。ほかの端末への反映には1〜2分かかります。');
      })
      .catch(function (err) {
        if (err && err.status === 401) {
          H.removeStore(H.KEYS.token);
          state.sessionToken = null;
        }
        openDialog();
        toast(ghMessage(err));
      })
      .then(function () {
        els.saveGithub.disabled = false;
        els.save.disabled = false;
      });
  }

  function requestSave() {
    var data = prepare();
    if (!data) return;
    pendingSave = data;
    var token = storedToken();
    if (token) commit(data, token, !!H.readStore(H.KEYS.token));
    else openDialog();
  }

  function openDialog() {
    if (!pendingSave) {
      var data = prepare();
      if (!data) return;
      pendingSave = data;
    }
    els.copyFallback.hidden = true;
    els.dialog.hidden = false;
    document.body.classList.add('dialog-open');
    document.getElementById('save-title').focus();
  }

  function closeDialog() {
    els.dialog.hidden = true;
    document.body.classList.remove('dialog-open');
    els.tokenInput.value = '';
  }

  els.save.addEventListener('click', requestSave);

  els.cancel.addEventListener('click', function () {
    if (state.dirty && !window.confirm('修正した内容を保存せずに戻りますか？')) return;
    stopEdit();
  });

  els.saveGithub.addEventListener('click', function () {
    var token = els.tokenInput.value.trim() || storedToken();
    if (!token) {
      toast('トークンを貼ってください。');
      els.tokenInput.focus();
      return;
    }
    commit(pendingSave, token, els.tokenRemember.checked);
  });

  els.saveLocal.addEventListener('click', function () {
    var data = pendingSave;
    if (!H.writeStore(H.KEYS.local, { data: data })) {
      toast('この端末に保存できませんでした（ブラウザの設定で保存が止められています）。');
      return;
    }
    finishSaved(data, 'local', 'この端末に保存しました。物件の判定にすぐ反映されます。');
  });

  els.saveCopy.addEventListener('click', function () {
    var text = JSON.stringify(pendingSave, null, 2) + '\n';
    var open = function () { window.open(EDIT_URL, '_blank', 'noopener'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('コピーしました。GitHub の編集画面で中身を貼り替えてください。');
        open();
      }, function () {
        els.copyFallback.value = text;
        els.copyFallback.hidden = false;
        els.copyFallback.select();
        toast('自動でコピーできませんでした。下の内容を長押しでコピーしてください。');
      });
    } else {
      els.copyFallback.value = text;
      els.copyFallback.hidden = false;
      els.copyFallback.select();
      toast('下の内容をコピーしてから、GitHub の編集画面で貼り替えてください。');
    }
  });

  els.saveCancel.addEventListener('click', function () {
    pendingSave = null;
    closeDialog();
  });

  els.dialog.addEventListener('click', function (ev) {
    if (ev.target === els.dialog) {
      pendingSave = null;
      closeDialog();
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !els.dialog.hidden) {
      pendingSave = null;
      closeDialog();
    }
  });

  window.addEventListener('beforeunload', function (ev) {
    if (state.editing && state.dirty) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });

  /* ---------- 全体 ---------- */

  function render() {
    els.banner.innerHTML = H.conditionBanner(state.source, { onConditions: true });
    var musts = (state.saved.mustHaves || []).length;
    els.lede.textContent = 'ふたりの譲れない条件・候補駅・予算です。物件の判定はこの内容で行います（最終更新 ' +
      H.dateTimeText(state.saved.updatedAt) + '、譲れない条件' + musts + 'つ）。';
    if (state.editing) renderEdit(); else renderView();
  }

  Promise.all([H.loadConditions(), H.fetchJSON('data/properties.json').catch(function () { return null; })])
    .then(function (res) {
      state.saved = res[0].data;
      state.remote = res[0].remote;
      state.source = res[0].source;
      if (res[1]) {
        state.searchedWith = res[1].searchedWith || '';
        state.checkedAt = res[1].checkedAt || '';
      }
      var draft = H.readStore(DRAFT_KEY, true);
      render();
      if (draft && draft.draft && draft.base === state.saved.updatedAt) {
        startEdit(draft.draft);
        toast('編集中だった内容を戻しました。');
      }
      els.footnote.textContent = '条件は data/conditions.json に保存されています（GitHub リポジトリ ' + R.owner + '/' + R.name + '）。';
    })
    .catch(function () {
      els.lede.textContent = '条件を読み込めませんでした。通信状態を確認して、ページを再読み込みしてください。';
    });
})();
