#!/usr/bin/env node
/* 部屋の明るさの画像を作り直す。扉をすべて閉めたときと、すべて開けたときの2枚
 * （data/room3d/*-closed.webp と *-open.webp）
 *
 *   node tools/room3d/bake.mjs            … data/room3d/honmachibashi.json の分を作る
 *   node tools/room3d/bake.mjs honmachibashi 64   … 試し（粗いが40秒ほど）
 *
 * 部屋の寸法（data/room3d/*.json）や assets/room3d-plan.js の組み立てを変えたら動かす。
 * 使う物：node・gcc・python3 と Pillow（画像を webp にするため）
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const RP = createRequire(import.meta.url)(join(root, 'assets', 'room3d-plan.js'));

const id = process.argv[2] || 'honmachibashi';
const spp = process.argv[3] || '1024';
const planPath = join(root, 'data', 'room3d', id + '.json');
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const stat = RP.buildStatic(RP.prepare(plan));
const { faces, leaves } = stat;
const { texel, width, range, expose, sky } = RP.LIGHT;
const size = RP.packLight(faces, texel, width);

const linear = c => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const sliding = f => f.leaf != null && leaves[f.leaf].kind === 'slide';

/* 扉を動かしたあとの面 */
function moved(f, t) {
  if (f.leaf == null) return f;
  const q = RP.leafPose(leaves[f.leaf], t);
  const turn = v => [v[0] * q.c - v[2] * q.s, v[1], v[0] * q.s + v[2] * q.c];
  const p = turn(f.p);
  return { ...f, p: [p[0] + q.x, p[1], p[2] + q.z], u: turn(f.u), v: turn(f.v), n: turn(f.n) };
}

function scene(list) {
  const all = list.slice();
  /* 上の階のベランダ（計算にだけ使う） */
  if (plan.balcony) {
    const [x0, y0, x1, y1] = plan.balcony;
    const h = plan.height.ceiling + 14;
    all.push({ p: [x0, h, y0], u: [x1 - x0, 0, 0], v: [0, 0, y1 - y0], n: [0, -1, 0], col: [190, 190, 188] });
    all.push({ p: [x0, h + 16, y0], u: [0, 0, y1 - y0], v: [x1 - x0, 0, 0], n: [0, 1, 0], col: [190, 190, 188] });
  }
  const buf = Buffer.alloc(32 + all.length * 88);
  [all.length, size.width, size.height, 0].forEach((v, i) => buf.writeInt32LE(v, i * 4));
  [range, expose, sky, 0].forEach((v, i) => buf.writeFloatLE(v, 16 + i * 4));
  all.forEach((f, k) => {
    let o = 32 + k * 88;
    const alb = f.col.map(linear);
    const e = f.emit || 0;
    [...f.p, ...f.u, ...f.v, ...f.n, ...alb, e, e * 0.972, e * 0.925].forEach(v => { buf.writeFloatLE(v, o); o += 4; });
    (f.lm || [0, 0, 0, 0]).forEach(v => { buf.writeInt32LE(v, o); o += 4; });
  });
  return buf;
}

const tmp = mkdtempSync(join(tmpdir(), 'room3d-'));
try {
  execFileSync('gcc', ['-O3', '-march=native', '-ffast-math', '-o', join(tmp, 'bake'), join(here, 'bake.c'), '-lm', '-lpthread'], { stdio: 'inherit' });
  const bake = (name, list) => {
    writeFileSync(join(tmp, 'scene.bin'), scene(list));
    execFileSync(join(tmp, 'bake'), [join(tmp, 'scene.bin'), join(tmp, name + '.ppm'), spp], { stdio: 'inherit' });
    return readFileSync(join(tmp, name + '.ppm'));
  };
  const closed = bake('closed', faces);
  /* 開けたときは、壁の中にしまう扉はないものとして計算し、扉の面の色は閉めたときのものを写す */
  const open = bake('open', faces.filter(f => !sliding(f)).map(f => moved(f.emitOpen ? { ...f, emit: f.emitOpen } : f, 1)));
  const head = open.length - size.width * size.height * 3;
  faces.filter(f => f.lm && sliding(f)).forEach(({ lm: [x, y, w, h] }) => {
    for (let j = y - 1; j <= y + h; j++) {
      const at = head + (j * size.width + x - 1) * 3;
      closed.copy(open, at, at, at + (w + 2) * 3);
    }
  });
  writeFileSync(join(tmp, 'open.ppm'), open);
  for (const name of ['closed', 'open']) {
    const out = join(root, 'data', 'room3d', plan.light[name]);
    execFileSync('python3', ['-c', 'import sys; from PIL import Image; Image.open(sys.argv[1]).save(sys.argv[2], quality=88, method=6)', join(tmp, name + '.ppm'), out], { stdio: 'inherit' });
    console.log(`${plan.light[name]}（${size.width}×${size.height}、${readFileSync(out).length} バイト）`);
  }
  /* 形と画像が合っているかの目印を寸法データに書く */
  const mark = RP.fingerprint(stat);
  const src = readFileSync(planPath, 'utf8');
  const next = src.replace(/("lightMark":\s*)"[^"]*"/, '$1"' + mark + '"');
  if (next !== src) writeFileSync(planPath, next);
  console.log('目印 ' + mark);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
