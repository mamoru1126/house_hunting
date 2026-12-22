/* 部屋の3D：寸法データから部屋を組み立てる・家具が置けるかを計算する
   画面に依存しない計算だけを置く。ページ（room3d.html）と tools/room3d/ の両方から使う。
   単位は cm。平面は x が右、y が下（図と同じ向き）。3D では x→X、y→Z、高さ→Y。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RoomPlan = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* 判定の目安（cm） */
  const RULE = {
    pass: 60, passNear: 50,          // 通路
    chair: 75, chairNear: 60,        // 椅子を引いて座る
    behind: 100,                     // 座っている人の後ろを通る
    bedSide: 50, bedSideNear: 40,    // ベッドの乗り降り
    closet: 70, closetNear: 50,      // クローゼットの前
    fridge: 90, fridgeNear: 60,      // 冷蔵庫の前
    carry: 10, carryNear: 3,         // 搬入の余裕
    skin: 1                          // 壁とのすきま（巾木のぶん）
  };

  /* 明るさの画像の細かさ（cm/画素）・横幅・明るさの上限・露出・空の明るさ */
  const LIGHT = { texel: 4, width: 1024, range: 2.4, expose: 3, sky: 3.4 };

  /* ---------- 小さな道具 ---------- */

  const mid = (a, b) => (a + b) / 2;
  const inRect = (r, x, y) => x > r[0] && x < r[2] && y > r[1] && y < r[3];
  const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);
  const round1 = v => Math.round(v * 10) / 10;

  /* 区間の引き算：a から b を除いた残り */
  function subtract(a, b) {
    let rest = a.map(v => v.slice());
    b.forEach(([b0, b1]) => {
      const next = [];
      rest.forEach(([a0, a1]) => {
        if (b1 <= a0 || b0 >= a1) { next.push([a0, a1]); return; }
        if (b0 > a0) next.push([a0, b0]);
        if (b1 < a1) next.push([b1, a1]);
      });
      rest = next;
    });
    return rest;
  }

  /* ---------- 部屋の下ごしらえ ---------- */

  function headOf(plan, o) {
    if (o.kind === 'step') return plan.height.ceiling;
    const top = o.kind === 'wide' ? 4 : o.kind === 'closet' ? 3 : (o.frame || 0);   // 上枠のぶん
    return (o.head || plan.height.door) + top;
  }

  function prepare(plan) {
    const H = plan.height.ceiling;
    const xs = new Set();
    const ys = new Set();
    const add = r => { xs.add(r[0]); xs.add(r[2]); ys.add(r[1]); ys.add(r[3]); };
    plan.outline.forEach(add);
    plan.rooms.forEach(r => r.rects.forEach(add));
    plan.walls.forEach(add);
    plan.openings.forEach(o => add(o.rect));
    plan.wallGroups.forEach(g => add(g.rect));
    const X = [...xs].sort((a, b) => a - b);
    const Y = [...ys].sort((a, b) => a - b);
    const nx = X.length - 1;
    const ny = Y.length - 1;

    /* 図を格子に分けて、部屋・開口・壁・外に分ける */
    const cells = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const cx = mid(X[i], X[i + 1]);
        const cy = mid(Y[j], Y[j + 1]);
        const cell = { i, j, rect: [X[i], Y[j], X[i + 1], Y[j + 1]], type: 'out', solid: [], group: -1 };
        const room = plan.rooms.find(r => r.rects.some(q => inRect(q, cx, cy)));
        const open = plan.openings.find(o => inRect(o.rect, cx, cy));
        if (plan.walls.some(w => inRect(w, cx, cy))) cell.type = 'wall';
        else if (room) { cell.type = 'room'; cell.room = room; }
        else if (open) { cell.type = 'open'; cell.open = open; }
        else if (plan.outline.some(q => inRect(q, cx, cy))) cell.type = 'wall';
        if (cell.type === 'wall') cell.solid = [[0, H]];
        if (cell.type === 'open') {
          const head = headOf(plan, open);
          if (open.sill) cell.solid.push([0, open.sill]);
          if (head < H) cell.solid.push([head, H]);
        }
        if (cell.solid.length) {
          cell.group = plan.wallGroups.findIndex(g => inRect(g.rect, cx, cy));
          if (cell.group < 0) cell.group = plan.wallGroups.length;
        }
        cells.push(cell);
      }
    }
    const at = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny) ? null : cells[j * nx + i];

    /* 家具を置けない所（壁・水まわり・収納の中・廊下）と、人が歩けない所（室内の視点用）。
       扉を閉めたままなら引き戸は壁と同じ。開けたままなら通れるが、たたんだ収納の扉が部屋に出る */
    const far = 5000;
    const around = [[-far, -far, far, Y[0]], [-far, Y[ny], far, far], [-far, Y[0], X[0], Y[ny]], [X[nx], Y[0], far, Y[ny]]];
    const fixed = [plan.kitchen.rect.slice()].concat((plan.posts || []).map(p => p.slice()));
    const folded = plan.openings.filter(o => o.kind === 'closet').flatMap(foldedRects);
    const area = (open, leaves) => {
      const canPlace = c => c && ((c.type === 'room' && c.room.place) || (open && c.type === 'open' && c.open.kind === 'wide'));
      const canWalk = c => c && ((c.type === 'room' && (c.room.place || c.room.walk)) ||
        (c.type === 'open' && (c.open.kind === 'step' || (open && ['wide', 'door'].includes(c.open.kind)))));
      return {
        blocked: mergeCells(X, Y, nx, ny, (i, j) => !canPlace(at(i, j))).concat(around, fixed, leaves),
        shut: mergeCells(X, Y, nx, ny, (i, j) => !canWalk(at(i, j))).concat(fixed, leaves)
      };
    };
    const areas = { closed: area(false, []), open: area(true, folded), walls: area(true, []) };

    /* 視線をさえぎる壁の箱 [範囲, 下, 上]。床の線や家具が壁に隠れるかを調べるのに使う */
    const walls = mergeCells(X, Y, nx, ny, (i, j) => at(i, j).type === 'wall').map(r => [r, 0, H]);
    plan.openings.forEach(o => {
      const head = headOf(plan, o);
      if (o.sill) walls.push([o.rect, 0, o.sill]);
      if (head < H) walls.push([o.rect, head, H]);
    });

    return setDoors({ plan, X, Y, nx, ny, cells, at, areas, walls, H }, 'closed');
  }

  /* 扉を常に閉める（closed）か、常に開ける（open）か。walls は扉を考えず壁だけを見るとき */
  function setDoors(model, state) {
    model.doors = state;
    model.area = model.areas[state];
    model.blocked = model.area.blocked;
    model.shut = model.area.shut;
    return model;
  }

  /* ---------- 扉の動き ---------- */

  const FOLD = 2.4;                 // 収納の折れ戸1枚の厚さ

  /* 収納の折れ戸：2枚で1組。4枚なら両わきに、2枚なら fold の側（書かなければ左か上）にたたむ。
     表の面は座標の小さいほう（部屋のある側）を向く */
  function foldPairs(o) {
    const r = o.rect;
    const alongX = (r[2] - r[0]) > (r[3] - r[1]);
    const a0 = alongX ? r[0] : r[1];
    const a1 = alongX ? r[2] : r[3];
    const n = o.leaves || 2;
    const dirs = n >= 4 ? [1, -1] : [['right', 'down'].includes(o.fold) ? -1 : 1];
    return { alongX, a0, a1, front: (alongX ? r[1] : r[0]) + 0.6, n, w: (a1 - a0) / n, pairs: dirs.map(dir => ({ dir, jamb: dir > 0 ? a0 : a1 })) };
  }

  /* たたんだ折れ戸が部屋に出る範囲 */
  function foldedRects(o) {
    const q = foldPairs(o);
    return q.pairs.map(p => {
      const e = p.jamb + p.dir * FOLD * 2;
      const a = [Math.min(p.jamb, e), Math.max(p.jamb, e)];
      return q.alongX ? [a[0], q.front - q.w, a[1], q.front] : [q.front - q.w, a[0], q.front, a[1]];
    });
  }

  /* 扉1枚の位置：t が 0 で閉、1 で開。平面で [cos, sin] だけ回してから [x, z] だけ動かす */
  function leafPose(l, t) {
    if (l.kind === 'slide') return { x: l.by[0] * t, z: l.by[1] * t, c: 1, s: 0 };
    const turn = (p, a) => [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a)];
    const a = l.turn * t * Math.PI / 2;
    const arm = turn([l.joint[0] - l.axis[0], l.joint[1] - l.axis[1]], a);
    /* 柱側の1枚は柱を軸に、もう1枚は1枚目の先を軸に逆へ回る */
    const [from, to, b] = l.first ? [l.axis, l.axis, a] : [l.joint, [l.axis[0] + arm[0], l.axis[1] + arm[1]], -a];
    const p = turn(from, b);
    return { x: to[0] - p[0], z: to[1] - p[1], c: Math.cos(b), s: Math.sin(b) };
  }

  /* 条件に合うマスを大きな長方形にまとめる */
  function mergeCells(X, Y, nx, ny, test) {
    const used = new Uint8Array(nx * ny);
    const out = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (used[j * nx + i] || !test(i, j)) continue;
        let i1 = i;
        while (i1 + 1 < nx && !used[j * nx + i1 + 1] && test(i1 + 1, j)) i1++;
        let j1 = j;
        for (;;) {
          if (j1 + 1 >= ny) break;
          let ok = true;
          for (let k = i; k <= i1; k++) if (used[(j1 + 1) * nx + k] || !test(k, j1 + 1)) { ok = false; break; }
          if (!ok) break;
          j1++;
        }
        for (let b = j; b <= j1; b++) for (let a = i; a <= i1; a++) used[b * nx + a] = 1;
        out.push([X[i], Y[j], X[i1 + 1], Y[j1 + 1]]);
      }
    }
    return out;
  }

  /* ---------- 立体（四角い面の集まり） ---------- */

  /* 面：p から u・v の2辺。u×v が表の向き */
  function faceList() {
    const faces = [];
    const push = (p, u, v, n, mat, col, group, extra) => {
      faces.push(Object.assign({ p, u, v, n, mat, col, group, lit: true }, extra));
    };
    /* 直方体。a=[x0,y0(平面),h0]、b=[x1,y1,h1]。skip は出さない面 */
    const box = (x0, y0, h0, x1, y1, h1, mat, col, group, opt) => {
      const o = opt || {};
      const skip = o.skip || '';
      const e = o.extra || {};
      const w = x1 - x0;
      const d = y1 - y0;
      const h = h1 - h0;
      if (!skip.includes('T')) push([x0, h1, y0], [0, 0, d], [w, 0, 0], [0, 1, 0], mat, col, group, e);
      if (!skip.includes('B') && h0 > 0.01) push([x0, h0, y0], [w, 0, 0], [0, 0, d], [0, -1, 0], mat, col, group, e);
      if (!skip.includes('E')) push([x1, h0, y1], [0, 0, -d], [0, h, 0], [1, 0, 0], mat, col, group, e);
      if (!skip.includes('W')) push([x0, h0, y0], [0, 0, d], [0, h, 0], [-1, 0, 0], mat, col, group, e);
      if (!skip.includes('S')) push([x0, h0, y1], [w, 0, 0], [0, h, 0], [0, 0, 1], mat, col, group, e);
      if (!skip.includes('N')) push([x1, h0, y0], [-w, 0, 0], [0, h, 0], [0, 0, -1], mat, col, group, e);
      if (!o.nocap) faces.caps.push({ r: [x0, y0, x1, y1], h0, h1, kind: mat === 'wood' ? 'wood' : 'part', col, group });
    };
    /* くぼみ（流し・浴槽の内側）：内向きの面 */
    const basin = (x0, y0, h0, x1, y1, h1, mat, col, group) => {
      const w = x1 - x0;
      const d = y1 - y0;
      const h = h1 - h0;
      push([x0, h0, y0], [0, 0, d], [w, 0, 0], [0, 1, 0], mat, col, group);
      push([x0, h0, y1], [0, 0, -d], [0, h, 0], [1, 0, 0], mat, col, group);
      push([x1, h0, y0], [0, 0, d], [0, h, 0], [-1, 0, 0], mat, col, group);
      push([x0, h0, y0], [w, 0, 0], [0, h, 0], [0, 0, 1], mat, col, group);
      push([x1, h0, y1], [-w, 0, 0], [0, h, 0], [0, 0, -1], mat, col, group);
    };
    faces.caps = [];
    return { faces, push, box, basin };
  }

  const COL = {
    white: [246, 243, 236],
    floor: [240, 235, 226],
    ceiling: [250, 248, 244],
    wood: [62, 43, 34],
    accent: [92, 71, 59],
    sash: [30, 30, 32],
    steel: [196, 199, 201],
    cabinet: [92, 79, 68],
    ext: [206, 201, 193],
    tile: [222, 210, 194],
    marble: [255, 255, 255],
    bath: [243, 241, 236],
    stripe: [122, 94, 74],
    mosaic: [160, 142, 128],
    concrete: [190, 191, 190],
    silver: [205, 206, 206],
    black: [26, 26, 28],
    fixture: [250, 249, 246],
    lamp: [255, 250, 240],
    capWall: [104, 107, 114]
  };

  /* 動かない物すべて */
  function buildStatic(model) {
    const { plan, cells, at, H } = model;
    const D = plan.height.door;
    const F = faceList();
    const { push, box, basin, faces } = F;
    const NG = plan.wallGroups.length;       // 壁に属さない物の組
    const group = id => { const k = plan.wallGroups.findIndex(g => g.id === id); return k < 0 ? NG : k; };

    /* --- 壁：マスの境目ごとに見える面だけ出し、同じ平面でつながる分は1枚にする --- */
    const runs = new Map();
    const wallMat = (nb, side) => {
      if (!nb || nb.type === 'out') return 'ext';
      if (nb.type === 'room') {
        const ac = (plan.accents || []).find(a => a.room === nb.room.id && a.side === side);
        if (ac) return ac.mat;
        return nb.room.wall || 'cloth';
      }
      return 'cloth';
    };
    const DIR = [
      { side: 'E', di: 1, dj: 0 },
      { side: 'W', di: -1, dj: 0 },
      { side: 'S', di: 0, dj: 1 },
      { side: 'N', di: 0, dj: -1 }
    ];
    /* side は「部屋から見てどちら側の壁か」。壁の右に部屋があれば、部屋の左（W）の壁 */
    const FROM_ROOM = { E: 'W', W: 'E', S: 'N', N: 'S' };
    cells.forEach(c => {
      if (!c.solid.length) return;
      DIR.forEach(d => {
        const nb = at(c.i + d.di, c.j + d.dj);
        const open = subtract(c.solid, nb ? nb.solid : []);
        if (!open.length) return;
        const mat = wallMat(nb, FROM_ROOM[d.side]);
        const vertical = d.di !== 0;
        const plane = vertical ? (d.di > 0 ? c.rect[2] : c.rect[0]) : (d.dj > 0 ? c.rect[3] : c.rect[1]);
        const s0 = vertical ? c.rect[1] : c.rect[0];
        const s1 = vertical ? c.rect[3] : c.rect[2];
        open.forEach(([h0, h1]) => {
          const key = [d.side, plane, h0, h1, mat, c.group].join('|');
          if (!runs.has(key)) runs.set(key, { side: d.side, plane, h0, h1, mat, group: c.group, seg: [] });
          runs.get(key).seg.push([s0, s1]);
        });
      });
    });
    runs.forEach(r => {
      r.seg.sort((a, b) => a[0] - b[0]);
      const merged = [];
      r.seg.forEach(s => {
        const last = merged[merged.length - 1];
        if (last && Math.abs(last[1] - s[0]) < 0.01) last[1] = s[1];
        else merged.push(s.slice());
      });
      const h = r.h1 - r.h0;
      const col = { cloth: COL.white, ext: COL.ext, accent: COL.accent, bath: COL.bath, stripe: COL.stripe, mosaic: COL.mosaic }[r.mat] || COL.white;
      const extra = r.mat === 'ext' ? { lit: false } : {};
      merged.forEach(([a, b]) => {
        const w = b - a;
        if (r.side === 'E') push([r.plane, r.h0, b], [0, 0, -w], [0, h, 0], [1, 0, 0], r.mat, col, r.group, extra);
        if (r.side === 'W') push([r.plane, r.h0, a], [0, 0, w], [0, h, 0], [-1, 0, 0], r.mat, col, r.group, extra);
        if (r.side === 'S') push([a, r.h0, r.plane], [w, 0, 0], [0, h, 0], [0, 0, 1], r.mat, col, r.group, extra);
        if (r.side === 'N') push([b, r.h0, r.plane], [-w, 0, 0], [0, h, 0], [0, 0, -1], r.mat, col, r.group, extra);
      });
    });
    /* 壁の切り口（低く切って見せるときのふた） */
    cells.forEach(c => c.solid.forEach(([h0, h1]) => {
      faces.caps.push({ r: c.rect, h0, h1, kind: 'wall', col: COL.capWall, group: c.group });
    }));

    /* --- 床と天井 --- */
    const floorCol = { wood: COL.floor, tile: COL.tile, marble: COL.marble, bath: COL.bath, plain: COL.fixture };
    const floorMat = { wood: 'floor', tile: 'tile', marble: 'marble', bath: 'plain', plain: 'plain' };
    const slab = (r, kind) => {
      push([r[0], 0, r[1]], [0, 0, r[3] - r[1]], [r[2] - r[0], 0, 0], [0, 1, 0], floorMat[kind], floorCol[kind], NG, { floor: true });
    };
    plan.rooms.forEach(rm => rm.rects.forEach(r => {
      slab(r, rm.floor);
      push([r[0], H, r[1]], [r[2] - r[0], 0, 0], [0, 0, r[3] - r[1]], [0, -1, 0], 'ceiling', COL.ceiling, NG, { ceiling: true });
    }));
    plan.openings.forEach(o => {
      const r = o.rect;
      const head = headOf(plan, o);
      const wet = o.kind === 'entrance';
      if (!o.sill) slab(r, wet ? 'tile' : 'wood');
      else {
        const g = groupAt(model, r);
        push([r[0], o.sill, r[1]], [0, 0, r[3] - r[1]], [r[2] - r[0], 0, 0], [0, 1, 0], 'plain', COL.white, g);
      }
      if (head < H) {
        push([r[0], head, r[1]], [r[2] - r[0], 0, 0], [0, 0, r[3] - r[1]], [0, -1, 0], 'cloth', COL.white, groupAt(model, r));
      }
    });

    /* --- 枠・扉・窓 --- */
    const glass = [];
    /* 動く扉は、面を閉めた形で並べて、どの扉の面かを leaf に書いておく */
    const leaves = [];
    const leaf = (g, move, make) => {
      const from = faces.length;
      const caps = faces.caps.length;
      make();
      for (let k = from; k < faces.length; k++) faces[k].leaf = leaves.length;
      leaves.push(Object.assign({ group: g, caps: faces.caps.splice(caps) }, move));
    };
    /* 横に動いて壁の中にしまう扉。枠の内側（a から b）でだけ見える */
    const slide = (alongX, by, a, b) => ({ kind: 'slide', by: alongX ? [by, 0] : [0, by], clip: [alongX ? 1 : 2, a - 0.3, b + 0.3] });
    plan.openings.forEach(o => {
      const r = o.rect;
      const g = groupAt(model, r);
      const alongX = (r[2] - r[0]) > (r[3] - r[1]);      // 横にのびる壁か
      const a0 = alongX ? r[0] : r[1];
      const a1 = alongX ? r[2] : r[3];
      const t0 = alongX ? r[1] : r[0];                    // 壁の厚みの向き
      const t1 = alongX ? r[3] : r[2];
      /* 壁の向きに合わせて置く直方体（a：壁に沿う向き、t：厚みの向き） */
      const put = (pa0, pt0, h0, pa1, pt1, h1, mat, col, opt) => {
        if (alongX) box(pa0, pt0, h0, pa1, pt1, h1, mat, col, g, opt);
        else box(pt0, pa0, h0, pt1, pa1, h1, mat, col, g, opt);
      };
      const f = o.frame || 0;
      const head = headOf(plan, o);

      if (o.kind === 'door' || o.kind === 'closed') {
        put(a0, t0 - 0.9, 0, a0 + f, t1 + 0.9, head, 'wood', COL.wood);
        put(a1 - f, t0 - 0.9, 0, a1, t1 + 0.9, head, 'wood', COL.wood);
        put(a0 + f, t0 - 0.9, head - f, a1 - f, t1 + 0.9, head, 'wood', COL.wood);
      }
      if (o.kind === 'door' || o.kind === 'closed') {
        const c = o.face || mid(t0, t1);
        const w = a1 - a0 - 2 * f;
        leaf(g, slide(alongX, ['left', 'up'].includes(o.slide) ? -w : w, a0 + f, a1 - f), () => doorLeaf(put, a0 + f, a1 - f, c - 1.6, c + 1.6, head - f));
      }
      if (o.kind === 'wide') {
        /* 大きな引き戸：上枠と、端の縦枠 */
        put(a0 - (o.corner ? 0.9 : 0), t0 - 0.9, D, a1, t1 + 0.9, D + 4, 'wood', COL.wood);
        put(a1 - 4, t0 - 0.9, 0, a1, t1 + 0.9, D, 'wood', COL.wood);
        const from = o.leafFrom != null ? o.leafFrom : a0;
        const n = o.leaves || 1;
        const w = (a1 - 4 - from) / n;
        for (let k = 0; k < n; k++) {
          const c = mid(t0, t1) + (k - (n - 1) / 2) * 4;
          leaf(g, slide(alongX, (n - k) * w, from, a1 - 4), () => doorLeaf(put, from + w * k - (k ? 3 : 0), from + w * (k + 1), c - 1.6, c + 1.6, D));
        }
      }
      if (o.kind === 'closet') {
        /* 収納の折れ戸 */
        const q = foldPairs(o);
        const { front: p0, n, w } = q;
        const lip = 0.15;                // 壁の面と重ならないように、枠を少し内側へ出す
        put(a0 - 3, t0 - 0.9, 0, a0 + lip, t0 + 3, D + 3, 'wood', COL.wood);
        put(a1 - lip, t0 - 0.9, 0, a1 + 3, t0 + 3, D + 3, 'wood', COL.wood);
        put(a0, t0 - 0.9, D, a1, t0 + 3, D + 3, 'wood', COL.wood);
        q.pairs.forEach(({ dir, jamb }) => [0, 1].forEach(k => {
          const lo = dir > 0 ? jamb + w * k : jamb - w * (k + 1);
          const at2 = (a, t) => alongX ? [a, t] : [t, a];
          leaf(g, {
            kind: 'fold', first: k === 0, turn: alongX ? -dir : dir,
            axis: at2(jamb, p0), joint: at2(jamb + dir * w, p0 + FOLD)
          }, () => {
            put(lo + 0.25, p0, 1, lo + w - 0.25, p0 + 1.4, D - 0.5, 'wood', COL.wood, { skip: alongX ? 'S' : 'E' });
            put(lo, p0 + 1.4, 0.5, lo + w, p0 + FOLD, D - 0.3, 'wood', [40, 28, 23]);
            const hx = jamb + dir * (w + 5);
            if (k) put(hx - 0.6, p0 - 2.4, 88, hx + 0.6, p0, 106, 'metal', COL.silver, { nocap: true });
          });
        }));
      }
      if (o.kind === 'step') {
        put(a0, t0, 0, a1, t1, 1.6, 'wood', COL.wood, { nocap: true });
      }
      if (o.kind === 'bathdoor') {
        put(a0, t0 - 0.8, 0, a0 + 4, t1 + 0.8, head, 'plain', COL.fixture);
        put(a1 - 4, t0 - 0.8, 0, a1, t1 + 0.8, head, 'plain', COL.fixture);
        put(a0 + 4, t0 - 0.8, head - 4, a1 - 4, t1 + 0.8, head, 'plain', COL.fixture);
        leaf(g, slide(alongX, -(a1 - a0 - 8), a0 + 4, a1 - 4), () => put(a0 + 4, mid(t0, t1) - 1, 0.5, a1 - 4, mid(t0, t1) + 1, head - 4, 'plain', [226, 232, 233]));
      }
      if (o.kind === 'entrance') {
        put(a0, t0, 0, a0 + f, t1, head, 'metal', COL.sash);
        put(a1 - f, t0, 0, a1, t1, head, 'metal', COL.sash);
        put(a0 + f, t0, head - f, a1 - f, t1, head, 'metal', COL.sash);
        put(a0 + f, t0 + 6, 0, a1 - f, t0 + 10, head - f, 'plain', [236, 231, 222]);
        put(a0 + f + 5, t0 + 10, 98, a0 + f + 7, t0 + 15, 104, 'metal', COL.silver, { nocap: true });
        put(a0 + f + 5, t0 + 13, 99, a0 + f + 18, t0 + 15, 103, 'metal', COL.silver, { nocap: true });
      }
      if (o.kind === 'glassdoor' || o.kind === 'sash' || o.kind === 'window') {
        const s = o.sill || 0;
        const m = mid(t0, t1);
        const e = 5;
        const dark = COL.sash;
        put(a0, m - 4, s, a0 + e, m + 4, head, 'metal', dark);
        put(a1 - e, m - 4, s, a1, m + 4, head, 'metal', dark);
        put(a0 + e, m - 4, s, a1 - e, m + 4, s + e, 'metal', dark);
        put(a0 + e, m - 4, head - e, a1 - e, m + 4, head, 'metal', dark);
        if (o.kind === 'glassdoor') {
          put(a0 + e, m - 2, s + e, a0 + e + 5, m + 2, head - e, 'metal', dark);
          put(a1 - e - 5, m - 2, s + e, a1 - e, m + 2, head - e, 'metal', dark);
        }
        if (o.kind !== 'window') put(a0 + e, m - 2.4, 72, a1 - e, m + 2.4, 80, 'metal', dark);
        if (o.clear > 100) put(mid(a0, a1) - 3, m - 3, s + e, mid(a0, a1) + 3, m + 3, head - e, 'metal', dark);
        glass.push(alongX
          ? { p: [a0 + e, s + e, m], u: [a1 - a0 - 2 * e, 0, 0], v: [0, head - s - 2 * e, 0], n: [0, 0, 1], group: g }
          : { p: [m, s + e, a1 - e], u: [0, 0, -(a1 - a0 - 2 * e)], v: [0, head - s - 2 * e, 0], n: [1, 0, 0], group: g });
      }
    });
    (plan.posts || []).forEach(p => box(p[0], p[1], 0, p[2], p[3], D, 'wood', COL.wood, group('ldk-r2')));

    /* --- キッチン --- */
    const round = [];                        // 円柱など（明るさの画像を使わない小物）
    {
      const k = plan.kitchen;
      const [x0, y0, x1, y1] = k.rect;
      const yb = y0 + k.work;
      const top = k.top;
      box(x0, y0 + 6, 0, x1 - 3, yb, 10, 'plain', COL.black, NG, { nocap: true });
      box(x0, y0 + 2.2, 10, x1 - 3, yb, top - 3, 'plain', COL.cabinet, NG, { skip: 'T', nocap: true });
      const parts = [0.2, 0.4, 0.6, 0.8, 1].map(t => x0 + (x1 - 3 - x0) * t);
      let left = x0;
      parts.forEach((right, i) => {
        if (i === 0 || i === 1) {
          box(left + 0.3, y0 + 0.4, 12, right - 0.3, y0 + 2.2, 58, 'plain', COL.cabinet, NG, { nocap: true });
        } else {
          box(left + 0.3, y0 + 0.4, 12, right - 0.3, y0 + 2.2, top - 4, 'plain', COL.cabinet, NG, { nocap: true });
        }
        left = right;
      });
      box(x0 + 0.5, y0 + 0.4, 59, x0 + (x1 - 3 - x0) * 0.4 - 0.3, y0 + 2.2, top - 4, 'metal', COL.black, NG, { nocap: true });
      box(x0 + 12, y0 - 1.6, 74, x0 + 66, y0 + 0.4, 76, 'metal', COL.silver, NG, { nocap: true });
      /* 天板（流しの穴をあけて4枚） */
      const s = [x0 + 116, y0 + 9, x0 + 180, y0 + 52];
      const slabTop = (a, b, c, d) => box(a, b, top - 3, c, d, top, 'metal', COL.steel, NG, { nocap: true });
      slabTop(x0, y0 - 0.6, s[0], yb);
      slabTop(s[2], y0 - 0.6, x1, yb);
      slabTop(s[0], y0 - 0.6, s[2], s[1]);
      slabTop(s[0], s[3], s[2], yb);
      basin(s[0], s[1], top - 20, s[2], s[3], top - 0.2, 'metal', [170, 173, 175], NG);
      round.push({ kind: 'cyl', c: [mid(s[0], s[2]), y0 + 58], r: 1.6, h0: top, h1: top + 26, col: COL.silver, group: NG, mat: 'metal' });
      box(mid(s[0], s[2]) - 1.2, y0 + 38, top + 24, mid(s[0], s[2]) + 1.2, y0 + 58, top + 26.4, 'metal', COL.silver, NG, { nocap: true });
      /* コンロと換気扇 */
      box(x0 + 9, y0 + 7, top, x0 + 69, y0 + 54, top + 1, 'gloss', COL.black, NG, { nocap: true });
      [[24, 21, 9], [54, 21, 9], [39, 42, 7]].forEach(([dx, dy, rr]) => {
        round.push({ kind: 'cyl', c: [x0 + dx, y0 + dy], r: rr, h0: top + 1, h1: top + 3.2, col: [44, 44, 46], group: NG, mat: 'metal' });
        round.push({ kind: 'cyl', c: [x0 + dx, y0 + dy], r: 3.4, h0: top + 1, h1: top + 3.6, col: [120, 116, 108], group: NG, mat: 'metal' });
      });
      box(x0 + 1, y0 + 4, 160, x0 + 74, yb - 6, 168, 'metal', COL.steel, group('W'), { nocap: true });
      box(x0 + 16, y0 + 14, 168, x0 + 58, yb - 16, H, 'plain', COL.fixture, group('W'), { skip: 'TW', nocap: true });
      push([x0 + 16, H - 0.2, y0 + 14], [0, 0, k.work - 30], [42, 0, 0], [0, 1, 0], 'plain', COL.capWall, group('W'), { lit: false });
      /* ダイニング側の腰壁と木の笠木 */
      box(x0, yb, 0, x1 - 3, y1 - 1.5, k.counter - 3, 'cloth', COL.white, NG, { skip: 'WT', nocap: true });
      box(x0, yb - 1.5, k.counter - 3, x1, y1, k.counter, 'wood', COL.wood, NG, { skip: 'W', nocap: true });
      box(x1 - 3, yb - 1.5, 0, x1, y1, k.counter - 3, 'wood', COL.wood, NG, { skip: 'T', nocap: true });
      box(x1 - 3, y0, 0, x1, yb - 1.5, top - 3, 'wood', COL.wood, NG, { skip: 'T', nocap: true });
    }

    /* --- 水まわり（向きと位置は仮） --- */
    const room = id => plan.rooms.find(r => r.id === id).rects[0];
    {
      const b = room('bath');
      box(b[0], b[1], 0, b[0] + 74, b[3], 52, 'plain', COL.fixture, NG, { skip: 'TWNS', nocap: true });
      push([b[0], 52, b[1]], [0, 0, 7], [74, 0, 0], [0, 1, 0], 'plain', COL.fixture, NG);
      push([b[0], 52, b[3] - 7], [0, 0, 7], [74, 0, 0], [0, 1, 0], 'plain', COL.fixture, NG);
      push([b[0], 52, b[1] + 7], [0, 0, b[3] - b[1] - 14], [7, 0, 0], [0, 1, 0], 'plain', COL.fixture, NG);
      push([b[0] + 67, 52, b[1] + 7], [0, 0, b[3] - b[1] - 14], [7, 0, 0], [0, 1, 0], 'plain', COL.fixture, NG);
      basin(b[0] + 7, b[1] + 7, 10, b[0] + 67, b[3] - 7, 52, 'plain', COL.fixture, NG);
      const w = room('wash');
      box(w[0] + 3, w[1], 0, w[2] - 3, w[1] + 50, 78, 'wood', COL.wood, NG, { nocap: true });
      box(w[0] + 2, w[1], 78, w[2] - 2, w[1] + 52, 84, 'plain', COL.fixture, NG, { skip: 'T', nocap: true });
      push([w[0] + 2, 84, w[1]], [0, 0, 14], [w[2] - w[0] - 4, 0, 0], [0, 1, 0], 'plain', COL.fixture, NG);
      push([w[0] + 2, 84, w[1] + 46], [0, 0, 6], [w[2] - w[0] - 4, 0, 0], [0, 1, 0], 'plain', COL.fixture, NG);
      push([w[0] + 2, 84, w[1] + 14], [0, 0, 32], [8, 0, 0], [0, 1, 0], 'plain', COL.fixture, NG);
      push([w[2] - 10, 84, w[1] + 14], [0, 0, 32], [8, 0, 0], [0, 1, 0], 'plain', COL.fixture, NG);
      basin(w[0] + 10, w[1] + 14, 70, w[2] - 10, w[1] + 46, 84, 'plain', COL.fixture, NG);
      box(w[0] + 3, w[1], 108, w[2] - 3, w[1] + 13, 182, 'bath', [214, 222, 225], group('N'), { nocap: true });
      const t = room('wc');
      const c = mid(t[0], t[2]);
      box(c - 19, t[1] + 2, 36, c + 19, t[1] + 20, 82, 'plain', COL.fixture, NG, { nocap: true });
      box(c - 10, t[1] + 10, 0, c + 10, t[1] + 58, 30, 'plain', COL.fixture, NG, { nocap: true });
      round.push({ kind: 'cyl', c: [c, t[1] + 46], r: 19, h0: 28, h1: 42, col: COL.fixture, group: NG, mat: 'plain', smooth: 1.2 });
      const l = room('laundry');
      const lc = [mid(l[0], l[2]), mid(l[1], l[3])];
      box(lc[0] - 32, lc[1] - 32, 0, lc[0] + 32, lc[1] + 32, 5, 'plain', COL.fixture, NG, { nocap: true });
    }

    /* --- あかり --- */
    const lamps = [];
    (plan.lamps || []).forEach(l => {
      const [w, d] = l.size;
      const [x, y] = l.at;
      box(x - w / 2, y - d / 2, H - (l.h || 6), x + w / 2, y + d / 2, H, 'lamp', COL.lamp, NG, { skip: 'T', nocap: true, extra: { ceiling: true, emit: l.power, emitOpen: l.open, lit: false } });
      lamps.push([x, y]);
    });
    (plan.pendants || []).forEach(p => {
      round.push({ kind: 'cyl', c: p.at, r: 0.35, h0: p.h1, h1: H, col: COL.sash, group: NG, mat: 'plain', ceiling: true });
      round.push({ kind: 'cyl', c: p.at, r: 5.2, h0: p.h0, h1: p.h1, col: COL.lamp, group: NG, mat: 'lamp', ceiling: true });
    });

    /* --- ベランダ --- */
    if (plan.balcony) {
      const [x0, y0, x1, y1] = plan.balcony;
      const g = group('B');
      const e = { lit: false };
      box(x0, y0, -12, x1, y1, -4, 'concrete', COL.concrete, NG, { nocap: true, extra: e });
      box(x0, y0, -4, x0 + 8, y1, 16, 'concrete', COL.ext, g, { extra: e });
      box(x0, y0, -4, x1, y0 + 6, 16, 'concrete', COL.ext, g, { extra: e });
      box(x0, y1 - 6, -4, x1, y1, 16, 'concrete', COL.ext, g, { extra: e });
      box(x0 + 1, y0, 106, x0 + 7, y1, 111, 'metal', COL.sash, g, { nocap: true, extra: e });
      for (let y = y0 + 2; y <= y1 - 2; y += (y1 - y0 - 4) / 4) {
        box(x0 + 2, y - 1.5, 16, x0 + 5, y + 1.5, 106, 'metal', COL.sash, g, { nocap: true, extra: e });
      }
      glass.push({ p: [x0 + 3.5, 20, y1 - 4], u: [0, 0, -(y1 - y0 - 8)], v: [0, 82, 0], n: [1, 0, 0], group: g, frost: true });
    }

    return { faces, caps: faces.caps, glass, leaves, round, lamps, groups: NG + 1, free: NG };
  }

  /* 扉1枚：こげ茶の板に銀の横線（参考にした部屋の建具に合わせる） */
  function doorLeaf(put, a0, a1, t0, t1, h) {
    put(a0, t0, 0.8, a1, t1, h, 'wood', COL.wood);
    for (let k = 0; k < 5; k++) {
      const y = h * (0.12 + 0.19 * k);
      put(a0 + (a1 - a0) * 0.18, t0 - 0.25, y, a1 - 3, t1 + 0.25, y + 0.7, 'metal', COL.silver, { nocap: true });
    }
    put(a0 + 5, t0 - 0.5, 92, a0 + 7.4, t1 + 0.5, 106, 'metal', COL.silver, { nocap: true });
  }

  function groupAt(model, r) {
    const cx = mid(r[0], r[2]);
    const cy = mid(r[1], r[3]);
    const k = model.plan.wallGroups.findIndex(g => inRect(g.rect, cx, cy));
    return k < 0 ? model.plan.wallGroups.length : k;
  }

  /* ---------- 明るさの画像（ライトマップ）の割り付け ---------- */

  /* 面ごとに画像の中の場所を決める。ページと作成ツールで同じ結果になる */
  function packLight(faces, texel, width) {
    const list = [];
    faces.forEach((f, k) => {
      if (!f.lit) return;
      const lu = Math.hypot(f.u[0], f.u[1], f.u[2]);
      const lv = Math.hypot(f.v[0], f.v[1], f.v[2]);
      list.push({
        k,
        w: Math.max(2, Math.min(width - 2, Math.ceil(lu / texel) + 1)),
        h: Math.max(2, Math.ceil(lv / texel) + 1)
      });
    });
    list.sort((a, b) => b.h - a.h || b.w - a.w || a.k - b.k);
    let x = 1;
    let y = 1;
    let shelf = 0;
    list.forEach(c => {
      if (x + c.w + 1 > width) { x = 1; y += shelf + 2; shelf = 0; }
      if (!shelf) shelf = c.h;
      faces[c.k].lm = [x, y, c.w, c.h];
      x += c.w + 2;
    });
    const height = Math.ceil((y + shelf + 1) / 16) * 16;
    return { width, height };
  }

  /* 形が変わったら明るさの画像を使わないための目印 */
  function fingerprint(stat) {
    let h = 2166136261;
    const add = list => list.forEach(v => {
      h ^= Math.round(v * 10) & 0xffff;
      h = Math.imul(h, 16777619);
    });
    stat.faces.forEach(f => { if (f.lm) add(f.p.concat(f.u, f.v, f.lm)); });
    stat.leaves.forEach(l => { const q = leafPose(l, 1); add([q.x, q.z, q.c * 10, q.s * 10]); });
    return (h >>> 0).toString(16);
  }

  /* ---------- 家具 ---------- */

  /* 向き rot（度）。0 で正面が下（図の下）、90 で左、180 で上、270 で右 */
  const FRONT = { 0: [0, 1], 90: [-1, 0], 180: [0, -1], 270: [1, 0] };
  const SIDE = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
  const sideOf = v => v[0] < 0 ? 'left' : v[0] > 0 ? 'right' : v[1] < 0 ? 'top' : 'bottom';

  function sizeOf(it) {
    return it.rot % 180 === 0 ? [it.w, it.d] : [it.d, it.w];
  }

  function rectOf(it) {
    const [w, d] = sizeOf(it);
    return [it.x - w / 2, it.y - d / 2, it.x + w / 2, it.y + d / 2];
  }

  function placeAt(it, spot) {
    const r = Object.assign({}, it, { rot: spot.rot });
    const [w, d] = sizeOf(r);
    const a = spot.at;
    const s = RULE.skin;
    r.x = a.cx != null ? a.cx : a.left != null ? a.left + s + w / 2 : a.right - s - w / 2;
    r.y = a.cy != null ? a.cy : a.top != null ? a.top + s + d / 2 : a.bottom - s - d / 2;
    return r;
  }

  /* 家具の中心が入れない範囲（壁などを家具の半分だけ太らせた長方形） */
  function forbidden(model, items, it) {
    const [w, d] = sizeOf(it);
    const s = RULE.skin;
    const out = model.blocked.map(r => [r[0] - w / 2 - s, r[1] - d / 2 - s, r[2] + w / 2 + s, r[3] + d / 2 + s]);
    items.forEach(o => {
      if (o.id === it.id || o.off) return;
      const r = rectOf(o);
      out.push([r[0] - w / 2, r[1] - d / 2, r[2] + w / 2, r[3] + d / 2]);
    });
    return out;
  }

  const FREE_EPS = 0.02;
  function isFree(fb, x, y) {
    for (let k = 0; k < fb.length; k++) {
      const r = fb[k];
      if (x > r[0] + FREE_EPS && x < r[2] - FREE_EPS && y > r[1] + FREE_EPS && y < r[3] - FREE_EPS) return false;
    }
    return true;
  }

  function fits(model, items, it) {
    return isFree(forbidden(model, items, it), it.x, it.y);
  }

  /* 行きたい所にいちばん近い、ぶつからない位置を返す（なければ null） */
  function settle(model, items, it, x, y, limit) {
    const fb = forbidden(model, items, it);
    const max = (limit || 600) ** 2;
    let best = null;
    let bestD = max;
    if (isFree(fb, x, y)) best = [x, y];
    else {
      const near = fb.filter(r => r[0] < x + 700 && r[2] > x - 700 && r[1] < y + 700 && r[3] > y - 700);
      const vx = [x];
      const vy = [y];
      near.forEach(r => { vx.push(r[0], r[2]); vy.push(r[1], r[3]); });
      vx.sort((a, b) => Math.abs(a - x) - Math.abs(b - x));
      vy.sort((a, b) => Math.abs(a - y) - Math.abs(b - y));
      for (let i = 0; i < vx.length; i++) {
        const dx = (vx[i] - x) ** 2;
        if (dx >= bestD) break;
        for (let j = 0; j < vy.length; j++) {
          const dd = dx + (vy[j] - y) ** 2;
          if (dd >= bestD) break;
          if (isFree(fb, vx[i], vy[j])) { best = [vx[i], vy[j]]; bestD = dd; break; }
        }
      }
    }
    if (!best) return null;
    return { x: best[0], y: best[1] };
  }

  /* 壁や家具のそばではぴったり寄せる */
  function snap(model, items, it, x, y, dist) {
    const fb = forbidden(model, items, it);
    let bx = null;
    let by = null;
    fb.forEach(r => {
      if (y > r[1] && y < r[3]) {
        [r[0], r[2]].forEach(e => { const d = Math.abs(e - x); if (d < dist && (!bx || d < bx.d)) bx = { d, v: e }; });
      }
      if (x > r[0] && x < r[2]) {
        [r[1], r[3]].forEach(e => { const d = Math.abs(e - y); if (d < dist && (!by || d < by.d)) by = { d, v: e }; });
      }
    });
    const tryAt = [];
    const rx = Math.round(x);
    const ry = Math.round(y);
    if (bx && by) tryAt.push([bx.v, by.v]);
    if (bx) tryAt.push([bx.v, ry], [bx.v, y]);
    if (by) tryAt.push([rx, by.v], [x, by.v]);
    tryAt.push([rx, ry]);
    for (const p of tryAt) if (isFree(fb, p[0], p[1])) return { x: p[0], y: p[1] };
    return { x, y };
  }

  /* from から to へまっすぐ歩いて、ぶつかる手前で止まる */
  const BODY = 17;
  const widen = r => [r[0] - BODY, r[1] - BODY, r[2] + BODY, r[3] + BODY];

  function walkTo(model, items, from, to) {
    const rects = model.shut.concat(items.filter(i => !i.off).map(rectOf)).map(widen);
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const len = Math.hypot(dx, dy) || 1;
    let stop = 1;
    rects.forEach(r => {
      if (inRect(r, from[0], from[1])) return;
      let t0 = 0;
      let t1 = 1;
      [[from[0], dx, r[0], r[2]], [from[1], dy, r[1], r[3]]].forEach(([o, d, a, b]) => {
        if (Math.abs(d) < 1e-6) { if (o < a || o > b) t0 = 2; return; }
        const p = (a - o) / d;
        const q = (b - o) / d;
        t0 = Math.max(t0, Math.min(p, q));
        t1 = Math.min(t1, Math.max(p, q));
      });
      if (t0 <= t1 && t0 <= 1) stop = Math.min(stop, t0);
    });
    if (stop < 1) stop = Math.max(0, stop - 2 / len);
    return [from[0] + dx * stop, from[1] + dy * stop];
  }

  /* 閉めた扉の所に立っていたら、いちばん近い通れる所を返す */
  function stepAside(model, p) {
    const on = r => inRect(r, p[0], p[1]);
    if (!model.plan.openings.some(o => ['wide', 'door'].includes(o.kind) && on(widen(o.rect)))) return p;
    const fb = model.shut.map(widen);
    if (isFree(fb, p[0], p[1])) return p;
    let best = p;
    let bestD = 1e9;
    const xs = [p[0]].concat(fb.flatMap(r => [r[0], r[2]]));
    const ys = [p[1]].concat(fb.flatMap(r => [r[1], r[3]]));
    xs.forEach(x => ys.forEach(y => {
      const d = Math.hypot(x - p[0], y - p[1]);
      if (d < bestD && isFree(fb, x, y)) { best = [x, y]; bestD = d; }
    }));
    return best;
  }

  /* 行きたい所 goal との間に閉めた扉があって、その手前 at で止まったか */
  function doorBetween(model, at, goal) {
    const l = Math.hypot(goal[0] - at[0], goal[1] - at[1]);
    if (model.doors !== 'closed' || l < 20) return false;
    const n = 60;
    const k = Math.min(1, 70 / l);      // 止まった所から70cm先まで見る
    for (let i = 0; i <= n; i++) {
      const x = at[0] + (goal[0] - at[0]) * k * i / n;
      const y = at[1] + (goal[1] - at[1]) * k * i / n;
      if (model.plan.openings.some(o => ['wide', 'door', 'closed'].includes(o.kind) && inRect(o.rect, x, y))) return true;
    }
    return false;
  }

  /* ---------- 空きを測る ---------- */

  /* 長方形 r の side 側で、いちばん近い物までの距離 */
  function gapAt(model, items, selfId, r, side) {
    const [dx, dy] = SIDE[side];
    let best = { gap: 9999, at: null, by: null };
    const see = (o, by) => {
      const along = dx ? overlap(r[1], r[3], o[1], o[3]) : overlap(r[0], r[2], o[0], o[2]);
      if (along <= 0.5) return;
      const g = side === 'left' ? r[0] - o[2] : side === 'right' ? o[0] - r[2] : side === 'top' ? r[1] - o[3] : o[1] - r[3];
      if (g < -1 || g >= best.gap) return;
      const c = dx ? mid(Math.max(r[1], o[1]), Math.min(r[3], o[3])) : mid(Math.max(r[0], o[0]), Math.min(r[2], o[2]));
      best = { gap: Math.max(0, g), at: c, by };
    };
    model.blocked.forEach(o => see(o, 'wall'));
    items.forEach(o => { if (o.id !== selfId && !o.off) see(rectOf(o), o.id); });
    const from = dx ? [dx < 0 ? r[0] : r[2], best.at] : [best.at, dy < 0 ? r[1] : r[3]];
    best.from = from;
    best.to = [from[0] + dx * best.gap, from[1] + dy * best.gap];
    best.side = side;
    return best;
  }

  function gaps(model, items, it) {
    const r = rectOf(it);
    return ['left', 'right', 'top', 'bottom'].map(s => gapAt(model, items, it.id, r, s));
  }

  /* ---------- 椅子 ---------- */

  const CHAIR = { w: 45, d: 48, out: 22 };

  /* 座れる場所の候補（テーブルの4辺）と、椅子を引ける空き。長い辺はまん中1脚か、2脚並び */
  function seatSlots(model, items, table) {
    const r = rectOf(table);
    const out = [];
    Object.keys(SIDE).forEach(side => {
      const horizontal = side === 'top' || side === 'bottom';
      const len = horizontal ? r[2] - r[0] : r[3] - r[1];
      const other = horizontal ? r[3] - r[1] : r[2] - r[0];
      const list = len >= 118 ? [['mid', 0.5], ['a', 0.25], ['b', 0.75]] : [['mid', 0.5]];
      list.forEach(([k, t]) => {
        const c = (horizontal ? r[0] : r[1]) + len * t;
        const q = horizontal ? [c - 25, r[1], c + 25, r[3]] : [r[0], c - 25, r[2], c + 25];
        const g = gapAt(model, items, table.id, q, side);
        const [dx, dy] = SIDE[side];
        const edge = horizontal ? (dy < 0 ? r[1] : r[3]) : (dx < 0 ? r[0] : r[2]);
        const off = CHAIR.out - CHAIR.d / 2;
        out.push({
          side, k, long: len >= other - 1, gap: g.gap,
          x: horizontal ? c : edge + dx * off,
          y: horizontal ? edge + dy * off : c,
          rot: { top: 0, bottom: 180, left: 270, right: 90 }[side]
        });
      });
    });
    return out;
  }

  /* 椅子を引きやすい所を選ぶ（向かい合わせ、長い辺を優先） */
  function chooseSeats(model, items, table, count) {
    const slots = seatSlots(model, items, table).filter(s => s.gap >= CHAIR.out + 4);
    const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
    let best = null;
    /* 後ろを通れるだけ空いていれば、それ以上の広さは比べない */
    const room = s => Math.min(s.gap, RULE.behind - 2);
    const judge = picked => {
      const low = Math.min(...picked.map(room));
      let score = low * 3 + picked.reduce((t, s) => t + room(s), 0) / picked.length;
      picked.forEach(s => {
        const face = picked.some(q => q.side === opposite[s.side] && q.k === s.k);
        const pair = s.k !== 'mid' && picked.some(q => q.side === s.side && q.k !== s.k);
        score += ((face ? 30 : 0) + (pair ? 14 : 0) + (s.long ? 10 : 0) - (s.k !== 'mid' && !pair ? 24 : 0)) / picked.length;
      });
      if (!best || picked.length > best.seats.length || (picked.length === best.seats.length && score > best.score + 0.01)) best = { score, seats: picked.slice() };
    };
    const visit = (start, picked) => {
      if (picked.length) judge(picked);
      if (picked.length === count) return;
      for (let i = start; i < slots.length; i++) {
        const s = slots[i];
        /* 同じ辺で、まん中と2脚並びは両立しない */
        if (picked.some(q => q.side === s.side && (q.k === 'mid' || s.k === 'mid'))) continue;
        picked.push(s);
        visit(i + 1, picked);
        picked.pop();
      }
    };
    visit(0, []);
    return { seats: best ? best.seats : [], wanted: count };
  }

  /* ---------- 扉・窓・収納の前 ---------- */

  /* 開口の前を5cmきざみに見て、家具までの奥行きを測る */
  function frontDepth(items, o, side, reach) {
    const r = o.rect;
    const f = o.frame || 0;
    const horizontal = side === 'top' || side === 'bottom';
    const a0 = (horizontal ? r[0] : r[1]) + f;
    const a1 = (horizontal ? r[2] : r[3]) - f;
    const plane = side === 'left' ? r[0] : side === 'right' ? r[2] : side === 'top' ? r[1] : r[3];
    const n = Math.max(1, Math.round((a1 - a0) / 5));
    const step = (a1 - a0) / n;
    const out = { width: a1 - a0, depths: [], step, min: reach, by: null };
    for (let k = 0; k < n; k++) {
      const a = a0 + step * (k + 0.5);
      let depth = reach;
      let by = null;
      items.forEach(it => {
        if (it.off) return;
        const q = rectOf(it);
        if (horizontal ? (a < q[0] || a > q[2]) : (a < q[1] || a > q[3])) return;
        const g = side === 'left' ? plane - q[2] : side === 'right' ? q[0] - plane : side === 'top' ? plane - q[3] : q[1] - plane;
        const back = side === 'left' ? plane - q[0] : side === 'right' ? q[2] - plane : side === 'top' ? plane - q[1] : q[3] - plane;
        if (back <= 0) return;
        if (Math.max(0, g) < depth) { depth = Math.max(0, g); by = it.id; }
      });
      out.depths.push(depth);
      if (depth < out.min) { out.min = depth; out.by = by; }
    }
    return out;
  }

  function widestRun(depths, step, need) {
    let run = 0;
    let best = 0;
    depths.forEach(d => { run = d >= need ? run + step : 0; best = Math.max(best, run); });
    return best;
  }

  /* 扉・窓・収納ごとの判定。家具の影響がある物だけ返す */
  function openingChecks(model, items) {
    const out = [];
    const open = model.doors === 'open';
    model.plan.openings.forEach(o => (o.check || []).forEach(side => {
      const reach = 140;
      const f = frontDepth(items, o, side, reach);
      if (!f.by) return;
      const name = o.name;
      const put = (lv, value, text, note) => out.push({ id: o.id, item: f.by, level: lv, value, text, label: name + 'の前', note });
      if (o.kind === 'closet') {
        if (f.min >= RULE.closet) put('ok', f.min, cm(f.min), open ? '出し入れできる' : '扉を開けて出し入れできる');
        else if (f.min >= RULE.closetNear) put('near', f.min, cm(f.min), (open ? '' : '扉を開けると') + '立つ場所が狭い（目安70cm）');
        else if (widestRun(f.depths, f.step, RULE.closet) >= f.width * 0.5) put('near', f.min, cm(f.min), open ? '半分しか使えない' : '半分しか開けられない');
        else put('ng', f.min, cm(f.min), open ? '前に立てない' : '扉が開けられない');
      } else if (o.kind === 'wide' && !open) {
        /* 閉めたままの引き戸は壁と同じ。ふさいでもよいが、開けられなくなることは伝える */
        if (widestRun(f.depths, f.step, RULE.pass) < Math.min(RULE.pass, f.width - 2)) put('info', f.min, cm(f.min), '閉めたままなので前に置ける。開けて通ることはできなくなる');
      } else {
        /* 家具の手前に60cm以上あいている幅が、人の通れる幅 */
        const run = widestRun(f.depths, f.step, RULE.pass);
        const pass = Math.min(RULE.pass, f.width - 2);
        if (run < pass) put(run >= 45 ? 'near' : 'ng', run, '通れる幅' + cm(run), run >= 45 ? '出入りすると狭い' : '出入りする場所をふさいでいる');
        else if (o.kind === 'door' && f.min < o.clear) put('near', f.min, cm(f.min), '開き戸だと扉が当たる（引き戸なら通れる）');
        else if (run < f.width - 2) put('ok', run, '通れる幅' + cm(run), '一部にかかるが出入りできる');
        else put('ok', f.min, cm(f.min), '出入りできる');
      }
    }));
    /* 開けたままなら引き戸の線の上にも置けるが、閉められなくなることは伝える */
    if (open) model.plan.openings.filter(o => o.kind === 'wide').forEach(o => items.forEach(it => {
      const q = rectOf(it);
      if (it.off || overlap(q[0], q[2], o.rect[0], o.rect[2]) <= 0.5 || overlap(q[1], q[3], o.rect[1], o.rect[3]) <= 0.5) return;
      if (!out.some(c => c.id === 'rail' && c.item === it.id)) out.push({ id: 'rail', item: it.id, level: 'info', label: o.name, note: '引き戸の線の上に置いている。閉めるときは動かす' });
    }));
    return out;
  }

  /* ---------- 通り道 ---------- */

  function rectDistance(r, x, y) {
    const dx = Math.max(r[0] - x, 0, x - r[2]);
    const dy = Math.max(r[1] - y, 0, y - r[3]);
    return Math.sqrt(dx * dx + dy * dy);
  }

  function rectGap(a, b) {
    const dx = Math.max(a[0] - b[2], 0, b[0] - a[2]);
    const dy = Math.max(a[1] - b[3], 0, b[1] - a[3]);
    return Math.sqrt(dx * dx + dy * dy);
  }

  /* 部屋の中の格子。壁までの距離は最初に1回だけ測る */
  function walkGrid(model) {
    if (model.area.grid) return model.area.grid;
    const step = 3;
    const place = model.plan.rooms.filter(r => r.place);
    let x1 = 0;
    let y1 = 0;
    place.forEach(r => r.rects.forEach(q => { x1 = Math.max(x1, q[2]); y1 = Math.max(y1, q[3]); }));
    const nx = Math.ceil(x1 / step);
    const ny = Math.ceil(y1 / step);
    const wall = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const x = (i + 0.5) * step;
        const y = (j + 0.5) * step;
        let d = 1e4;
        for (let k = 0; k < model.blocked.length && d > 0; k++) d = Math.min(d, rectDistance(model.blocked[k], x, y));
        wall[j * nx + i] = d;
      }
    }
    model.area.grid = { step, nx, ny, wall };
    return model.area.grid;
  }

  /* 通り道の計算で邪魔になる物（家具・しまった椅子） */
  function walkObstacles(items, seats) {
    const list = [];
    items.forEach(it => { if (!it.off) list.push(rectOf(it)); });
    (seats || []).forEach(s => {
      const h = CHAIR.w / 2;
      const k = CHAIR.d / 2;
      const flip = s.rot % 180 !== 0;
      list.push(flip ? [s.x - k, s.y - h, s.x + k, s.y + h] : [s.x - h, s.y - k, s.x + h, s.y + k]);
    });
    return list;
  }

  /* 格子の各点から、いちばん近い壁・家具までの距離 */
  function clearance(model, items, seats) {
    const g = walkGrid(model);
    const obs = walkObstacles(items, seats);
    const clr = new Float32Array(g.wall.length);
    for (let j = 0, k = 0; j < g.ny; j++) {
      for (let i = 0; i < g.nx; i++, k++) {
        let d = g.wall[k];
        if (d > 0) {
          const x = (i + 0.5) * g.step;
          const y = (j + 0.5) * g.step;
          for (let m = 0; m < obs.length && d > 0; m++) d = Math.min(d, rectDistance(obs[m], x, y));
        }
        clr[k] = d;
      }
    }
    return { clr, all: model.blocked.concat(obs) };
  }

  function cellsIn(g, r) {
    const out = [];
    for (let j = Math.max(0, Math.floor(r[1] / g.step)); j < Math.min(g.ny, r[3] / g.step); j++) {
      for (let i = Math.max(0, Math.floor(r[0] / g.step)); i < Math.min(g.nx, r[2] / g.step); i++) out.push(j * g.nx + i);
    }
    return out;
  }

  /* 範囲 from から範囲 to まで、いちばん広く通れる道をさがし、その中で最も狭い所の幅を測る */
  function route(model, field, spec) {
    const g = walkGrid(model);
    const { step, nx, ny } = g;
    const { clr, all } = field;
    const n = nx * ny;
    const from = cellsIn(g, spec.from);
    const goals = new Set(cellsIn(g, spec.to));

    /* 広い順にたどる：着いたときの値が、その道の最も狭い所 */
    const Q = 4;
    const cap = 400;
    const buckets = Array.from({ length: cap + 1 }, () => []);
    const width = new Float32Array(n).fill(-1);
    const key = v => Math.min(cap, Math.floor(v * Q));
    from.forEach(k => { if (clr[k] > 0) { width[k] = clr[k]; buckets[key(clr[k])].push(k); } });
    let need = 0;
    for (let b = cap; b > 0 && !need; b--) {
      while (buckets[b].length) {
        const k = buckets[b].pop();
        if (key(width[k]) !== b) continue;
        if (goals.has(k)) { need = width[k]; break; }
        const i = k % nx;
        const around = [i + 1 < nx ? k + 1 : -1, i > 0 ? k - 1 : -1, k + nx < n ? k + nx : -1, k - nx];
        around.forEach(m => {
          if (m < 0) return;
          const w = Math.min(width[k], clr[m]);
          if (w > width[m] && w > 0) { width[m] = w; buckets[key(w)].push(m); }
        });
      }
    }
    if (!need) return { id: spec.id, label: spec.label, width: 0, level: 'ng', path: [], pinch: null };

    /* その広さを保てる所だけを通る、いちばん自然な道 */
    const cells = walkPath(g, clr, from, goals, need - 0.3, spec);
    const xy = k => [((k % nx) + 0.5) * step, (Math.floor(k / nx) + 0.5) * step];
    /* 道の上を1cmきざみで見て、最も狭い所をさがす */
    let [lx, ly] = xy(cells[0]);
    let v = 1e9;
    const look = (x, y) => {
      let d2 = 1e9;
      for (let m = 0; m < all.length && d2 > 0; m++) d2 = Math.min(d2, rectDistance(all[m], x, y));
      if (d2 < v) { v = d2; lx = x; ly = y; }
    };
    cells.forEach((k, i) => {
      const [x, y] = xy(k);
      const [px, py] = xy(cells[Math.max(0, i - 1)]);
      for (let t = 1; t <= step; t++) look(px + (x - px) * t / step, py + (y - py) * t / step);
    });

    /* 最も狭い所で、いちばん近い物と、その反対側でいちばん近い物の間を正確に測る。
       本当の幅は、格子で測った値から格子1.5目ぶん上までの間にある。外れたら格子の値（狭め）を使う */
    let exact = v * 2;
    const near = all.map(r => {
      const p = [Math.min(Math.max(lx, r[0]), r[2]), Math.min(Math.max(ly, r[1]), r[3])];
      return { r, p, d: Math.hypot(p[0] - lx, p[1] - ly) };
    }).sort((p, q) => p.d - q.d);
    const one = near[0];
    const ux = (lx - one.p[0]) / (one.d || 1);
    const uy = (ly - one.p[1]) / (one.d || 1);
    const two = near.find(q => q !== one && q.d > 0 && ((q.p[0] - lx) * ux + (q.p[1] - ly) * uy) / q.d > 0.4);
    const gap = two ? rectGap(one.r, two.r) : 0;
    let pinch = [one.p, [lx + ux * v, ly + uy * v]];
    if (two && gap > exact - 0.5 && gap < exact + step * 1.5) {
      exact = gap;
      pinch = gapLine(one.r, two.r, lx, ly);
    }
    /* 必ず通る決まった幅の所（入口のわきの壁の間など）のほうが狭ければ、そちら */
    if (spec.neck) {
      const [p, q] = spec.neck;
      const w = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (w < exact - 0.1) { exact = w; pinch = spec.neck; }
    }
    const level = exact >= RULE.pass ? 'ok' : exact >= RULE.passNear ? 'near' : 'ng';

    /* 見せるために角を丸める */
    let path = cells.map(xy);
    for (let t = 0; t < 4; t++) {
      path = path.map((p, i) => i && i < path.length - 1 ? [(path[i - 1][0] + 2 * p[0] + path[i + 1][0]) / 4, (path[i - 1][1] + 2 * p[1] + path[i + 1][1]) / 4] : p);
    }
    /* 線の端を、出入り口や収納のまん前までのばす（まっすぐ行けるときだけ） */
    const straight = (p, q) => {
      const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 3) || 1;
      for (let i = 0; i <= n; i++) if (all.some(r => inRect(r, p[0] + (q[0] - p[0]) * i / n, p[1] + (q[1] - p[1]) * i / n))) return false;
      return true;
    };
    const [first, last] = spec.ends || [];
    if (first && straight(first, path[0])) path.unshift(first);
    if (last && straight(last, path[path.length - 1])) path.push(last);
    return { id: spec.id, label: spec.label, width: exact, level, pinch, path };
  }

  /* 2つの長方形の間の、いちばん短い線 */
  function gapLine(a, b, x, y) {
    const ax = Math.max(a[0], b[0]);
    const bx = Math.min(a[2], b[2]);
    const ay = Math.max(a[1], b[1]);
    const by = Math.min(a[3], b[3]);
    let p;
    let q;
    if (ax < bx) { const c = Math.min(Math.max(x, ax), bx); p = [c, a[1] > b[1] ? a[1] : a[3]]; q = [c, a[1] > b[1] ? b[3] : b[1]]; }
    else if (ay < by) { const c = Math.min(Math.max(y, ay), by); p = [a[0] > b[0] ? a[0] : a[2], c]; q = [a[0] > b[0] ? b[2] : b[0], c]; }
    else {
      p = [a[0] >= b[2] ? a[0] : a[2], a[1] >= b[3] ? a[1] : a[3]];
      q = [a[0] >= b[2] ? b[2] : b[0], a[1] >= b[3] ? b[3] : b[1]];
    }
    return [p, q];
  }

  /* 広い所を好む最短路（ダイクストラ法） */
  function walkPath(g, clr, from, goals, need, spec) {
    const { nx, ny, step } = g;
    const n = nx * ny;
    const cost = new Float64Array(n).fill(1e9);
    const prev = new Int32Array(n).fill(-1);
    const heap = [];
    const push = (c, k) => {
      let i = heap.push([c, k]) - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ;) {
          let s = i;
          const l = 2 * i + 1;
          if (l < heap.length && heap[l][0] < heap[s][0]) s = l;
          if (l + 1 < heap.length && heap[l + 1][0] < heap[s][0]) s = l + 1;
          if (s === i) break;
          [heap[s], heap[i]] = [heap[i], heap[s]];
          i = s;
        }
      }
      return top;
    };
    /* 範囲のまん中から離れるほど少し損にして、端を自然な所にする */
    const off = (k, r) => Math.hypot(((k % nx) + 0.5) * step - mid(r[0], r[2]), (Math.floor(k / nx) + 0.5) * step - mid(r[1], r[3])) / step;
    from.forEach(k => { if (clr[k] >= need) { cost[k] = off(k, spec.from); push(cost[k], k); } });
    while (heap.length) {
      const [c, k] = pop();
      if (c > cost[k]) continue;
      const i = k % nx;
      const j = (k - i) / nx;
      for (let b = -1; b <= 1; b++) {
        for (let a = -1; a <= 1; a++) {
          const x = i + a;
          const y = j + b;
          if ((!a && !b) || x < 0 || y < 0 || x >= nx || y >= ny) continue;
          const m = y * nx + x;
          if (clr[m] < need) continue;
          const d = c + (a && b ? 1.4142 : 1) * (1 + 24 / Math.max(6, clr[m]));
          if (d < cost[m]) { cost[m] = d; prev[m] = k; push(d, m); }
        }
      }
    }
    let end = -1;
    let best = 1e9;
    goals.forEach(k => { const c = cost[k] + 2 * off(k, spec.to); if (cost[k] < 1e9 && c < best) { best = c; end = k; } });
    const out = [];
    for (let k = end; k >= 0; k = prev[k]) out.push(k);
    return out.reverse();
  }

  /* ---------- まとめて判定 ---------- */

  const RANK = { ok: 0, near: 1, ng: 2 };
  const worst = list => list.reduce((w, l) => RANK[l.level] > RANK[w] ? l.level : w, 'ok');
  const level = (v, ok, near) => v >= ok ? 'ok' : v >= near ? 'near' : 'ng';
  const cm = v => Math.floor(v + 0.05) + 'cm';                 // 端数は切り捨て（広めに見せない）

  function roomAt(model, x, y) {
    const rm = model.plan.rooms.find(r => r.rects.some(q => x >= q[0] && x <= q[2] && y >= q[1] && y <= q[3]));
    return rm || null;
  }

  function carryCheck(plan, it) {
    const side = Math.min(it.w, it.d);
    const c = plan.carry;
    const base = Math.min(c.entrance, c.hall);
    const list = c.toLdk.map(d => ({ name: d.name, width: d.width, rest: Math.min(d.width, base) - side }));
    const first = list[0];
    const best = list.slice().sort((a, b) => b.rest - a.rest)[0];
    if (first.rest >= RULE.carry) {
      return { level: 'ok', label: '搬入', value: first.rest, text: '余裕' + round1(first.rest) + 'cm', note: first.name + '（幅' + first.width + 'cm）を通せる。目安は本体＋10cm' };
    }
    if (best.rest >= RULE.carry) {
      return { level: 'ok', label: '搬入', value: best.rest, text: '余裕' + round1(best.rest) + 'cm', note: first.name + '（' + first.width + 'cm）は余裕' + round1(first.rest) + 'cmで狭い。' + best.name + '（' + best.width + 'cm）を通すと目安の10cmを満たす' };
    }
    return {
      level: best.rest >= RULE.carryNear ? 'near' : 'ng', label: '搬入', value: best.rest, text: '余裕' + round1(best.rest) + 'cm',
      note: 'いちばん広い' + best.name + '（' + best.width + 'cm）でも目安の10cmに足りない。買う前に販売店へ相談'
    };
  }

  /* 家具1つ分の確認結果 */
  function itemLines(model, items, it, openings) {
    const plan = model.plan;
    const lines = [];
    if (!fits(model, items, it)) {
      /* 扉を考えなければ入るなら、ぶつかっているのは扉 */
      const byDoor = fits(Object.assign({}, model, model.areas.walls), items, it);
      lines.push(!byDoor ? { level: 'ng', label: '置き場所', text: '入らない', note: '壁や家具にぶつかっている' }
        : model.doors === 'open' ? { level: 'ng', label: '収納の扉', text: '当たる', note: '開けたままの扉に家具が当たっている' }
          : { level: 'ng', label: 'LDKとの引き戸', text: '閉められない', note: '引き戸の線の上に家具がかかっている' });
      return lines;
    }
    const r = rectOf(it);
    const extra = [];
    if (it.type === 'table') {
      const c = chooseSeats(model, items, it, it.seats || 2);
      const low = c.seats.length ? Math.min(...c.seats.map(s => s.gap)) : 0;
      if (c.seats.length < c.wanted) {
        lines.push({ level: 'ng', label: '椅子', text: c.seats.length + '脚まで', note: c.wanted + '脚は置けない' });
      } else {
        const lv = level(low, RULE.chair, RULE.chairNear);
        lines.push({
          level: lv, label: '椅子を引く側', value: low, text: cm(low),
          note: lv === 'ok' ? (low >= RULE.behind - 2 ? '座っていても後ろを通れる' : '引いて座れる。座っている人の後ろは通りにくい（目安100cm）') : lv === 'near' ? '引くと壁に近く、立ち座りが窮屈（目安75cm）' : '椅子を引けない'
        });
      }
    }
    if (it.type === 'fridge') {
      const f = FRONT[it.rot];
      const g = gapAt(model, items, it.id, r, sideOf(f));
      const lv = level(g.gap, RULE.fridge, RULE.fridgeNear);
      lines.push({ level: lv, label: '扉の前', value: g.gap, text: cm(g.gap), note: lv === 'ok' ? '扉を開けて出し入れできる' : lv === 'near' ? '扉を開けると立つ場所が狭い（目安90cm）' : '扉が開けにくい' });
      const nook = plan.applianceSpace;
      if (nook && r[2] > nook.rect[0] && r[3] <= nook.nook[1] + 1 && r[1] >= nook.nook[0] - 1) {
        const rest = Math.max(r[1] - nook.nook[0], nook.nook[1] - r[3]) - RULE.skin;
        const want = nook.rect[3] - nook.rect[1];
        lines.push({ level: rest >= want ? 'ok' : rest >= 60 ? 'near' : 'ng', label: 'となりの家電置き場', value: rest, text: cm(rest), note: rest >= want ? '図にある幅' + want + 'cmの家電台が入る' : '図にある幅' + want + 'cmの家電台は入らない。' + cm(rest) + 'までの台を選ぶ' });
      }
      /* 正面に立って左右どちらが壁か → 扉の開き方 */
      const right = [f[1], -f[0]].map(v => v || 0);
      const gr = gapAt(model, items, it.id, r, sideOf(right));
      const gl = gapAt(model, items, it.id, r, sideOf([-right[0], -right[1]]));
      const wl = gl.by === 'wall' && gl.gap < 12;
      const wr = gr.by === 'wall' && gr.gap < 12;
      if (wl !== wr) lines.push({ level: 'info', label: '扉の開き方', text: wl ? '左開きか観音開き' : '右開きか観音開き', note: '正面から見て' + (wl ? '左' : '右') + 'が壁なので、壁側に開くほうが使いやすい' });
      lines.push(carryCheck(plan, it));
    }
    if (it.type === 'bed') {
      const f = FRONT[it.rot];
      const sides = [[-f[1], f[0]], [f[1], -f[0]]].map(sideOf);
      const best = sides.map(s => {
        /* 長い辺を8つに分けて、50cm以上あいている長さを見る */
        const horizontal = s === 'top' || s === 'bottom';
        const n = 8;
        const list = [];
        for (let k = 0; k < n; k++) {
          const q = horizontal
            ? [r[0] + (r[2] - r[0]) * k / n, r[1], r[0] + (r[2] - r[0]) * (k + 1) / n, r[3]]
            : [r[0], r[1] + (r[3] - r[1]) * k / n, r[2], r[1] + (r[3] - r[1]) * (k + 1) / n];
          list.push(gapAt(model, items, it.id, q, s).gap);
        }
        const whole = Math.min(...list);
        const half = list.slice().sort((a, b) => b - a)[Math.floor(n / 2) - 1];
        return { side: s, whole, half };
      }).sort((a, b) => b.whole - a.whole || b.half - a.half)[0];
      const v = best.whole >= RULE.bedSide ? best.whole : best.half;
      const lv = level(v, RULE.bedSide, RULE.bedSideNear);
      lines.push({ level: lv, label: '乗り降りする側', value: v, text: cm(v), note: lv === 'ok' ? '横を歩ける' : lv === 'near' ? '横向きなら通れる（目安50cm）' : '横に立てない' });
    }
    const mt = plan.carry.mattress;
    if (it.type === 'bed' && mt) {
      extra.push({ level: 'ok', label: '搬入', text: '立てれば入る', note: 'マットレス（長さ' + mt.length + 'cm）は立てて運べば、玄関から部屋まで角を曲がれる（厚さ' + mt.thick + 'cmまで計算で確認）。枠は分解して運ぶ' });
    }
    openings.filter(c => c.item === it.id).forEach(c => {
      if (c.level === 'ok' && c.value > 118) return;      // 十分あいている所は書かない
      const line = { level: c.level, label: c.label, value: c.value, text: c.text || '', note: c.note };
      const same = lines.findIndex(l => l.label === c.label);          // 同じ所は悪いほうだけ書く
      if (same < 0) lines.push(line);
      else if (RANK[c.level] > RANK[lines[same].level]) lines[same] = line;
    });
    return lines.concat(extra);
  }

  function check(model, items, opt) {
    const o = opt || {};
    const table = items.find(it => it.type === 'table' && !it.off);
    const seats = table ? chooseSeats(model, items, table, table.seats || 2).seats : [];
    const openings = openingChecks(model, items);
    const out = { seats, openings, items: {}, routes: [] };
    items.forEach(it => {
      if (it.off) return;
      const lines = itemLines(model, items, it, openings);
      out.items[it.id] = { lines, level: worst(lines.filter(l => l.level !== 'info')) };
    });
    if (!o.quick && model.plan.routes) {
      const field = clearance(model, items, seats);
      out.routes = model.plan.routes.map(s => route(model, field, s));
    }
    return out;
  }

  /* 候補の置き場所に動かしたときの判定 */
  function trySpot(model, items, it, spot) {
    const moved = placeAt(it, spot);
    const s = settle(model, items, moved, moved.x, moved.y, 40);
    if (!s) return { item: moved, level: 'ng', lines: [{ level: 'ng', label: '置き場所', text: '入らない', note: '壁や家具にぶつかる' }] };
    moved.x = s.x;
    moved.y = s.y;
    const list = items.map(q => q.id === it.id ? moved : q);
    const lines = itemLines(model, list, moved, openingChecks(model, list));
    return { item: moved, level: worst(lines.filter(l => l.level !== 'info')), lines };
  }

  return {
    RULE, LIGHT, COL, CHAIR, FRONT, prepare, setDoors, buildStatic, leafPose, foldedRects, packLight, fingerprint,
    sizeOf, rectOf, placeAt, fits, settle, snap, walkTo, stepAside, doorBetween, gaps, gapAt, chooseSeats, seatSlots, openingChecks,
    clearance, route, check, trySpot, roomAt, worst, cm, inRect
  };
});
