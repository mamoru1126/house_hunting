/* 部屋の3D：画面の操作（視点・家具を動かす・結果を出す） */
(function () {
  'use strict';

  const RP = window.RoomPlan;
  const RV = window.RoomView;
  const $ = id => document.getElementById(id);
  const el = { stage: $('stage'), gl: $('r3-gl'), over: $('r3-over'), msg: $('r3-msg'), eyes: $('r3-eyes'), tabs: $('r3-tabs'), lines: $('r3-lines'), spots: $('r3-spots'), routes: $('r3-routes') };
  const RAD = Math.PI / 180;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const MARK = { ok: '済', near: '△', ng: '外' };
  const SAY = { ok: '置ける', near: '注意あり', ng: 'ふさぐ・入らない' };

  let plan;
  let model;
  let stat;
  let view = null;
  let light = null;
  let items = [];
  let sel = 'table';
  let result = { seats: [], items: {}, routes: [] };
  let route = null;
  let mode = 'iso';
  let focus = null;                 // 寄っている部屋（null は全体）
  let touched = false;              // まだ何も触っていないうちは寸法線を出さない
  const motion = {};                // 家具の見た目だけのずれ {x, y, spin}。動かした直後から 0 に戻っていく
  let eyeId = null;
  let box = { w: 1, h: 1, dpr: 1 };

  const cam = { yaw: 30 * RAD, tilt: 70 * RAD, dist: 1800, x: 480, z: 240, fov: 28 * RAD };
  const me = { x: 300, z: 186, yaw: 0, pitch: -8 * RAD, fov: 62 * RAD };
  const EYE = 155;

  /* ---------- 小物 ---------- */

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const item = id => items.find(i => i.id === id);
  const kindOf = it => plan.furniture[it.type];
  const stamp = lv => '<span class="stamp-mini ' + lv + '" aria-hidden="true">' + MARK[lv] + '</span>';
  /* はじめの家具を変えたら番号を上げる（前の配置が残っている端末でも、新しい配置で始まる） */
  const KEY = () => 'house-hunting:room3d:' + plan.id + ':2';

  let msgTimer = 0;
  function say(text, ms) {
    el.msg.textContent = text;
    el.msg.classList.toggle('show', !!text);
    clearTimeout(msgTimer);
    if (text && ms !== 0) msgTimer = setTimeout(() => el.msg.classList.remove('show'), ms || 2600);
  }

  /* ---------- 家具のならび ---------- */

  function make(type, id, sizeId) {
    const f = plan.furniture[type];
    const s = f.sizes.find(q => q.id === (sizeId || f.size)) || f.sizes[0];
    return { id, type, size: s.id, w: s.w, d: s.d, h: s.h, rot: 0, x: 0, y: 0, seats: f.seats };
  }

  const nameOf = it => it.id === 'bed2' ? 'ベッド（2台目）' : kindOf(it).name;
  /* 登録した家具の名前。ほかの大きさを選んだときは、ふつうの名前にする */
  const titleOf = it => it.id === 'bed2' ? nameOf(it) : (kindOf(it).sizes.find(s => s.id === it.size) || {}).title || kindOf(it).title || kindOf(it).name;
  const isDesk = it => it.type === 'table' || it.type === 'desk';      // 天板の下があいている家具

  /* はじめの配置（plan.start：家具の種類と、置き場所の候補の id） */
  function defaults() {
    return plan.start.map(([t, spot]) => {
      const it = make(t, t);
      return RP.placeAt(it, plan.furniture[t].spots.find(s => s.id === spot));
    });
  }

  /* 足りない家具を、あいている候補の場所に足す（家具が増える前に送ったリンクを開いたとき） */
  function fill(list) {
    const out = list.slice();
    plan.start.forEach(([t, first]) => {
      if (out.some(i => i.id === t)) return;
      const it = make(t, t);
      const spots = plan.furniture[t].spots.filter(s => !s.tableOnly).sort((a, b) => (b.id === first) - (a.id === first));
      const ok = spots.map(s => RP.trySpot(model, out.concat(it), it, s)).filter(q => q.level !== 'ng').sort((a, b) => (a.level === 'near') - (b.level === 'near'))[0];
      if (ok) out.push(ok.item);
    });
    const order = plan.start.map(q => q[0]).concat('bed2');
    return out.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }

  function encode() {
    return items.map(i => i.id + '=' + [i.size === 'own' ? [i.w, i.d, i.h].join('x') : i.size, Math.round(i.x * 100) / 100, Math.round(i.y * 100) / 100, i.rot].concat(i.seats ? [i.seats] : []).join(',')).join('&');
  }

  function decode(text) {
    const out = [];
    String(text || '').replace(/^#/, '').split('&').forEach(part => {
      const m = /^(table|sofa|desk|fridge|bed2?)=([a-z0-9.x]+),(-?[\d.]+),(-?[\d.]+),(0|90|180|270)(?:,([24]))?$/.exec(part);
      if (!m || out.some(i => i.id === m[1])) return;
      const it = make(m[1].replace('2', ''), m[1], m[2]);
      const own = /^([\d.]+)x([\d.]+)x([\d.]+)$/.exec(m[2]);
      if (own) Object.assign(it, { size: 'own', w: clamp(+own[1], 20, 260), d: clamp(+own[2], 20, 260), h: clamp(+own[3], 20, 230) });
      Object.assign(it, { x: +m[3], y: +m[4], rot: +m[5] });
      if (m[6] && it.seats) it.seats = +m[6];
      out.push(it);
    });
    return out.some(i => i.id === 'table') ? out : null;
  }

  function save() {
    try { localStorage.setItem(KEY(), encode()); } catch (e) { /* 保存できなくても使える */ }
    /* 共有リンクで開いて動かしたあと、読み込み直してもリンクの配置に戻らないようにする */
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }

  function restore() {
    let list = decode(location.hash);
    if (!list) { try { list = decode(localStorage.getItem(KEY())); } catch (e) { list = null; } }
    list = list || defaults();
    /* 部屋の寸法が変わっていても、ぶつからない所に直す */
    const done = [];
    list.forEach(it => {
      const p = RP.settle(model, done, it, it.x, it.y, 900);
      if (p) { it.x = p.x; it.y = p.y; }
      done.push(it);
    });
    return fill(done);
  }

  /* ---------- 視点 ---------- */

  function pose() {
    if (mode === 'in') return { eye: [me.x, EYE, me.z], yaw: me.yaw, pitch: me.pitch, fov: me.fov, near: 6, far: 4000 };
    return { eye: eyeOf(cam), yaw: cam.yaw, pitch: -cam.tilt, fov: cam.fov, near: Math.max(20, cam.dist - 1500), far: cam.dist + 2500 };
  }

  function eyeOf(c) {
    const b = RV.basis(c.yaw, -c.tilt);
    return [c.x - b.f[0] * c.dist, 40 - b.f[1] * c.dist, c.z - b.f[2] * c.dist];
  }

  function rectOfRoom(id) {
    if (!id) return [-70, -22, 1050, 510];
    const r = plan.rooms.find(q => q.id === id).rects;
    const out = [Math.min(...r.map(q => q[0])), Math.min(...r.map(q => q[1])), Math.max(...r.map(q => q[2])), Math.max(...r.map(q => q[3]))];
    if (id === 'r1') out[2] += 60;
    if (id === 'r2') out[2] += 40;
    return out;
  }

  /* 範囲がちょうど収まる位置と距離。low は下にあける余白（px） */
  function fit(rect, yaw, tilt, fov, high, low) {
    const c = { yaw, tilt, fov, x: (rect[0] + rect[2]) / 2, z: (rect[1] + rect[3]) / 2, dist: 1200 };
    const top = 50;
    const bottom = low || 10;
    const area = { w: box.w - 20, h: box.h - top - bottom };
    const pts = [];
    [0, high].forEach(h => [[0, 1], [2, 1], [0, 3], [2, 3]].forEach(([a, b]) => pts.push([rect[a], h, rect[b]])));
    const b = RV.basis(yaw, -tilt);
    const k = box.h / 2 / Math.tan(fov / 2);
    for (let t = 0; t < 14; t++) {
      const eye = [c.x - b.f[0] * c.dist, 40 - b.f[1] * c.dist, c.z - b.f[2] * c.dist];
      let x0 = 1e9;
      let x1 = -1e9;
      let y0 = 1e9;
      let y1 = -1e9;
      pts.forEach(p => {
        const d = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
        const dot = v => d[0] * v[0] + d[1] * v[1] + d[2] * v[2];
        const z = Math.max(1, dot(b.f));
        const sx = dot(b.r) / z * k;
        const sy = -dot(b.u) / z * k;
        x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
      });
      const s = Math.max((x1 - x0) / area.w, (y1 - y0) / area.h);
      const ex = (x0 + x1) / 2;
      const ey = (y0 + y1) / 2 - (top - bottom) / 2;
      const u = c.dist / k;
      c.x += b.r[0] * ex * u - Math.sin(yaw) * -ey * u / Math.max(0.35, Math.sin(tilt));
      c.z += b.r[2] * ex * u - Math.cos(yaw) * -ey * u / Math.max(0.35, Math.sin(tilt));
      c.dist *= s;
    }
    return c;
  }

  const ISO = { yaw: 30 * RAD, tilt: 70 * RAD, fov: 28 * RAD };
  const TOP = { yaw: 0, tilt: 89.9 * RAD, fov: 12 * RAD };

  function goTo(roomId, opt) {
    const o = opt || {};
    focus = roomId;
    if (mode === 'in') return;
    const base = mode === 'top' ? TOP : ISO;
    const rm = plan.rooms.find(r => r.id === roomId);
    const it = !o.tilt && item(sel);
    const yaw = mode === 'top' ? base.yaw : o.yaw != null ? o.yaw : !rm ? base.yaw : it && RP.roomAt(model, it.x, it.y) === rm ? angleFor(it, rm) : rm.yaw * RAD;
    const tilt = mode === 'iso' && o.tilt ? o.tilt : base.tilt;
    const view = low => fit(rectOfRoom(roomId), yaw, tilt, base.fov, mode === 'top' ? 20 : roomId ? 150 : model.H, low);
    $('r3-all').hidden = !roomId;
    let to = view();
    if (roomId && it && underButton(it, to)) to = view(58);
    animate(cam, to, o.jump ? 0 : 420);
  }

  /* その見かたで、家具が左下・右下のボタンの下に隠れるか */
  function underButton(it, c) {
    const b = RV.basis(c.yaw, -c.tilt);
    const eye = eyeOf(c);
    const k = box.h / 2 / Math.tan(c.fov / 2);
    const r = RP.rectOf(it);
    const pts = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]].flatMap(q => [0, it.h].map(h => {
      const d = [q[0] - eye[0], h - eye[1], q[1] - eye[2]];
      const dot = v => d[0] * v[0] + d[1] * v[1] + d[2] * v[2];
      return [box.w / 2 + dot(b.r) / dot(b.f) * k, box.h / 2 - dot(b.u) / dot(b.f) * k];
    }));
    const [x0, x1, y1] = [Math.min(...pts.map(p => p[0])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))];
    const s = el.stage.getBoundingClientRect();
    return [$('r3-rot'), $('r3-all')].some(q => {
      const e = q.getBoundingClientRect();
      return e.width && x0 < e.right - s.left && x1 > e.left - s.left && y1 > e.top - s.top + 4;
    });
  }

  /* 立体で、家具のどれだけが壁やほかの家具に隠れずに見えるか（0〜1）。ソファと冷蔵庫は、正面がこちらを向いているかも見る */
  function seenShare(it, eye) {
    const full = walls().concat(items.filter(i => i !== it).map(i => [RP.rectOf(i), isDesk(i) ? i.h - 4 : 0, i.h]));
    const [c, s] = [Math.cos(it.rot * RAD), Math.sin(it.rot * RAD)];
    const at = (x, y, h) => [it.x + x * c - y * s, h, it.y + x * s + y * c];
    const top = [];
    const front = [];
    for (let i = 0; i < 5; i++) {
      const x = ((i + 0.5) / 5 - 0.5) * it.w;
      for (let k = 0; k < 5; k++) top.push(at(x, ((k + 0.5) / 5 - 0.5) * it.d, it.h + 1));
      for (let k = 0; k < 3; k++) front.push(at(x, it.d / 2 + 1, it.h * (k + 0.5) / 3));
    }
    const share = pts => pts.filter(p => !full.some(q => crosses(p, eye, q))).length / pts.length;
    if (it.type !== 'fridge' && it.type !== 'sofa') return share(top);
    /* 画面に映る広さで、上の面と正面を足す */
    const f = RP.FRONT[it.rot];
    const [dx, dy, dz] = [eye[0] - it.x, eye[1], eye[2] - it.y];
    const flat = Math.hypot(dx, dz) || 1;
    const a = it.w * it.d * dy;
    const b = it.w * it.h * flat;
    const facing = Math.max(0, (f[0] * dx + f[1] * dz) / flat);
    return (share(top) * a + (facing ? share(front) * facing * b : 0)) / (a + b);
  }

  /* 部屋に寄るときに、その家具がよく見える向き。同じくらい見えるなら、部屋の基本の向きに近いほうにする */
  function angleFor(it, rm) {
    let best = null;
    [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180].forEach(turn => {
      const deg = rm.yaw + turn;
      const c = fit(rectOfRoom(rm.id), deg * RAD, ISO.tilt, ISO.fov, 150);
      const flipped = Math.abs(((deg + 180) % 360 + 360) % 360 - 180) > 100;      // 図と上下が逆になる向きは、なるべく避ける
      const v = seenShare(it, eyeOf(c)) - Math.abs(turn) / 90 * 0.12 - (flipped ? 0.08 : 0);
      if (!best || v > best.v + 1e-6) best = { v, yaw: deg * RAD };
    });
    return best.yaw;
  }

  /* ---------- 動き ---------- */

  let tweens = [];
  function animate(obj, to, ms, done) {
    tweens = tweens.filter(t => t.obj !== obj);
    const keys = Object.keys(to).filter(k => typeof to[k] === 'number');
    if (!ms || calm.matches) { keys.forEach(k => { obj[k] = to[k]; }); if (done) done(); redraw(); return; }
    const from = {};
    keys.forEach(k => { from[k] = obj[k]; });
    if ('yaw' in from) { while (from.yaw - to.yaw > Math.PI) from.yaw -= 2 * Math.PI; while (to.yaw - from.yaw > Math.PI) from.yaw += 2 * Math.PI; }
    tweens.push({ obj, from, to, keys, ms, t0: performance.now(), done });
    redraw();
  }

  let asked = false;
  function redraw() {
    if (asked) return;
    asked = true;
    requestAnimationFrame(frame);
  }

  function frame(now) {
    asked = false;
    let busy = false;
    tweens.slice().forEach(t => {
      const p = clamp((now - t.t0) / t.ms, 0, 1);
      const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      t.keys.forEach(k => { t.obj[k] = t.from[k] + (t.to[k] - t.from[k]) * e; });
      if (p >= 1) { tweens = tweens.filter(q => q !== t); if (t.done) t.done(); } else busy = true;
    });
    if (view) {
      busy = setCuts() || busy;
      draw();
    }
    if (busy) redraw();
  }

  /* 壁の高さ。立体では見る角度に関係なく、いつも全部の壁を立てておく。真上の図だけ低く切る */
  let wallTop = 1e4;
  function setCuts() {
    const to = mode === 'top' ? 118 : mode === 'iso' ? model.H : 1e4;
    const d = to - wallTop;
    wallTop = wallTop > 500 || to > 500 || calm.matches || Math.abs(d) < 0.6 ? to : wallTop + d * 0.22;
    view.cut.fill(wallTop);
    view.cut[plan.wallGroups.length] = 1e4;      // 床や家具は切らない
    return wallTop !== to;
  }

  /* 向こう側が見えない物（壁と扉）を [範囲, 下, 上] で返す */
  function walls() {
    return model.walls.concat(plan.openings.filter(o => ['door', 'closed', 'wide', 'closet'].includes(o.kind)).map(o => [o.rect, 0, plan.height.door]));
  }
  const solids = () => walls().map(([r, h0, h1]) => [r, h0, Math.min(h1, wallTop)]);

  /* 床の上の線をさえぎる物：壁・扉・キッチン・家具 */
  function blockers() {
    const k = plan.kitchen;
    const [x0, y0, x1, y1] = k.rect;
    return solids().concat([[[x0, y0, x1, y0 + k.work], 0, k.top], [[x0, y0 + k.work, x1, y1], 0, k.counter]],
      items.map(i => [RP.rectOf(i), isDesk(i) ? i.h - 4 : 0, i.type === 'bed' ? i.h + 6 : i.h]));
  }

  /* 点 s から点 e へのまっすぐな線が、箱 [範囲, 下, 上] にさえぎられるか */
  function crosses(s, e, q) {
    const r = q[0];
    let t0 = 0;
    let t1 = 1;
    for (let k = 0; k < 3; k++) {
      const lo = k === 1 ? q[1] : k ? r[1] : r[0];
      const hi = k === 1 ? q[2] : k ? r[3] : r[2];
      const d = e[k] - s[k];
      if (Math.abs(d) < 1e-6) { if (s[k] < lo || s[k] > hi) return false; continue; }
      const a = (lo - s[k]) / d;
      const b = (hi - s[k]) / d;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
      if (t0 >= t1) return false;
    }
    return true;
  }

  /* ---------- 描く ---------- */

  let colors = { bg: [0.933, 0.945, 0.957], dark: false };
  function readColors() {
    const v = getComputedStyle(document.body).getPropertyValue('--bg').trim();
    const m = /^#([0-9a-f]{6})$/i.exec(v);
    if (m) colors.bg = [0, 2, 4].map(k => parseInt(m[1].substr(k, 2), 16) / 255);
    colors.dark = colors.bg[0] < 0.4;
  }

  function draw() {
    const p = pose();
    view.draw(p, { inside: mode === 'in', background: colors.bg, motion, mirror: mode === 'in' || cam.tilt < 40 * RAD, gain: 1 });
    drawOver();
  }

  function drawOver() {
    const c = el.over.getContext('2d');
    const { w, h, dpr } = box;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    if (mode === 'in') return;
    const at = (x, z, y) => view.project([x, y || 1, z], w, h);
    const font = (s, b) => (b ? '700 ' : '400 ') + s + 'px "BIZ UDPGothic", "Hiragino Sans", "Noto Sans JP", sans-serif';
    const chosen = touched || focus ? item(sel) : null;
    const used = [];                    // 数字を書いた場所 [x, y, 幅]
    const eye = pose().eye;
    const block = mode === 'top' ? [] : blockers();      // 真上からは何も隠れない
    const seen = (x, z) => { const s = [x, 2, z]; return !block.some(q => crosses(s, eye, q)); };

    /* 床の上の折れ線を、見える所と隠れる所に分ける。それぞれ画面の点の列で返す */
    const split = pts => {
      const out = [];
      for (let k = 1; k < pts.length; k++) {
        const [p, q] = [pts[k - 1], pts[k]];
        const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 8));
        for (let i = 0; i < n; i++) {
          const f = t => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
          const show = seen(...f((i + 0.5) / n));
          const last = out[out.length - 1];
          const to = f((i + 1) / n);
          if (last && last.show === show) last.pts.push(at(to[0], to[1]));
          else { const from = f(i / n); out.push({ show, pts: [at(from[0], from[1]), at(to[0], to[1])] }); }
        }
      }
      return out;
    };

    /* 図にある家電置き場 */
    if (focus === 'ldk' || mode === 'top') {
      const r = plan.applianceSpace.rect;
      if (!items.some(i => { const q = RP.rectOf(i); return q[0] < r[2] && q[2] > r[0] && q[1] < r[3] && q[3] > r[1]; })) {
        polygon(c, [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]].map(q => at(q[0], q[1])));
        c.setLineDash([4, 3]);
        c.lineWidth = 1.2;
        c.strokeStyle = '#6A7285';
        c.stroke();
        c.setLineDash([]);
        if (focus === 'ldk') {
          const m = at((r[0] + r[2]) / 2, (r[1] + r[3]) / 2);
          c.font = font(10.5, true);
          c.lineWidth = 3;
          c.strokeStyle = 'rgba(255,255,255,0.85)';
          c.fillStyle = '#56607A';
          c.strokeText(plan.applianceSpace.name, m.x, m.y);
          c.fillText(plan.applianceSpace.name, m.x, m.y);
        }
      }
    }

    if (chosen && !route) {
      const r = RP.rectOf(chosen);
      const lv = (result.items[chosen.id] || { level: 'ok' }).level;
      split([[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]], [r[0], r[1]]]).forEach(q => stroke(c, q, lv === 'ng' ? '#CF3A2B' : '#1D2B4F', 2));
      if (focus || mode === 'top') {
        RP.gaps(model, items, chosen).forEach(g => {
          if (g.gap < 4 || g.gap > 420) return;
          used.push(measure(c, split([g.from, g.to]), RP.cm(g.gap), '#1D2B4F', font, used, 0.64));
        });
      }
    }

    const rt = route && result.routes.find(q => q.id === route);
    if (rt) {
      if (rt.path && rt.path.length) {
        split(rt.path).forEach(({ show, pts }) => {
          c.beginPath();
          pts.forEach((q, k) => k ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y));
          c.lineJoin = 'round';
          c.lineCap = 'round';
          c.lineWidth = 6;
          c.strokeStyle = 'rgba(255,255,255,0.8)';
          if (show) c.stroke();
          c.lineWidth = 3;
          c.setLineDash([1, 7]);
          c.strokeStyle = show ? '#1D2B4F' : 'rgba(29,43,79,0.4)';
          c.stroke();
          c.setLineDash([]);
        });
        [rt.path[0], rt.path[rt.path.length - 1]].map(q => at(q[0], q[1], 3)).forEach((q, k) => {
          c.beginPath();
          c.arc(q.x, q.y, 5, 0, 7);
          c.fillStyle = k ? '#1D2B4F' : '#fff';
          c.fill();
          c.lineWidth = 2;
          c.strokeStyle = '#1D2B4F';
          c.stroke();
        });
      }
      if (rt.pinch && rt.width < 120) used.push(measure(c, split(rt.pinch), RP.cm(rt.width), rt.level === 'ok' ? '#1D2B4F' : '#CF3A2B', font, used));
    }

    /* 部屋の名前（寸法の数字と重なるときは出さない） */
    const span = at(100, 0);
    const wide = Math.hypot(span.x - at(0, 0).x, span.y - at(0, 0).y);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const here = plan.rooms.find(r => r.id === focus);
    const near = here && [here.id].concat(here.beside || []);
    plan.rooms.forEach(r => {
      if (near && !near.includes(r.id)) return;
      if (!r.main && !(mode === 'top' && !focus && wide > 26 && ['廊下', '玄関', '浴室', 'トイレ', '洗面'].includes(r.name))) return;
      const list = [r.label].concat(r.labels || []);
      const empty = q => q.front && !used.some(u => Math.abs(u[0] - q.x) < u[2] / 2 + 26 && Math.abs(u[1] - q.y) < 20);
      const onItem = q => items.some(i => { const k = RP.rectOf(i); return RP.inRect([k[0] - 30, k[1] - 14, k[2] + 30, k[3] + 14], q[0], q[1]); });
      /* 全体を見ていて床が壁に隠れるときは、壁の上の高さに出す */
      const s = list.filter(q => !onItem(q) && seen(q[0], q[1])).map(q => at(q[0], q[1])).find(empty) || (!focus && list.map(q => at(q[0], q[1], model.H)).find(empty));
      if (!s) return;
      used.push([s.x, s.y, 40]);
      c.font = font(r.main ? 13 : 10.5, true);
      c.lineWidth = 3.5;
      c.lineJoin = 'round';
      c.strokeStyle = 'rgba(255,255,255,0.85)';
      c.fillStyle = r.main ? '#1D2B4F' : '#56607A';
      c.strokeText(r.name, s.x, s.y);
      c.fillText(r.name, s.x, s.y);
    });
  }

  function polygon(c, pts) {
    c.beginPath();
    pts.forEach((q, k) => k ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y));
    c.closePath();
  }

  /* 見える所は実線、壁や家具の向こうに隠れる所はうすい点線 */
  function stroke(c, { show, pts }, color, width) {
    c.save();
    c.beginPath();
    pts.forEach((q, k) => k ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y));
    c.lineJoin = 'round';
    c.lineWidth = width;
    c.strokeStyle = color;
    if (!show) { c.globalAlpha = 0.4; c.setLineDash([3, 4]); }
    c.stroke();
    c.restore();
  }

  /* 寸法線：両端に短い止め、見える部分のまん中に数字（ほかの数字と重なるときはずらす） */
  function measure(c, runs, text, color, font, used, where) {
    const a = runs[0].pts[0];
    const end = runs[runs.length - 1];
    const b = end.pts[end.pts.length - 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l = Math.hypot(dx, dy) || 1;
    const nx = -dy / l * 5;
    const ny = dx / l * 5;
    const stop = (p, show) => ({ show, pts: [{ x: p.x + nx, y: p.y + ny }, { x: p.x - nx, y: p.y - ny }] });
    const lines = runs.concat(stop(a, runs[0].show), stop(b, end.show));
    c.lineCap = 'round';
    lines.filter(q => q.show).forEach(q => stroke(c, q, 'rgba(255,255,255,0.85)', 4));
    lines.forEach(q => stroke(c, q, color, 1.6));
    c.font = font(12, true);
    const w = c.measureText(text).width + 10;
    const size = q => Math.hypot(q.pts[q.pts.length - 1].x - q.pts[0].x, q.pts[q.pts.length - 1].y - q.pts[0].y);
    const best = runs.filter(q => q.show).sort((p, q) => size(q) - size(p))[0];
    const on = best && size(best) > 24 ? [best.pts[0], best.pts[best.pts.length - 1]] : [a, b];
    const t = where || 0.5;
    let x = on[0].x + (on[1].x - on[0].x) * t;
    let y = on[0].y + (on[1].y - on[0].y) * t;
    if (l < w + 8) { const s = Math.abs(dy) > Math.abs(dx) ? [w / 2 + 6, 0] : [0, -16]; x += s[0]; y += s[1]; }
    const inside = (p, q) => [clamp(p, w / 2 + 3, box.w - w / 2 - 3), clamp(q, 12, box.h - 12)];
    const free = ([p, q]) => !used.some(u => Math.abs(u[0] - p) < (u[2] + w) / 2 + 2 && Math.abs(u[1] - q) < 22);
    const spots = [[0, 0], [dx * 0.3, dy * 0.3], [-dx * 0.3, -dy * 0.3], [0, 23], [0, -23], [w + 6, 0], [-w - 6, 0]].map(([p, q]) => inside(x + p, y + q));
    [x, y] = spots.find(free) || spots[0];
    c.fillStyle = '#fff';
    c.strokeStyle = color;
    c.lineWidth = 1;
    c.beginPath();
    if (c.roundRect) c.roundRect(x - w / 2, y - 10, w, 20, 4); else c.rect(x - w / 2, y - 10, w, 20);
    c.fill();
    c.stroke();
    c.fillStyle = color;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, x, y + 0.5);
    return [x, y, w];
  }

  /* ---------- 結果の表示 ---------- */

  function refresh(quick) {
    const old = result.routes;
    result = RP.check(model, items, { quick });
    if (quick) result.routes = old;
    if (view) view.setItems(items, result.seats);
    showTabs();
    showLines();
    if (!quick) { showRoutes(); showSpots(); save(); keepClear(); }
    redraw();
  }

  /* 室内で、立っている所に家具が来たらよける */
  function keepClear() {
    if (mode !== 'in') return;
    const [x, z] = RP.standAt(model, items, [me.x, me.z]);
    if (x !== me.x || z !== me.z) animate(me, { x, z }, 300);
  }

  function showTabs() {
    const html = items.map(i => {
      const lv = (result.items[i.id] || { level: 'ok' }).level;
      return '<button type="button" class="r3-tab" data-id="' + i.id + '" aria-pressed="' + (i.id === sel) + '" aria-label="' + esc(nameOf(i)) + '、' + SAY[lv] + '">' + stamp(lv) + esc(nameOf(i)) + '</button>';
    }).join('');
    if (el.tabs.dataset.html !== html) { el.tabs.innerHTML = html; el.tabs.dataset.html = html; }
  }

  function showLines() {
    const r = result.items[sel];
    if (!r) return;
    const html = r.lines.map(l => {
      const info = l.level === 'info';
      return '<li class="' + l.level + '">' + (info ? '<span class="tip" aria-hidden="true">i</span>' : stamp(l.level)) +
        '<span class="what">' + esc(l.label) + '</span><span class="val">' + esc(l.text) + '</span>' +
        '<span class="note">' + esc(l.note) + '</span></li>';
    }).join('');
    if (el.lines.dataset.html !== html) { el.lines.innerHTML = html; el.lines.dataset.html = html; }
  }

  function showCard() {
    const it = item(sel);
    const f = kindOf(it);
    $('r3-name').innerHTML = esc(titleOf(it)) + ' <small>' + it.w + '×' + it.d + 'cm</small>';
    $('r3-rot-name').textContent = f.name;
    $('r3-size').innerHTML = f.sizes.map(s => '<option value="' + s.id + '"' + (s.id === it.size ? ' selected' : '') + '>' + esc(s.label) + '</option>').join('') +
      '<option value="own"' + (it.size === 'own' ? ' selected' : '') + '>自分で寸法を入れる</option>';
    $('r3-custom').hidden = it.size !== 'own';
    $('r3-w').value = it.w;
    $('r3-d').value = it.d;
    $('r3-h').value = it.h;
    $('r3-seats').hidden = !it.seats;
    document.querySelectorAll('#r3-seats button').forEach(b => b.setAttribute('aria-checked', String(+b.dataset.n === it.seats)));
    $('r3-remove').hidden = it.id !== 'bed2';
    $('r3-add').hidden = it.type !== 'bed' || !!item('bed2');
    showSpots();
    showLines();
  }

  function showSpots() {
    const it = item(sel);
    const html = kindOf(it).spots.filter(s => !s.tableOnly).map(s => {
      const t = RP.trySpot(model, items, it, s);
      const here = Math.abs(t.item.x - it.x) < 1.5 && Math.abs(t.item.y - it.y) < 1.5 && (it.type === 'table' ? (s.rot - it.rot) % 180 === 0 : s.rot === it.rot);
      return '<button type="button" class="r3-spot" data-spot="' + s.id + '" aria-pressed="' + here + '" aria-label="' + esc(s.label) + '、' + SAY[t.level] + '">' + stamp(t.level) + esc(s.label) + '</button>';
    }).join('');
    if (el.spots.dataset.html !== html) { el.spots.innerHTML = html; el.spots.dataset.html = html; }
  }

  function showRoutes() {
    const html = result.routes.map(r => '<li class="' + r.level + '"><button type="button" data-route="' + r.id + '" aria-pressed="' + (r.id === route) + '">' +
      stamp(r.level) + '<span>' + esc(r.label) + '</span><span class="val">' + (r.width <= 0 ? '通れない' : r.width >= 120 ? '120cm以上' : RP.cm(r.width)) + '</span></button></li>').join('');
    if (el.routes.dataset.html !== html) { el.routes.innerHTML = html; el.routes.dataset.html = html; }
  }

  /* 置けるか一覧：ほかの家具がないときの結果 */
  function showMatrix() {
    $('r3-matrix').innerHTML = plan.start.map(([t]) => {
      const f = plan.furniture[t];
      const stampOf = (s, p) => { const it = make(t, t, s.id); return RP.trySpot(model, [it], it, p); };
      const data = (s, p, r) => ' data-type="' + t + '" data-size="' + s.id + '" data-spot="' + p.id + '" aria-label="' + esc(p.label + '、' + s.label + '、' + SAY[r.level]) + '"';
      /* 大きさが1つだけの家具は、表にせず場所だけを並べる */
      if (f.sizes.length === 1) {
        const s = f.sizes[0];
        return '<h3 class="r3-one">' + esc(f.title || f.name) + ' <small>' + s.w + '×' + s.d + ' cm</small></h3><div class="r3-spots">' + f.spots.map(p => {
          const r = stampOf(s, p);
          return '<button type="button" class="r3-spot"' + data(s, p, r) + '>' + stamp(r.level) + esc(p.label) + '</button>';
        }).join('') + '</div>';
      }
      const short = s => (/（(.+)）/.exec(s.label) || [0, s.label])[1];
      const nook = t === 'fridge' ? 2 : 3;
      return '<table class="r3-matrix"><caption>' + esc(f.title || f.name) + ' <small>幅×奥行 cm</small></caption><thead><tr><td></td>' +
        f.sizes.map(s => '<th scope="col">' + esc(short(s).split('×').slice(0, nook === 2 ? 2 : 3).join('×')) + '</th>').join('') + '</tr></thead><tbody>' +
        f.spots.map(p => '<tr><th scope="row">' + esc(p.label) + '</th>' + f.sizes.map(s => {
          const r = stampOf(s, p);
          return '<td><button type="button"' + data(s, p, r) + '>' + stamp(r.level) + '</button></td>';
        }).join('') + '</tr>').join('') + '</tbody></table>';
    }).join('');
  }

  /* ---------- 家具を動かす ---------- */

  function select(id, opt) {
    const o = opt || {};
    sel = id;
    touched = true;
    if (route) { route = null; showRoutes(); }
    showTabs();
    showCard();
    if (o.look !== false) lookAt(item(id), o.tapped);
    redraw();
  }

  function lookAt(it, tapped) {
    const rm = RP.roomAt(model, it.x, it.y);
    const id = rm && rm.place ? rm.id : 'ldk';
    if (mode === 'in') {
      const e = plan.eyes.find(q => q.room === id);
      if (e) stand(e.id);
    } else if (focus !== id || (!tapped && mode === 'iso' && seenShare(it, pose().eye) < 0.7)) goTo(id);      // 壁に隠れているときは、見える向きに回る
  }

  function moveTo(it, x, y) {
    const p = RP.settle(model, items, it, x, y, 900);
    if (!p) return false;
    const q = RP.snap(model, items, it, p.x, p.y, 7);
    it.x = q.x;
    it.y = q.y;
    return true;
  }

  /* 位置と向きはすぐに決めておき、見た目だけを前の所からなめらかに動かす */
  const shown = it => { const m = motion[it.id] || { x: 0, y: 0, spin: 0 }; return { x: it.x + m.x, y: it.y + m.y, rot: it.rot + m.spin }; };
  function glide(it, from, ms) {
    const m = motion[it.id] || (motion[it.id] = {});
    Object.assign(m, { x: from.x - it.x, y: from.y - it.y, spin: ((from.rot - it.rot) % 360 + 540) % 360 - 180 });
    animate(m, { x: 0, y: 0, spin: 0 }, ms, () => { delete motion[it.id]; });
  }

  const stopGlide = id => { tweens = tweens.filter(t => t.obj !== motion[id]); delete motion[id]; };

  function useSpot(it, spot) {
    const t = RP.trySpot(model, items, it, spot);
    if (!RP.fits(model, items.map(q => q.id === it.id ? t.item : q), t.item)) { say('そこには入りません。先に置いてある家具を動かしてください。'); return false; }
    const from = shown(it);
    Object.assign(it, { x: t.item.x, y: t.item.y, rot: spot.rot });
    route = null;
    refresh();
    glide(it, from, 380);
    lookAt(it);
    return true;
  }

  function setSize(it, w, d, h, id) {
    const old = { w: it.w, d: it.d, h: it.h, size: it.size };
    say('');
    Object.assign(it, { w, d, h, size: id });
    if (!moveTo(it, it.x, it.y)) { Object.assign(it, old); say('その大きさはこの部屋に入りません'); }
    showCard();
    refresh();
  }

  function rotate() {
    const it = item(sel);
    const from = shown(it);
    const old = it.rot;
    const seats = JSON.stringify(result.seats);
    /* 壁に付いている側は、付いたまま回す（4回回すと元の位置に戻る） */
    const r = RP.rectOf(it);
    const on = {};
    RP.gaps(model, items, it).forEach(g => { on[g.side] = g.gap <= 3; });
    it.rot = (it.rot + 90) % 360;
    const [w, d] = RP.sizeOf(it);
    const x = on.left === on.right ? it.x : on.left ? r[0] + w / 2 : r[2] - w / 2;
    const y = on.top === on.bottom ? it.y : on.top ? r[1] + d / 2 : r[3] - d / 2;
    if (!moveTo(it, x, y)) { it.rot = old; say('ここでは回せません'); return; }
    touched = true;
    refresh();
    glide(it, from, 280);
    if (it.type === 'table' && it.w === it.d && JSON.stringify(result.seats) === seats) say('正方形の机なので、ここでは回しても置き方は同じです', 2600);
  }

  function nudge(dir, step) {
    const it = item(sel);
    const yaw = mode === 'in' ? me.yaw : cam.yaw;
    const v = { left: [-Math.cos(yaw), Math.sin(yaw)], right: [Math.cos(yaw), -Math.sin(yaw)], up: [-Math.sin(yaw), -Math.cos(yaw)], down: [Math.sin(yaw), Math.cos(yaw)] }[dir];
    const d = Math.abs(v[0]) > Math.abs(v[1]) ? [Math.sign(v[0]), 0] : [0, Math.sign(v[1])];
    const to = Object.assign({}, it, { x: it.x + d[0] * step, y: it.y + d[1] * step });
    touched = true;
    if (!RP.fits(model, items, to)) { say('これ以上は壁や家具に当たります', 1400); return; }
    it.x = to.x;
    it.y = to.y;
    refresh();
  }

  /* ---------- 室内を歩く ---------- */

  function stand(id) {
    const e = plan.eyes.find(q => q.id === id) || plan.eyes[0];
    eyeId = e.id;
    tweens = tweens.filter(t => t.obj !== me);
    [me.x, me.z] = RP.standAt(model, items, e.at);
    me.yaw = Math.atan2(-(e.look[0] - e.at[0]), -(e.look[1] - e.at[1]));
    me.pitch = -9 * RAD;
    widen();
    showEyes();
    redraw();
  }

  /* 縦長の画面でも横が狭くならない視野にする */
  function widen() {
    me.fov = clamp(2 * Math.atan(Math.tan(38 * RAD) / Math.max(0.7, box.w / box.h)), 48 * RAD, 82 * RAD);
  }

  function showEyes() {
    el.eyes.innerHTML = plan.eyes.map(e => '<button type="button" data-eye="' + e.id + '" aria-pressed="' + (e.id === eyeId) + '">' + esc(e.label) + '</button>').join('');
  }

  function setMode(m) {
    if (m === mode) return;
    const was = mode;
    mode = m;
    document.querySelectorAll('.r3-modes button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
    el.stage.classList.toggle('is-in', m === 'in');
    el.eyes.hidden = m !== 'in';
    route = null;
    showRoutes();
    if (m === 'in') {
      const rm = touched ? RP.roomAt(model, item(sel).x, item(sel).y) : null;
      const e = plan.eyes.find(q => rm && q.room === rm.id) || plan.eyes[0];
      stand(e.id);
      say('なぞると見回せます。床を押すとそこへ歩きます。', 3600);
    } else {
      if (was === 'in') Object.assign(cam, m === 'top' ? { yaw: TOP.yaw, tilt: TOP.tilt } : { yaw: ISO.yaw, tilt: ISO.tilt });
      goTo(focus, { jump: was === 'in' });
      say('');
    }
    redraw();
  }

  /* ---------- 指とマウス ---------- */

  function rayAt(px, py) {
    const p = pose();
    const b = RV.basis(p.yaw, p.pitch);
    const t = Math.tan(p.fov / 2);
    const x = (px / box.w * 2 - 1) * t * box.w / box.h;
    const y = (1 - py / box.h * 2) * t;
    const d = [0, 1, 2].map(k => b.f[k] + b.r[k] * x + b.u[k] * y);
    return { o: p.eye, d };
  }

  function floorAt(px, py) {
    const r = rayAt(px, py);
    if (r.d[1] > -0.02) return null;
    const t = -r.o[1] / r.d[1];
    return [r.o[0] + r.d[0] * t, r.o[2] + r.d[2] * t];
  }

  function pick(px, py) {
    const r = rayAt(px, py);
    const e = [0, 1, 2].map(k => r.o[k] + r.d[k] * 9000);
    let best = null;
    const test = (rect, h, id, pad) => {
      const q = [rect[0] - pad, rect[1] - pad, rect[2] + pad, rect[3] + pad];
      let t0 = 0;
      let t1 = 1;
      for (const [o, d, a, b] of [[r.o[0], e[0] - r.o[0], q[0], q[2]], [r.o[1], e[1] - r.o[1], 0, h], [r.o[2], e[2] - r.o[2], q[1], q[3]]]) {
        const p = (a - o) / d;
        const s = (b - o) / d;
        t0 = Math.max(t0, Math.min(p, s));
        t1 = Math.min(t1, Math.max(p, s));
      }
      if (t0 <= t1 && (!best || t0 < best.t)) best = { t: t0, id };
    };
    const pad = clamp(cam.dist / box.h * 5, 2, 14);
    items.forEach(i => test(RP.rectOf(i), i.h, i.id, pad));
    result.seats.forEach(s => test([s.x - 22, s.y - 22, s.x + 22, s.y + 22], 78, s.of, 0));
    if (!best) return null;
    /* 壁や扉の向こうにある物はつかまない */
    const hit = r.o.map((v, k) => v + (e[k] - v) * Math.max(0, best.t - 1e-4));
    return solids().some(q => crosses(r.o, hit, q)) ? null : best.id;
  }

  const ptr = new Map();
  let act = null;
  let pending = null;

  const local = e => { const r = el.gl.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  function pinchState() {
    const [a, b] = [...ptr.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function pan(dx, dy) {
    const k = cam.dist * 2 * Math.tan(cam.fov / 2) / box.h;
    const s = Math.max(0.4, Math.sin(cam.tilt));
    cam.x -= Math.cos(cam.yaw) * dx * k + Math.sin(cam.yaw) * dy * k / s;
    cam.z -= -Math.sin(cam.yaw) * dx * k + Math.cos(cam.yaw) * dy * k / s;
    cam.x = clamp(cam.x, -200, 1100);
    cam.z = clamp(cam.z, -100, 600);
  }

  function zoom(k) {
    if (mode === 'in') me.fov = clamp(me.fov * k, 30 * RAD, 90 * RAD);
    else cam.dist = clamp(cam.dist * k, 260 / Math.tan(cam.fov / 2) / 2, 3200 / Math.tan(cam.fov / 2) / 2);
  }

  function bindStage() {
    const g = el.gl;
    g.addEventListener('pointerdown', e => {
      if (!view) return;
      if (e.pointerType === 'mouse' && e.button === 1) return;
      try { g.setPointerCapture(e.pointerId); } catch (x) { /* なくても動く */ }
      const p = local(e);
      ptr.set(e.pointerId, p);
      tweens = tweens.filter(t => t.obj !== cam);
      if (ptr.size === 2) {
        if (act && act.type === 'item' && act.moved) refresh();
        act = { type: 'pinch', last: pinchState() };
        return;
      }
      if (ptr.size > 2) return;
      const id = mode === 'in' || e.button === 2 ? null : pick(p.x, p.y);
      if (id) {
        const it = item(id);
        const f = floorAt(p.x, p.y) || [it.x, it.y];
        act = { type: 'item', id, off: [it.x - f[0], it.y - f[1]], start: p, moved: false };
      } else act = { type: e.button === 2 ? 'pan' : 'turn', start: p, last: p, moved: false, time: performance.now() };
    });
    g.addEventListener('pointermove', e => {
      if (!view) return;
      const p = local(e);
      if (!ptr.has(e.pointerId)) {
        if (e.pointerType === 'mouse') g.classList.toggle('is-item', mode !== 'in' && !!pick(p.x, p.y));
        return;
      }
      ptr.set(e.pointerId, p);
      if (!act) return;
      if (act.type === 'pinch') {
        if (ptr.size < 2) return;
        const s = pinchState();
        zoom(act.last.d / s.d);
        if (mode !== 'in') pan(s.x - act.last.x, s.y - act.last.y);
        act.last = s;
        redraw();
        return;
      }
      if (!act.moved) {
        if (Math.hypot(p.x - act.start.x, p.y - act.start.y) < 6) return;
        act.moved = true;
        say('');
        if (act.type === 'item') { stopGlide(act.id); if (sel !== act.id) select(act.id, { look: false }); touched = true; if (route) { route = null; showRoutes(); } }
      }
      if (act.type === 'item') {
        pending = p;
        if (!act.busy) {
          act.busy = true;
          requestAnimationFrame(dragStep);
        }
        return;
      }
      const dx = p.x - act.last.x;
      const dy = p.y - act.last.y;
      act.last = p;
      if (act.type === 'pan') pan(dx, dy);
      else if (mode === 'in') {
        const k = 2 * Math.tan(me.fov / 2) / box.h;
        me.yaw += dx * k;
        me.pitch = clamp(me.pitch + dy * k, -70 * RAD, 50 * RAD);
      } else if (mode === 'top') pan(dx, dy);
      else {
        cam.yaw -= dx * 0.0075;
        cam.tilt = clamp(cam.tilt + dy * 0.006, 30 * RAD, 86 * RAD);
      }
      redraw();
    });
    const end = e => {
      if (!ptr.has(e.pointerId)) return;
      const p = local(e);
      ptr.delete(e.pointerId);
      const a = act;
      if (ptr.size) {
        /* 2本指から1本に戻ったら、そのまま回す操作につなぐ */
        const q = [...ptr.values()][0];
        act = { type: 'turn', start: q, last: q, moved: true };
        return;
      }
      act = null;
      pending = null;
      if (!a) return;
      if (a.type === 'item') {
        if (!a.moved) select(a.id, { tapped: true });
        else { refresh(); if (focus) { const rm = RP.roomAt(model, item(a.id).x, item(a.id).y); if (rm && rm.place && rm.id !== focus) goTo(rm.id); } }
      } else if (a.type === 'turn' && !a.moved && mode === 'in' && e.type === 'pointerup') {
        const f = floorAt(p.x, p.y);
        if (f) {
          const to = RP.walkTo(model, items, [me.x, me.z], f);
          if (RP.doorBetween(model, to, f)) say('扉は閉まっています。ほかの部屋へは下のボタンで移れます。', 3200);
          eyeId = null;
          showEyes();
          animate(me, { x: to[0], z: to[1] }, clamp(Math.hypot(to[0] - me.x, to[1] - me.z) * 2.4, 200, 900));
        }
      }
    };
    g.addEventListener('pointerup', end);
    g.addEventListener('pointercancel', end);
    g.addEventListener('contextmenu', e => e.preventDefault());
    g.addEventListener('wheel', e => {
      e.preventDefault();
      zoom(Math.exp(clamp(e.deltaY, -80, 80) * 0.0022));
      redraw();
    }, { passive: false });
    g.addEventListener('keydown', e => {
      const dir = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key];
      if (dir) { e.preventDefault(); nudge(dir, e.shiftKey ? 10 : 1); }
      if (e.key === 'r' || e.key === 'R') rotate();
    });
    /* iOS のページ拡大が割り込まないように */
    el.stage.addEventListener('gesturestart', e => e.preventDefault());
  }

  function dragStep() {
    if (!act || act.type !== 'item' || !pending) { if (act) act.busy = false; return; }
    act.busy = false;
    const it = item(act.id);
    const f = floorAt(pending.x, pending.y);
    if (!f) return;
    moveTo(it, f[0] + act.off[0], f[1] + act.off[1]);
    refresh(true);
  }

  /* ---------- ボタン ---------- */

  function bindPanel() {
    document.querySelector('.r3-modes').addEventListener('click', e => { const b = e.target.closest('button'); if (b && view) setMode(b.dataset.mode); });
    $('r3-all').addEventListener('click', () => { focus = null; goTo(null); });
    el.eyes.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { stand(b.dataset.eye); say(''); } });
    el.tabs.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) select(b.dataset.id);
    });
    /* 2台目のベッドは、1台目のない部屋に置く */
    $('r3-add').addEventListener('click', () => {
      const first = item('bed');
      const it = make('bed', 'bed2', first.size === 'own' ? null : first.size);
      const used = (RP.roomAt(model, first.x, first.y) || {}).id;
      const list = plan.furniture.bed.spots.filter(s => !s.tableOnly).map(s => ({ s, t: RP.trySpot(model, items.concat(it), it, s) })).filter(q => q.t.level !== 'ng');
      const ok = list.find(q => (RP.roomAt(model, q.t.item.x, q.t.item.y) || {}).id !== used) || list[0];
      if (!ok) { say('ベッドのない部屋の家具を動かすと、もう1台置けます', 3200); return; }
      items.push(Object.assign(it, { x: ok.t.item.x, y: ok.t.item.y, rot: ok.s.rot }));
      select('bed2');
      refresh();
    });
    $('r3-remove').addEventListener('click', () => { items = items.filter(i => i.id !== 'bed2'); select('bed'); refresh(); });
    $('r3-rot').addEventListener('click', rotate);
    $('r3-size').addEventListener('change', e => {
      const it = item(sel);
      touched = true;
      if (e.target.value === 'own') { it.size = 'own'; showCard(); refresh(); $('r3-w').focus(); return; }
      const s = kindOf(it).sizes.find(q => q.id === e.target.value);
      setSize(it, s.w, s.d, s.h, s.id);
    });
    ['w', 'd', 'h'].forEach(k => $('r3-' + k).addEventListener('change', () => {
      const it = item(sel);
      const read = (id, a, b, old) => { const v = parseFloat($(id).value); return isFinite(v) ? clamp(v, a, b) : old; };
      setSize(it, read('r3-w', 20, 260, it.w), read('r3-d', 20, 260, it.d), read('r3-h', 20, 230, it.h), 'own');
    }));
    $('r3-seats').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      item(sel).seats = +b.dataset.n;
      touched = true;
      showCard();
      refresh();
    });
    el.spots.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) { touched = true; const it = item(sel); useSpot(it, kindOf(it).spots.find(s => s.id === b.dataset.spot)); }
    });
    /* 押し続けると動き続ける。離したときの click では、もう1回動かさない */
    let hold = 0;
    let held = false;
    const stop = () => { clearInterval(hold); clearTimeout(hold); hold = 0; };
    document.querySelectorAll('.r3-nudge button').forEach(b => {
      b.addEventListener('pointerdown', () => { held = false; hold = setTimeout(() => { held = true; hold = setInterval(() => nudge(b.dataset.dir, 1), 60); }, 380); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => b.addEventListener(t, stop));
      b.addEventListener('click', () => { if (!held) nudge(b.dataset.dir, 1); held = false; });
    });
    el.routes.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      const spec = plan.routes.find(r => r.id === b.dataset.route);
      const on = b.getAttribute('aria-pressed') === 'true';
      if (mode === 'in') setMode('iso');
      route = on ? null : spec.id;
      goTo(spec.room, on ? null : { tilt: 77 * RAD });      // 道が壁に隠れにくいように、上のほうから見る
      refresh();
    });
    $('r3-matrix').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      const t = b.dataset.type;
      if (!item(t)) items = fill(items);
      const it = item(sel) && item(sel).type === t ? item(sel) : item(t);
      if (!it) { say('先に置いてある家具を動かしてください'); return; }
      const s = plan.furniture[t].sizes.find(q => q.id === b.dataset.size);
      const spot = plan.furniture[t].spots.find(q => q.id === b.dataset.spot);
      const old = { w: it.w, d: it.d, h: it.h, size: it.size };
      sel = it.id;
      touched = true;
      Object.assign(it, { w: s.w, d: s.d, h: s.h, size: s.id });
      if (!useSpot(it, spot)) { Object.assign(it, old); refresh(); }
      showTabs();
      showCard();
    });
    $('r3-share').addEventListener('click', async () => {
      const url = location.origin + location.pathname + '#' + encode();
      try {
        if (navigator.share) { await navigator.share({ title: document.title, url }); return; }
        await navigator.clipboard.writeText(url);
        $('footnote').textContent = 'リンクをコピーしました。';
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        $('footnote').textContent = 'このリンクを送ってください：' + url;
      }
    });
    $('r3-reset').addEventListener('click', () => {
      items = defaults();
      sel = 'table';
      route = null;
      touched = false;
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      showCard();
      refresh();
      if (mode !== 'in') { focus = null; goTo(null); }
      if (window.innerWidth < 900) window.scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' });
    });
    window.addEventListener('hashchange', () => { if (!decode(location.hash)) return;
      items = restore();
      if (!item(sel)) sel = 'table';
      showCard();
      refresh();
    });
  }

  /* ---------- はじめる ---------- */

  function resize() {
    const r = el.stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(el.stage.clientHeight));
    if (w === box.w && h === box.h && dpr === box.dpr) return;
    const first = box.w === 1;
    const grew = Math.abs(w - box.w) > 2 || Math.abs(h - box.h) > 90;
    box = { w, h, dpr };
    [el.gl, el.over].forEach(c => { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); });
    if (first || grew) { if (mode === 'in') widen(); else goTo(focus, first ? { jump: true } : { jump: true, yaw: cam.yaw }); }      // 室内では、歩いた先から動かさない
    /* 大きさを変えるとキャンバスが消えるので、すぐ描く */
    if (view) { setCuts(); draw(); }
  }

  function start() {
    try {
      view = new RV.View(el.gl, model, stat);
      if (!view.gl) view = null;
    } catch (e) {
      view = null;
      if (window.console) console.error(e);
    }
    if (!view) {
      /* 3Dが使えない端末では、真上の図だけにする（一度3Dを試したキャンバスは使い回せない） */
      const c = el.gl.cloneNode(false);
      el.gl.replaceWith(c);
      el.gl = c;
      view = new RV.FlatView(c, model);
      mode = 'top';
      el.stage.classList.add('is-flat');
      goTo(focus, { jump: true });
    }
    if (light) view.setLight(light);
    view.setItems(items, result.seats);
    redraw();
  }

  async function main() {
    const res = await fetch(document.body.dataset.plan, { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    plan = await res.json();
    model = RP.prepare(plan);
    stat = RP.buildStatic(model);
    stat.size = RP.packLight(stat.faces, RP.LIGHT.texel, RP.LIGHT.width);
    items = restore();
    if (location.hash) touched = true;
    $('lede').textContent = plan.name + 'の' + plan.layout + 'に家具を置いて、入るか・通れるかを確かめられます。';
    readColors();
    result = RP.check(model, items, {});
    resize();
    start();
    showEyes();
    showTabs();
    showCard();
    showRoutes();
    showMatrix();
    bindPanel();
    bindStage();
    $('r3-all').hidden = true;
    if (el.stage.classList.contains('is-flat')) say('この端末では3Dを表示できないため、真上からの図で表示しています。', 6000);
    else say('家具はなぞって動かせます。ほかの所をなぞると回り、2本指で拡大します。', 6000);
    document.addEventListener('pointerdown', () => say(''), { once: true, capture: true });

    new ResizeObserver(resize).observe(el.stage);
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readColors(); redraw(); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(redraw);
    el.gl.addEventListener('webglcontextlost', e => { e.preventDefault(); view = null; });
    el.gl.addEventListener('webglcontextrestored', start);

    /* 明るさの画像。寸法を変えて画像が古いときは使わない */
    if (plan.lightMark === RP.fingerprint(stat.faces)) {
      const img = new Image();
      img.src = 'data/room3d/' + plan.light + '?m=' + plan.lightMark;
      await img.decode();
      light = img;
      if (view && view.setLight(img)) { view.setItems(items, result.seats); redraw(); }
    }
  }

  main().catch(e => {
    if (window.console) console.error(e);
    if (!plan) $('lede').textContent = '部屋のデータを読み込めませんでした。ページを再読み込みしてください。';
  });
})();
