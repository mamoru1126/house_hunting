#!/usr/bin/env node
/* 部屋の明るさの画像（data/room3d/*-light.webp）を作り直す
 *
 *   node tools/room3d/bake.mjs            … data/room3d/honmachibashi.json の分を作る
 *   node tools/room3d/bake.mjs honmachibashi 64   … 試し（粗いが20秒ほど）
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
const model = RP.prepare(plan);
const { faces } = RP.buildStatic(model);
const { texel, width, range, expose, sky } = RP.LIGHT;
const size = RP.packLight(faces, texel, width);

const linear = c => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const all = faces.slice();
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

const tmp = mkdtempSync(join(tmpdir(), 'room3d-'));
try {
  writeFileSync(join(tmp, 'scene.bin'), buf);
  execFileSync('gcc', ['-O3', '-march=native', '-ffast-math', '-o', join(tmp, 'bake'), join(here, 'bake.c'), '-lm', '-lpthread'], { stdio: 'inherit' });
  execFileSync(join(tmp, 'bake'), [join(tmp, 'scene.bin'), join(tmp, 'light.ppm'), spp], { stdio: 'inherit' });
  const out = join(root, 'data', 'room3d', plan.light);
  execFileSync('python3', ['-c', 'import sys; from PIL import Image; Image.open(sys.argv[1]).save(sys.argv[2], quality=88, method=6)', join(tmp, 'light.ppm'), out], { stdio: 'inherit' });
  if (process.env.KEEP_PNG) execFileSync('python3', ['-c', 'import sys; from PIL import Image; Image.open(sys.argv[1]).save(sys.argv[2])', join(tmp, 'light.ppm'), process.env.KEEP_PNG]);
  /* 形と画像が合っているかの目印を寸法データに書く */
  const mark = RP.fingerprint(faces);
  const src = readFileSync(planPath, 'utf8');
  const next = src.replace(/("lightMark":\s*)"[^"]*"/, '$1"' + mark + '"');
  if (next !== src) writeFileSync(planPath, next);
  console.log(`${plan.light}（${size.width}×${size.height}、${readFileSync(out).length} バイト、目印 ${mark}）`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
