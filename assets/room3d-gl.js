/* 部屋の3D：描画（WebGL2）。外部のライブラリは使わない。
   部屋そのものは前もって計算した明るさの画像を貼り、家具は置いた場所の明るさで塗る。 */
(function (global) {
  'use strict';

  const RP = global.RoomPlan;

  /* 材質：[模様の番号, 横の細かさ, 縦の細かさ, つや, 金属か] */
  const MATS = {
    plain: [0, 0.01, 0.01, 0.12, 0],
    cloth: [1, 1 / 48, 1 / 48, 0, 0],
    ceiling: [1, 1 / 48, 1 / 48, 0, 0],
    floor: [2, 1 / 240, 1 / 120, 0.55, 0],
    wood: [3, 1 / 70, 1 / 240, 0.35, 0],
    accent: [4, 1 / 90, 1 / 90, 0, 0],
    ext: [5, 1 / 90, 1 / 90, 0.05, 0],
    tile: [5, 1 / 90, 1 / 90, 0.35, 0],
    marble: [6, 1 / 90, 1 / 90, 0.6, 0],
    bath: [0, 0.01, 0.01, 0.25, 0],
    stripe: [7, 1 / 120, 1 / 60, 0.35, 0],
    mosaic: [8, 1 / 32, 1 / 32, 0.2, 0],
    metal: [0, 0.01, 0.01, 0.8, 1],
    gloss: [0, 0.01, 0.01, 0.9, 0],
    concrete: [1, 1 / 100, 1 / 100, 0, 0],
    lamp: [0, 0.01, 0.01, 0, 0],
    oak: [9, 1 / 220, 1 / 60, 0.22, 0],
    fabric: [10, 1 / 30, 1 / 30, 0, 0]
  };
  const MAT_ID = {};
  Object.keys(MATS).forEach((k, i) => { MAT_ID[k] = i; });
  const GROUPS = 24;
  const SHADOWS = 20;
  const BOXES = 8;

  const VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
layout(location=2) in vec3 aCol;
layout(location=3) in vec2 aLm;
layout(location=4) in vec3 aInfo;
uniform mat4 uVP;
uniform vec4 uMove;
uniform float uFlip;
uniform float uCut[${GROUPS}];
out vec3 vPos;
out vec3 vLoc;
out vec3 vNrm;
out vec3 vCol;
out vec2 vLm;
flat out vec3 vLocN;
flat out float vMat;
flat out float vMode;
flat out float vCut;
void main() {
  vec3 p = aPos;
  vec2 q = vec2(p.x * uMove.z - p.z * uMove.w, p.x * uMove.w + p.z * uMove.z);
  p.xz = q + uMove.xy;
  vec3 n = aNrm;
  n.xz = vec2(n.x * uMove.z - n.z * uMove.w, n.x * uMove.w + n.z * uMove.z);
  vPos = p;
  vLoc = aPos;
  vNrm = n;
  vLocN = aNrm;
  vCol = aCol;
  vLm = aLm;
  vMat = aInfo.x;
  vMode = aInfo.z;
  vCut = uCut[int(aInfo.y + 0.5)];
  gl_Position = uVP * vec4(p.x, p.y * uFlip, p.z, 1.0);
}`;

  const FS = `#version 300 es
precision highp float;
precision mediump sampler2DArray;
in vec3 vPos;
in vec3 vLoc;
in vec3 vNrm;
in vec3 vCol;
in vec2 vLm;
flat in vec3 vLocN;
flat in float vMat;
flat in float vMode;
flat in float vCut;
uniform sampler2D uLight;
uniform sampler2DArray uTex;
uniform vec4 uMat[${Object.keys(MATS).length}];
uniform float uMetal[${Object.keys(MATS).length}];
uniform float uRange;
uniform float uHasLight;
uniform vec3 uAmb;
uniform vec3 uAmbDir;
uniform vec3 uEye;
uniform float uFlip;
uniform float uFloorPass;
uniform float uGain;
uniform int uShN;
uniform vec4 uSh[${SHADOWS}];
uniform vec2 uShP[${SHADOWS}];
uniform int uBoxN;
uniform vec3 uBox0[${BOXES}];
uniform vec3 uBox1[${BOXES}];
out vec4 oCol;

vec3 toLinear(vec3 c) { return c * (c * (c * 0.305306011 + 0.682171111) + 0.012522878); }
vec3 toScreen(vec3 c) {
  c = max(c, 0.0);
  c = c / pow(1.0 + pow(c / 1.04, vec3(5.0)), vec3(0.2));
  return pow(c, vec3(1.0 / 2.2));
}

void main() {
  if (vPos.y > vCut) discard;
  int m = int(vMat + 0.5);
  vec4 mi = uMat[m];
  vec3 an = abs(vLocN);
  vec2 uv = an.y > 0.6 ? vLoc.xz : (an.x > an.z ? vLoc.zy : vLoc.xy);
  vec3 tex = texture(uTex, vec3(uv * mi.yz, mi.x)).rgb;
  vec3 alb = toLinear(vCol) * tex * tex;
  vec3 n = normalize(vNrm);
  bool wall = (m == ${MAT_ID.cloth} || m == ${MAT_ID.accent}) && an.y < 0.5;
  if (wall && vMode < 0.5 && vPos.y < 12.0) {
    /* 白い巾木（高さ6cm）と、その上の細いかげ */
    float e = max(fwidth(vPos.y), 0.05);
    alb = mix(vec3(0.80, 0.785, 0.75), alb, smoothstep(6.0 - e, 6.0 + e, vPos.y));
    alb *= 1.0 - 0.45 * min(1.0, 0.7 / e) * (1.0 - smoothstep(0.35, 0.35 + e, abs(vPos.y - 6.3)));
  }

  vec3 light;
  if (vMode < 0.5) {
    if (uHasLight > 0.5) { light = texture(uLight, vLm).rgb; light = light * light * uRange; }
    else light = vec3(0.72 + 0.2 * n.y + 0.06 * n.x);
  } else if (vMode < 1.5) {
    light = vec3(0.84 + 0.12 * n.y + 0.08 * n.z + 0.05 * n.x);
  } else if (vMode < 2.5) {
    light = vec3(1.02 + 0.5 * abs(dot(n, normalize(uEye - vPos))));
  } else {
    float side = 0.68 + 0.32 * n.y;
    light = uAmb * side * (1.0 + 0.16 * dot(n, uAmbDir));
    light *= mix(0.62, 1.0, smoothstep(-6.0, 42.0, vPos.y + max(0.0, n.y) * 60.0));
  }

  /* 家具のかげ */
  if (vMode < 0.5) {
    if (n.y > 0.5 && vPos.y < 3.0) {
      for (int i = 0; i < uShN; i++) {
        vec4 r = uSh[i];
        float s = uShP[i].x;
        float a = smoothstep(-s, s, vPos.x - r.x) - smoothstep(-s, s, vPos.x - r.z);
        float b = smoothstep(-s, s, vPos.z - r.y) - smoothstep(-s, s, vPos.z - r.w);
        light *= 1.0 - uShP[i].y * a * b;
      }
    } else {
      for (int i = 0; i < uBoxN; i++) {
        vec3 d = max(max(uBox0[i] - vPos, vPos - uBox1[i]), 0.0);
        vec3 c = clamp(vPos, uBox0[i], uBox1[i]) - vPos;
        float l = length(d);
        float f = clamp(dot(n, c / max(l, 0.5)) + 0.35, 0.0, 1.0);
        light *= 1.0 - 0.42 * f * exp(-l / 16.0);
      }
    }
  }

  vec3 col = alb * light;
  vec3 v = normalize(uEye - vPos);
  float nv = clamp(dot(n, v), 0.0, 1.0);
  float gloss = mi.w;
  if (gloss > 0.0 && uFloorPass < 0.5) {
    vec3 r = reflect(-v, n);
    float up = smoothstep(-0.35, 0.75, r.y);
    float strip = smoothstep(0.55, 0.95, abs(sin(r.x * 2.1 + 0.7))) * smoothstep(-0.1, 0.35, r.y);
    float lum = dot(light, vec3(0.333));
    vec3 env = (mix(vec3(0.34, 0.32, 0.30), vec3(0.98), up) + 0.35 * strip) * lum;
    float fr = pow(1.0 - nv, 5.0);
    if (uMetal[m] > 0.5) col = mix(col * 0.45, env * alb * 1.25, gloss);
    else col += env * gloss * (0.035 + 0.30 * fr);
  }

  if (uFlip < 0.0) {
    /* 床に映る像：高い所ほどぼんやり */
    float fade = smoothstep(4.0, 170.0, vPos.y);
    col = mix(col, vec3(0.62, 0.61, 0.59) * dot(uAmb, vec3(0.333)), 0.55 * fade);
  }
  float alpha = 1.0;
  if (uFloorPass > 0.5) {
    float fr = 0.05 + 0.62 * pow(1.0 - nv, 3.2);
    alpha = 1.0 - fr * clamp(gloss * 1.6, 0.0, 1.0);
  }
  oCol = vec4(toScreen(col * uGain), alpha);
}`;

  const CAP_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aXZ;
layout(location=1) in vec3 aY;
layout(location=2) in vec3 aCol;
layout(location=3) in float aGroup;
uniform mat4 uVP;
uniform float uCut[${GROUPS}];
out vec3 vCol;
void main() {
  float cut = uCut[int(aGroup + 0.5)];
  float y = min(cut, aY.y);
  bool show = cut > aY.x + 0.3 && (aY.z > 0.5 || cut < aY.y - 0.05);
  vCol = aCol;
  gl_Position = show ? uVP * vec4(aXZ.x, y + 0.02, aXZ.y, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;
  const CAP_FS = `#version 300 es
precision mediump float;
in vec3 vCol;
uniform float uGain;
out vec4 oCol;
void main() { oCol = vec4(vCol * uGain, 1.0); }`;

  /* 1色だけの面（ガラス・床の印・建物の下のかげ） */
  const FLAT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uVP;
uniform mat4 uQuad;
uniform float uFlip;
out vec2 vUV;
out vec3 vPos;
void main() {
  vec4 p = uQuad * vec4(aPos, 1.0);
  vUV = aPos.xy;
  vPos = p.xyz;
  gl_Position = uVP * vec4(p.x, p.y * uFlip, p.z, 1.0);
}`;
  const FLAT_FS = `#version 300 es
precision highp float;
in vec2 vUV;
in vec3 vPos;
uniform vec4 uColor;
uniform vec4 uSoft;
uniform float uCutY;
uniform vec3 uTop;
uniform vec3 uBottom;
uniform float uSky;
out vec4 oCol;
void main() {
  if (vPos.y > uCutY) discard;
  if (uSky > 0.5) { oCol = vec4(mix(uBottom, uTop, smoothstep(0.35, 0.85, vUV.y)), 1.0); return; }
  float a = uColor.a;
  if (uSoft.x > 0.0) {
    vec2 s = uSoft.xy;
    vec2 q = smoothstep(vec2(0.0), s, vUV) * smoothstep(vec2(0.0), s, 1.0 - vUV);
    a *= q.x * q.y;
  }
  oCol = vec4(uColor.rgb * a, a);
}`;

  /* ---------- 行列 ---------- */

  function multiply(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  }
  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    const o = new Float32Array(16);
    o[0] = f / aspect; o[5] = f; o[10] = (far + near) / (near - far); o[11] = -1; o[14] = 2 * far * near / (near - far);
    return o;
  }

  /* カメラの向き。yaw 0 で図の上を向く、pitch はマイナスで見下ろし */
  function basis(yaw, pitch) {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    return { f: [-sy * cp, sp, -cy * cp], r: [cy, 0, -sy], u: [sy * sp, cp, cy * sp] };
  }
  function viewMatrix(eye, b) {
    const o = new Float32Array(16);
    const row = (k, v) => { o[k] = v[0]; o[4 + k] = v[1]; o[8 + k] = v[2]; o[12 + k] = -(v[0] * eye[0] + v[1] * eye[1] + v[2] * eye[2]); };
    row(0, b.r); row(1, b.u); row(2, [-b.f[0], -b.f[1], -b.f[2]]);
    o[15] = 1;
    return o;
  }

  /* ---------- 模様 ---------- */

  function makeTextures(size) {
    const S = size;
    let seed = 7;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    /* くり返しても継ぎ目の出ないノイズ */
    const noise = (cx, cy) => {
      const g = new Float32Array(cx * cy);
      for (let i = 0; i < g.length; i++) g[i] = rand();
      return (u, v) => {
        const x = u * cx;
        const y = v * cy;
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        let fx = x - x0;
        let fy = y - y0;
        fx = fx * fx * (3 - 2 * fx);
        fy = fy * fy * (3 - 2 * fy);
        const a = ((x0 % cx) + cx) % cx;
        const b = ((y0 % cy) + cy) % cy;
        const a1 = (a + 1) % cx;
        const b1 = (b + 1) % cy;
        return (g[b * cx + a] * (1 - fx) + g[b * cx + a1] * fx) * (1 - fy) + (g[b1 * cx + a] * (1 - fx) + g[b1 * cx + a1] * fx) * fy;
      };
    };
    const layers = [];
    const paint = fn => {
      const d = new Uint8Array(S * S * 4);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const c = fn((x + 0.5) / S, (y + 0.5) / S, x, y);
        const o = (y * S + x) * 4;
        const t = typeof c === 'number' ? [c, c, c] : c;
        for (let k = 0; k < 3; k++) d[o + k] = Math.max(0, Math.min(255, t[k] * 255));
        d[o + 3] = 255;
      }
      layers.push(d);
    };

    /* 0 無地 */
    paint(() => 1);
    /* 1 白い壁紙：細い縦の織り目 */
    { const a = noise(128, 16); const b = noise(12, 12); paint((u, v) => 0.955 + 0.03 * a(u, v) + 0.015 * b(u, v)); }
    /* 2 白い床板：幅10cm・横方向、長さはばらばら */
    {
      const rows = 12;
      const tone = [];
      for (let r = 0; r < rows; r++) {
        const cut = [];
        let p = rand() * 0.4;
        while (p < 1) { cut.push(p); p += 0.32 + rand() * 0.34; }
        tone.push({ cut, t: cut.map(() => 0.955 + rand() * 0.035) });
      }
      const g = noise(10, 180);
      paint((u, v) => {
        const r = Math.min(rows - 1, Math.floor(v * rows));
        const row = tone[r];
        let k = row.cut.length - 1;
        for (let i = 0; i < row.cut.length; i++) if (u >= row.cut[i]) k = i;
        if (u < row.cut[0]) k = row.cut.length - 1;
        const fy = Math.abs(v * rows - Math.round(v * rows)) / rows * 120;
        let near = 9;
        row.cut.forEach(c => { near = Math.min(near, Math.abs(u - c) * 240); });
        let c = row.t[k] + 0.022 * (g(u, v) - 0.5);
        if (fy < 0.26) c *= 0.86;
        if (near < 0.35) c *= 0.88;
        return [c, c * 0.995, c * 0.985];
      });
    }
    /* 3 こげ茶の木目（縦） */
    { const a = noise(90, 5); const b = noise(220, 10); paint((u, v) => { const t = 0.72 + 0.2 * a(u, v) + 0.16 * b(u, v); return [t, t * 0.99, t * 0.98]; }); }
    /* 4 こげ茶の壁紙：細い横の織り目 */
    { const a = noise(16, 150); const b = noise(60, 160); paint((u, v) => 0.8 + 0.12 * a(u, v) + 0.1 * b(u, v)); }
    /* 5 タイル：45cm角、うすい石目 */
    {
      const a = noise(9, 9); const b = noise(34, 34);
      paint((u, v) => {
        const x = Math.abs(u * 2 - Math.round(u * 2)) * 45;
        const y = Math.abs(v * 2 - Math.round(v * 2)) * 45;
        const j = Math.min(x, y) < 0.3 ? 0.86 : 1;
        const t = (0.9 + 0.07 * a(u, v) + 0.05 * b(u, v)) * j;
        return [t, t * 0.99, t * 0.97];
      });
    }
    /* 6 黒い石目 */
    {
      const a = noise(5, 5); const b = noise(13, 13); const c = noise(40, 40);
      paint((u, v) => {
        const w = a(u, v) * 1.2 + b(u, v) * 0.7 + c(u, v) * 0.2;
        const vein = Math.max(0, 1 - Math.abs(((w * 3.1) % 1) - 0.5) * 34);
        const x = Math.abs(u * 3 - Math.round(u * 3)) * 30;
        const y = Math.abs(v * 3 - Math.round(v * 3)) * 30;
        const t = 0.2 + 0.05 * c(u, v) + 0.45 * vein * b(u, v);
        return Math.min(x, y) < 0.25 ? 0.12 : [t, t, t * 1.02];
      });
    }
    /* 7 浴室の茶色い横じま */
    { const a = noise(6, 64); const b = noise(24, 128); paint((u, v) => 0.7 + 0.22 * a(u, v) + 0.12 * b(u, v)); }
    /* 8 トイレの細かいモザイク */
    {
      const n = 16;
      const g = Array.from({ length: n * n }, () => 0.72 + rand() * 0.28);
      paint((u, v) => {
        const x = u * n;
        const y = v * n;
        const e = Math.min(x % 1, 1 - x % 1, y % 1, 1 - y % 1);
        return e < 0.12 ? 0.6 : g[Math.floor(y) * n + Math.floor(x)];
      });
    }
    /* 9 明るい木（家具。横に木目） */
    { const a = noise(5, 80); const b = noise(12, 200); paint((u, v) => { const t = 0.86 + 0.1 * a(u, v) + 0.06 * b(u, v); return [t, t * 0.985, t * 0.96]; }); }
    /* 10 布 */
    { const a = noise(170, 170); const b = noise(20, 20); paint((u, v) => 0.9 + 0.08 * a(u, v) + 0.03 * b(u, v)); }
    return { size: S, layers };
  }

  /* ---------- 形を作る ---------- */

  const STRIDE = 28;

  class Mesh {
    constructor() { this.v = []; this.i = []; this.n = 0; }
    vert(p, n, col, mat, group, mode, lm) {
      this.v.push([p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], lm ? lm[0] : 0, lm ? lm[1] : 0, mat, group, mode]);
      return this.n++;
    }
    tri(a, b, c) { this.i.push(a, b, c); }
    quad(p, u, v, n, col, mat, group, mode, lm) {
      const at = (s, t) => [p[0] + u[0] * s + v[0] * t, p[1] + u[1] * s + v[1] * t, p[2] + u[2] * s + v[2] * t];
      const L = (s, t) => lm ? [lm[0] + lm[2] * s, lm[1] + lm[3] * t] : null;
      const a = this.vert(at(0, 0), n, col, mat, group, mode, L(0, 0));
      const b = this.vert(at(1, 0), n, col, mat, group, mode, L(1, 0));
      const c = this.vert(at(1, 1), n, col, mat, group, mode, L(1, 1));
      const d = this.vert(at(0, 1), n, col, mat, group, mode, L(0, 1));
      this.tri(a, b, c);
      this.tri(a, c, d);
    }
    box(x0, z0, y0, x1, z1, y1, col, mat, group, mode) {
      const m = mode == null ? 3 : mode;
      const w = x1 - x0;
      const d = z1 - z0;
      const h = y1 - y0;
      const q = (p, u, v, n) => this.quad(p, u, v, n, col, MAT_ID[mat], group, m);
      q([x0, y1, z0], [0, 0, d], [w, 0, 0], [0, 1, 0]);
      q([x0, y0, z0], [w, 0, 0], [0, 0, d], [0, -1, 0]);
      q([x1, y0, z1], [0, 0, -d], [0, h, 0], [1, 0, 0]);
      q([x0, y0, z0], [0, 0, d], [0, h, 0], [-1, 0, 0]);
      q([x0, y0, z1], [w, 0, 0], [0, h, 0], [0, 0, 1]);
      q([x1, y0, z0], [-w, 0, 0], [0, h, 0], [0, 0, -1]);
    }
    /* 角を丸めた箱 */
    soft(x0, z0, y0, x1, z1, y1, r, col, mat, group, mode) {
      const m = mode == null ? 3 : mode;
      const lo = [x0, y0, z0];
      const hi = [x1, y1, z1];
      const rr = Math.min(r, (x1 - x0) / 2 - 0.01, (y1 - y0) / 2 - 0.01, (z1 - z0) / 2 - 0.01);
      const seg = 3;
      const line = (a, b) => {
        const o = [];
        for (let k = 0; k <= seg; k++) o.push(a + rr * (1 - Math.cos(k / seg * Math.PI / 2)));
        for (let k = seg; k >= 0; k--) o.push(b - rr * (1 - Math.cos(k / seg * Math.PI / 2)));
        return o;
      };
      const id = MAT_ID[mat];
      [[0, 1, 2], [1, 2, 0], [2, 0, 1]].forEach(([k, a, b]) => {
        const la = line(lo[a], hi[a]);
        const lb = line(lo[b], hi[b]);
        [0, 1].forEach(end => {
          const ids = [];
          lb.forEach(vb => la.forEach(va => {
            const p = [0, 0, 0];
            p[k] = end ? hi[k] : lo[k];
            p[a] = va;
            p[b] = vb;
            const c = p.map((q, t) => Math.min(Math.max(q, lo[t] + rr), hi[t] - rr));
            const n = p.map((q, t) => q - c[t]);
            const l = Math.hypot(n[0], n[1], n[2]) || 1;
            const nn = n.map(q => q / l);
            ids.push(this.vert(c.map((q, t) => q + nn[t] * rr), nn, col, id, group, m));
          }));
          const w = la.length;
          for (let j = 0; j < lb.length - 1; j++) for (let i = 0; i < w - 1; i++) {
            const q = [ids[j * w + i], ids[j * w + i + 1], ids[(j + 1) * w + i + 1], ids[(j + 1) * w + i]];
            if (end) { this.tri(q[0], q[1], q[2]); this.tri(q[0], q[2], q[3]); } else { this.tri(q[0], q[2], q[1]); this.tri(q[0], q[3], q[2]); }
          }
        });
      });
    }
    cyl(cx, cz, r, y0, y1, col, mat, group, mode, seg) {
      const m = mode == null ? 3 : mode;
      const n = seg || 20;
      const id = MAT_ID[mat];
      const a = [];
      const b = [];
      const t = [];
      for (let k = 0; k <= n; k++) {
        const q = k / n * Math.PI * 2;
        const c = Math.cos(q);
        const s = Math.sin(q);
        a.push(this.vert([cx + c * r, y0, cz + s * r], [c, 0, s], col, id, group, m));
        b.push(this.vert([cx + c * r, y1, cz + s * r], [c, 0, s], col, id, group, m));
        t.push(this.vert([cx + c * r, y1, cz + s * r], [0, 1, 0], col, id, group, m));
      }
      const o = this.vert([cx, y1, cz], [0, 1, 0], col, id, group, m);
      const u = this.vert([cx, y0, cz], [0, -1, 0], col, id, group, m);
      for (let k = 0; k < n; k++) {
        this.tri(a[k], b[k], b[k + 1]);
        this.tri(a[k], b[k + 1], a[k + 1]);
        this.tri(o, t[k + 1], t[k]);
        this.tri(u, a[k], a[k + 1]);
      }
    }
    data() {
      const buf = new ArrayBuffer(this.n * STRIDE);
      const f = new Float32Array(buf);
      const b8 = new Int8Array(buf);
      const u8 = new Uint8Array(buf);
      const u16 = new Uint16Array(buf);
      this.v.forEach((q, k) => {
        const o = k * STRIDE;
        f[o / 4] = q[0]; f[o / 4 + 1] = q[1]; f[o / 4 + 2] = q[2];
        b8[o + 12] = Math.round(q[3] * 127); b8[o + 13] = Math.round(q[4] * 127); b8[o + 14] = Math.round(q[5] * 127);
        u8[o + 16] = q[6]; u8[o + 17] = q[7]; u8[o + 18] = q[8];
        u16[(o + 20) / 2] = Math.round(q[9] * 65535); u16[(o + 22) / 2] = Math.round(q[10] * 65535);
        u8[o + 24] = q[11]; u8[o + 25] = q[12]; u8[o + 26] = q[13];
      });
      return { vertices: buf, indices: this.n > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i), count: this.i.length, wide: this.n > 65535 };
    }
  }

  /* ---------- 家具の形（中心が原点、正面が +z） ---------- */

  const OAK = [205, 164, 118];
  const OAK2 = [188, 146, 102];

  function tableMesh(w, d, h, g) {
    const m = new Mesh();
    m.soft(-w / 2, -d / 2, h - 3, w / 2, d / 2, h, 1, OAK, 'oak', g);
    const e = 5.5;
    const s = 3;
    m.box(-w / 2 + s + e, -d / 2 + s + 1, h - 10, w / 2 - s - e, -d / 2 + s + 3, h - 3, OAK2, 'oak', g);
    m.box(-w / 2 + s + e, d / 2 - s - 3, h - 10, w / 2 - s - e, d / 2 - s - 1, h - 3, OAK2, 'oak', g);
    m.box(-w / 2 + s + 1, -d / 2 + s + e, h - 10, -w / 2 + s + 3, d / 2 - s - e, h - 3, OAK2, 'oak', g);
    m.box(w / 2 - s - 3, -d / 2 + s + e, h - 10, w / 2 - s - 1, d / 2 - s - e, h - 3, OAK2, 'oak', g);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => {
      const x = a * (w / 2 - s - e / 2);
      const z = b * (d / 2 - s - e / 2);
      m.box(x - e / 2, z - e / 2, 0, x + e / 2, z + e / 2, h - 3, OAK2, 'oak', g);
    });
    return m;
  }

  function chairMesh(g) {
    const m = new Mesh();
    const w = RP.CHAIR.w;
    const d = RP.CHAIR.d;
    const seat = [222, 217, 207];
    m.soft(-w / 2 + 0.5, -d / 2 + 4, 41, w / 2 - 0.5, d / 2, 46, 2, seat, 'fabric', g);
    m.soft(-w / 2 + 1, -d / 2, 58, w / 2 - 1, -d / 2 + 4, 79, 1.8, seat, 'fabric', g);
    const e = 3.2;
    [[-1, 1], [1, 1]].forEach(([a, b]) => {
      const x = a * (w / 2 - 3);
      const z = b * (d / 2 - 3.5);
      m.box(x - e / 2, z - e / 2, 0, x + e / 2, z + e / 2, 41, OAK2, 'oak', g);
    });
    [-1, 1].forEach(a => {
      const x = a * (w / 2 - 3);
      m.box(x - e / 2, -d / 2 + 1, 0, x + e / 2, -d / 2 + 1 + e, 66, OAK2, 'oak', g);
    });
    return m;
  }

  /* 作業用の椅子。食卓の椅子と見分けられるよう、濃い色で足は1本 */
  function workChairMesh(g) {
    const m = new Mesh();
    const w = RP.CHAIR.w;
    const d = RP.CHAIR.d;
    const seat = [92, 100, 116];
    const dark = [58, 60, 65];
    m.soft(-w / 2 + 0.5, -d / 2 + 5, 42, w / 2 - 0.5, d / 2, 48, 2.6, seat, 'fabric', g);
    m.soft(-w / 2 + 2, -d / 2, 56, w / 2 - 2, -d / 2 + 5, 90, 2.4, seat, 'fabric', g);
    m.box(-3, -d / 2 + 2, 44, 3, -d / 2 + 4, 60, dark, 'plain', g);
    m.cyl(0, 1, 2.6, 6, 42, dark, 'plain', g, 3, 12);
    [0, 1].forEach(k => {
      const r = 19;
      if (k) m.box(-r, -1, 4, r, 3, 7, dark, 'plain', g); else m.box(-2, -r + 1, 4, 2, r + 1, 7, dark, 'plain', g);
      [-1, 1].forEach(a => m.cyl(k ? a * (r - 1.5) : 0, k ? 1 : 1 + a * (r - 1.5), 2.2, 0, 4.4, dark, 'plain', g, 3, 10));
    });
    return m;
  }

  /* 2人掛けソファ。大きさを変えても、ひじ・背・座面の割合が崩れないようにする */
  function sofaMesh(w, d, h, g) {
    const m = new Mesh();
    const cloth = [139, 151, 143];
    const pale = [150, 162, 154];
    const arm = Math.min(14, w * 0.13);
    const back = Math.min(18, d * 0.24);
    const leg = Math.min(10, h * 0.14);
    const seat = Math.min(43, h * 0.54);
    const base = Math.max(leg + 2, seat - 15);
    const side = Math.min(h - 2, seat + 15);
    const x0 = -w / 2;
    const x1 = w / 2;
    const z0 = -d / 2;
    const z1 = d / 2;
    const e = Math.min(4, w / 8, d / 8);
    [[x0 + 3, z0 + 3], [x1 - 3 - e, z0 + 3], [x0 + 3, z1 - 3 - e], [x1 - 3 - e, z1 - 3 - e]].forEach(([a, b]) => m.box(a, b, 0, a + e, b + e, leg + 1, OAK2, 'oak', g));
    m.soft(x0 + 1, z0 + 1, leg, x1 - 1, z1 - 2, base + 1, 1.5, cloth, 'fabric', g);
    m.soft(x0, z0, leg, x1, z0 + back, h - 3, 4, cloth, 'fabric', g);
    m.soft(x0, z0, leg, x0 + arm, z1, side, 4, cloth, 'fabric', g);
    m.soft(x1 - arm, z0, leg, x1, z1, side, 4, cloth, 'fabric', g);
    const inner = w - arm * 2;
    const n = Math.max(1, Math.round(inner / 56));
    for (let k = 0; k < n; k++) {
      const a = x0 + arm + inner * k / n + 0.4;
      const b = x0 + arm + inner * (k + 1) / n - 0.4;
      m.soft(a, z0 + back, base, b, z1 - 0.5, seat, 4, pale, 'fabric', g);
      m.soft(a, z0 + back - 4, seat - 3, b, z0 + back + Math.min(13, d * 0.16), h, 5, pale, 'fabric', g);
    }
    return m;
  }

  /* 作業デスク：濃い木の天板に黒い脚。食卓と見分けられるよう、ノートパソコンを置く */
  function deskMesh(w, d, h, g) {
    const m = new Mesh();
    const top = [136, 101, 74];
    const dark = [52, 53, 57];
    const e = 3.2;
    m.soft(-w / 2, -d / 2, h - 3, w / 2, d / 2, h, 0.8, top, 'oak', g);
    [-1, 1].forEach(a => {
      const x = a * (w / 2 - 4 - e / 2);
      [-1, 1].forEach(b => { const z = b * (d / 2 - 3 - e / 2); m.box(x - e / 2, z - e / 2, 0, x + e / 2, z + e / 2, h - 3, dark, 'plain', g); });
      m.box(x - e / 2, -d / 2 + 3 + e, 0, x + e / 2, d / 2 - 3 - e, 3, dark, 'plain', g);
      m.box(x - e / 2, -d / 2 + 3 + e, h - 6, x + e / 2, d / 2 - 3 - e, h - 3, dark, 'plain', g);
    });
    m.box(-w / 2 + 4 + e, -d / 2 + 3, h - 9, w / 2 - 4 - e, -d / 2 + 5, h - 3, dark, 'plain', g);
    if (w >= 50 && d >= 45) {
      const metal = [186, 189, 194];
      const z = -d / 2 + 14;
      m.soft(-16, z, h, 16, z + 22, h + 1.5, 0.6, metal, 'plain', g);
      m.box(-14, z + 2.5, h + 1.5, 14, z + 12, h + 1.75, [70, 72, 78], 'plain', g);
      m.soft(-16, z - 1.4, h + 0.8, 16, z - 0.2, h + 22, 0.5, metal, 'plain', g);
      m.box(-15, z - 0.2, h + 2.4, 15, z, h + 21, [44, 58, 84], 'gloss', g);
    }
    return m;
  }

  function fridgeMesh(w, d, h, g) {
    const m = new Mesh();
    const body = [226, 226, 223];
    const door = [238, 237, 233];
    const dark = [70, 70, 72];
    m.box(-w / 2 + 1.5, -d / 2 + 2, 0, w / 2 - 1.5, d / 2 - 7, 5, dark, 'plain', g);
    m.soft(-w / 2, -d / 2, 4, w / 2, d / 2 - 6.4, h, 1, body, 'gloss', g);
    m.box(-w / 2 + 1, d / 2 - 6.6, 5, w / 2 - 1, d / 2 - 5.4, h - 1.5, dark, 'plain', g);
    const f = (x0, x1, y0, y1) => m.soft(x0 + 0.35, d / 2 - 5.6, y0 + 0.35, x1 - 0.35, d / 2, y1 - 0.35, 1.1, door, 'gloss', g);
    const a = h * 0.44;
    const b = h * 0.24;
    if (w > 62) { f(-w / 2, 0, a, h); f(0, w / 2, a, h); } else f(-w / 2, w / 2, a, h);
    if (w > 62) { f(-w / 2, 0, h * 0.35, a); f(0, w / 2, h * 0.35, a); f(-w / 2, w / 2, b * 0.78, h * 0.35); f(-w / 2, w / 2, 5, b * 0.78); } else { f(-w / 2, w / 2, b, a); f(-w / 2, w / 2, 5, b); }
    return m;
  }

  function bedMesh(w, d, h, g) {
    const m = new Mesh();
    const frame = d > 198;
    const head = frame ? 5 : 0;
    const white = [246, 244, 240];
    const duvet = [158, 173, 190];
    const x0 = -w / 2;
    const x1 = w / 2;
    const z0 = -d / 2;
    const z1 = d / 2;
    if (frame) {
      m.soft(x0, z0, 0, x1, z0 + head, 84, 1.2, OAK, 'oak', g);
      m.box(x0, z0 + head, 10, x0 + 2.6, z1, 28, OAK, 'oak', g);
      m.box(x1 - 2.6, z0 + head, 10, x1, z1, 28, OAK, 'oak', g);
      m.box(x0 + 2.6, z1 - 2.6, 10, x1 - 2.6, z1, 28, OAK, 'oak', g);
      m.box(x0 + 2.6, z0 + head, 20, x1 - 2.6, z1 - 2.6, 24, OAK2, 'oak', g);
      [[x0, z1 - 6], [x1 - 6, z1 - 6]].forEach(([a, b]) => m.box(a + 0.4, b, 0, a + 5.6, b + 5.6, 10, OAK2, 'oak', g));
    } else {
      m.box(x0 + 1, z0 + 1, 13, x1 - 1, z1 - 1, 20, [196, 192, 184], 'fabric', g);
      [[x0 + 8, z0 + 8], [x1 - 14, z0 + 8], [x0 + 8, z1 - 14], [x1 - 14, z1 - 14]].forEach(([a, b]) => m.box(a, b, 0, a + 6, b + 6, 13, OAK2, 'oak', g));
    }
    const e = frame ? 2.8 : 0;
    m.soft(x0 + e, z0 + head + 0.5, frame ? 24 : 19, x1 - e, z1 - e, h, 4, white, 'fabric', g);
    const top = h;
    const from = z0 + d * 0.33;
    m.soft(x0 + e - 1.4, from, frame ? 27 : 24, x1 - e + 1.4, z1 - e + 1, top + 6, 5, duvet, 'fabric', g);
    m.soft(x0 + e - 1.8, from - 6, frame ? 29 : 26, x1 - e + 1.8, from + 22, top + 7.5, 5, [238, 238, 236], 'fabric', g);
    m.soft(-32, z0 + head + 6, top - 1.5, 32, z0 + head + 46, top + 10, 5.4, [252, 251, 249], 'fabric', g);
    return m;
  }

  const SHAPES = { table: tableMesh, sofa: sofaMesh, desk: deskMesh, fridge: fridgeMesh, bed: bedMesh };

  /* 床に落ちるかげ：[x0,z0,x1,z1, ぼかし, 濃さ]（家具の中心から） */
  function shadowsOf(it) {
    const w = it.w / 2;
    const d = it.d / 2;
    if (it.type === 'fridge') return [[-w, -d, w, d, 9, 0.62], [-w - 6, -d - 6, w + 6, d + 6, 26, 0.26]];
    if (it.type === 'bed') return [[-w, -d, w, d, 13, 0.6], [-w - 4, -d - 4, w + 4, d + 4, 30, 0.22]];
    if (it.type === 'sofa') return [[-w, -d, w, d, 12, 0.6], [-w - 5, -d - 5, w + 5, d + 5, 28, 0.24]];
    return [[-w, -d, w, d, 34, 0.42]];
  }

  /* ---------- 描画 ---------- */

  function View(canvas, model, stat) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, stencil: true, powerPreference: 'default' });
    if (!gl) return null;
    const self = this;
    self.gl = gl;
    self.model = model;
    self.stat = stat;
    self.cut = new Float32Array(GROUPS).fill(1e4);
    self.objects = [];
    self.lightReady = false;

    const program = (vs, fs) => {
      const p = gl.createProgram();
      [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(([t, src]) => {
        const s = gl.createShader(t);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      });
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
      const u = {};
      const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) {
        const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, '');
        u[name] = gl.getUniformLocation(p, name);
      }
      return { p, u };
    };

    self.main = program(VS, FS);
    self.capP = program(CAP_VS, CAP_FS);
    self.flat = program(FLAT_VS, FLAT_FS);

    self.upload = mesh => {
      const d = mesh.data();
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const vb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, d.vertices, gl.STATIC_DRAW);
      const ib = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, d.indices, gl.STATIC_DRAW);
      [[0, 3, gl.FLOAT, false, 0], [1, 3, gl.BYTE, true, 12], [2, 3, gl.UNSIGNED_BYTE, true, 16], [3, 2, gl.UNSIGNED_SHORT, true, 20], [4, 3, gl.UNSIGNED_BYTE, false, 24]].forEach(([l, n, t, q, o]) => {
        gl.enableVertexAttribArray(l);
        gl.vertexAttribPointer(l, n, t, q, STRIDE, o);
      });
      gl.bindVertexArray(null);
      return { vao, count: d.count, type: d.wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, free() { gl.deleteVertexArray(vao); gl.deleteBuffer(vb); gl.deleteBuffer(ib); } };
    };

    /* 部屋（床・天井・その他に分ける） */
    const size = stat.size;
    const lmOf = f => f.lm ? [(f.lm[0] + 0.5) / size.width, (f.lm[1] + 0.5) / size.height, (f.lm[2] - 1) / size.width, (f.lm[3] - 1) / size.height] : null;
    const floor = new Mesh();
    const room = new Mesh();
    const top = new Mesh();
    stat.faces.forEach(f => {
      const t = f.floor ? floor : f.ceiling ? top : room;
      let p = f.p;
      let u = f.u;
      let v = f.v;
      let lm = lmOf(f);
      if (f.floor) {
        /* 床は壁の下まで少し広げて、境目のすき間を防ぐ */
        const lu = Math.hypot(u[0], u[1], u[2]);
        const lv = Math.hypot(v[0], v[1], v[2]);
        const e = 0.6;
        const su = 1 + 2 * e / lu;
        const sv = 1 + 2 * e / lv;
        p = [p[0] - (u[0] / lu + v[0] / lv) * e, p[1] - 0.01, p[2] - (u[2] / lu + v[2] / lv) * e];
        u = u.map(q => q * su);
        v = v.map(q => q * sv);
      }
      t.quad(p, u, v, f.n, f.col, MAT_ID[f.mat], f.group, f.lit ? 0 : f.mat === 'lamp' ? 2 : 1, lm);
    });
    const g = stat.free;
    const small = new Mesh();
    const smallTop = new Mesh();
    stat.round.forEach(q => {
      const t = q.ceiling ? smallTop : small;
      if (q.smooth) t.soft(q.c[0] - q.r, q.c[1] - q.r - 4, q.h0, q.c[0] + q.r, q.c[1] + q.r + 4, q.h1, 6, q.col, q.mat, q.group);
      else t.cyl(q.c[0], q.c[1], q.r, q.h0, q.h1, q.col, q.mat, q.group, q.mat === 'lamp' ? 2 : 3);
    });
    self.floorVao = self.upload(floor);
    self.roomVao = self.upload(room);
    self.topVao = self.upload(top);
    self.smallVao = self.upload(small);
    self.smallTopVao = self.upload(smallTop);
    self.free = g;

    /* 切り口 */
    {
      const caps = stat.caps;
      const d = new Float32Array(caps.length * 4 * 9);
      const ix = new Uint16Array(caps.length * 6);
      let o = 0;
      caps.forEach((c, k) => {
        const lin = c.kind === 'wall' ? c.col : c.kind === 'wood' ? [54, 39, 32] : c.col.map(v => v * 0.86);
        [[c.r[0], c.r[1]], [c.r[0], c.r[3]], [c.r[2], c.r[3]], [c.r[2], c.r[1]]].forEach(p => {
          d.set([p[0], p[1], c.h0, c.h1, c.kind === 'wall' && c.h1 >= model.H - 0.1 ? 1 : 0, lin[0] / 255, lin[1] / 255, lin[2] / 255, c.group], o);
          o += 9;
        });
        ix.set([0, 1, 2, 0, 2, 3].map(v => v + k * 4), k * 6);
      });
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ix, gl.STATIC_DRAW);
      [[0, 2, 0], [1, 3, 8], [2, 3, 20], [3, 1, 32]].forEach(([l, n, q]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 36, q); });
      gl.bindVertexArray(null);
      self.capVao = { vao, count: ix.length };
    }
    /* 1枚の四角 */
    {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      self.quadVao = vao;
    }

    /* 模様の画像 */
    const tx = makeTextures(512);
    self.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, self.tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 10, gl.RGBA8, tx.size, tx.size, tx.layers.length);
    tx.layers.forEach((d, k) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, k, tx.size, tx.size, 1, gl.RGBA, gl.UNSIGNED_BYTE, d));
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    if (an) gl.texParameterf(gl.TEXTURE_2D_ARRAY, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));

    /* 明るさの画像（届くまでは無地の光） */
    self.lightTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, self.lightTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([160, 160, 160, 255]));

    const mats = new Float32Array(Object.keys(MATS).length * 4);
    const metal = new Float32Array(Object.keys(MATS).length);
    Object.keys(MATS).forEach((k, i) => { mats.set(MATS[k].slice(0, 4), i * 4); metal[i] = MATS[k][4]; });
    gl.useProgram(self.main.p);
    gl.uniform4fv(self.main.u.uMat, mats);
    gl.uniform1fv(self.main.u.uMetal, metal);
    gl.uniform1i(self.main.u.uLight, 0);
    gl.uniform1i(self.main.u.uTex, 1);
    gl.uniform1f(self.main.u.uRange, RP.LIGHT.range);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.depthFunc(gl.LEQUAL);
  }

  /* 明るさの画像を貼る。床の明るさは家具を塗るときにも使う */
  View.prototype.setLight = function (img) {
    const gl = this.gl;
    const size = this.stat.size;
    if (img.naturalWidth !== size.width || img.naturalHeight !== size.height) return false;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach(k => gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR));
    [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach(k => gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE));
    const c = document.createElement('canvas');
    c.width = size.width;
    c.height = size.height;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0);
    this.floors = this.stat.faces.filter(f => f.floor && f.lm).map(f => ({
      r: [f.p[0], f.p[2], f.p[0] + f.v[0], f.p[2] + f.u[2]],
      w: f.lm[2], h: f.lm[3],
      d: x.getImageData(f.lm[0], f.lm[1], f.lm[2], f.lm[3]).data
    }));
    this.lightReady = true;
    return true;
  };

  /* その場所の床の明るさ */
  View.prototype.floorLight = function (px, pz) {
    if (!this.floors) return [0.92, 0.92, 0.92];
    const f = this.floors.find(q => px >= q.r[0] && px <= q.r[2] && pz >= q.r[1] && pz <= q.r[3]);
    if (!f) return [0.8, 0.8, 0.8];
    const i = Math.round((pz - f.r[1]) / (f.r[3] - f.r[1]) * (f.w - 1));
    const j = Math.round((px - f.r[0]) / (f.r[2] - f.r[0]) * (f.h - 1));
    const o = (j * f.w + i) * 4;
    return [0, 1, 2].map(k => (f.d[o + k] / 255) ** 2 * RP.LIGHT.range);
  };

  function averageLight(view, r) {
    const s = [0, 0, 0];
    let n = 0;
    let gx = 0;
    let gz = 0;
    for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) {
      const x = r[0] - 12 + (r[2] - r[0] + 24) * a / 4;
      const z = r[1] - 12 + (r[3] - r[1] + 24) * b / 4;
      const c = view.floorLight(x, z);
      const l = (c[0] + c[1] + c[2]) / 3;
      s[0] += c[0]; s[1] += c[1]; s[2] += c[2];
      gx += l * (a - 2);
      gz += l * (b - 2);
      n++;
    }
    const l = Math.hypot(gx, gz) || 1;
    const k = Math.min(1, l / 6);
    return { amb: s.map(v => v / n), dir: [gx / l * k, 0, gz / l * k] };
  }

  /* 家具を並べ直す */
  View.prototype.setItems = function (items, seats) {
    const cache = this.cache || (this.cache = {});
    const g = this.free;
    const shape = (key, make) => {
      if (!cache[key]) cache[key] = this.upload(make());
      return cache[key];
    };
    const list = [];
    const shadows = [];
    const boxes = [];
    const turn = (r, it) => {
      const a = it.rot * Math.PI / 180;
      const c = Math.round(Math.cos(a));
      const s = Math.round(Math.sin(a));
      const p = [r[0] * c - r[1] * s, r[0] * s + r[1] * c];
      const q = [r[2] * c - r[3] * s, r[2] * s + r[3] * c];
      return [it.x + Math.min(p[0], q[0]), it.y + Math.min(p[1], q[1]), it.x + Math.max(p[0], q[0]), it.y + Math.max(p[1], q[1])];
    };
    items.forEach(it => {
      if (it.off) return;
      const mesh = shape([it.type, it.w, it.d, it.h].join('_'), () => SHAPES[it.type](it.w, it.d, it.h, g));
      list.push({ mesh, x: it.x, z: it.y, rot: it.rot, light: averageLight(this, RP.rectOf(it)), id: it.id, at: [it.x, it.y] });
      shadowsOf(it).forEach(s => shadows.push({ r: turn(s, it), soft: s[4], dark: s[5], id: it.id }));
      const r = RP.rectOf(it);
      if (it.type !== 'table' && it.type !== 'desk') boxes.push({ lo: [r[0], 0, r[1]], hi: [r[2], it.h, r[3]], id: it.id });
    });
    /* 椅子は机と一緒に動く */
    (seats || []).forEach(s => {
      const own = items.find(it => it.id === s.of);
      const mesh = own.type === 'desk' ? shape('chair2', () => workChairMesh(g)) : shape('chair', () => chairMesh(g));
      const q = { x: s.x, y: s.y, rot: s.rot, w: RP.CHAIR.w, d: RP.CHAIR.d };
      list.push({ mesh, x: s.x, z: s.y, rot: s.rot, light: averageLight(this, [s.x - 20, s.y - 20, s.x + 20, s.y + 20]), id: own.id, at: [own.x, own.y] });
      shadows.push({ r: turn([-20, -22, 20, 22], q), soft: 18, dark: 0.4, id: own.id });
    });
    this.objects = list;
    this.shadows = shadows.slice(0, SHADOWS);
    this.boxes = boxes.slice(0, BOXES);
  };

  /* 動いている途中の見た目の位置と角度。motion は家具ごとのずれ {x, y, spin}（中心 at のまわりに回す） */
  function shownAt(q, motion) {
    const m = motion && motion[q.id];
    const a = (q.rot + (m ? m.spin : 0)) * Math.PI / 180;
    if (!m) return { x: q.x, z: q.z, a };
    const s = m.spin * Math.PI / 180;
    const [dx, dz] = [q.x - q.at[0], q.z - q.at[1]];
    return { x: q.at[0] + m.x + dx * Math.cos(s) - dz * Math.sin(s), z: q.at[1] + m.y + dx * Math.sin(s) + dz * Math.cos(s), a };
  }

  View.prototype.draw = function (cam, opt) {
    const gl = this.gl;
    const motion = opt.motion || {};
    const still0 = { x: 0, y: 0 };
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const inside = opt.inside;
    const b = basis(cam.yaw, cam.pitch);
    const proj = perspective(cam.fov, w / h, cam.near || 8, cam.far || 9000);
    const vp = multiply(proj, viewMatrix(cam.eye, b));
    this.vp = vp;
    gl.viewport(0, 0, w, h);
    const bg = opt.background;
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clearStencil(0);
    gl.stencilMask(0xff);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);

    const F = this.flat;
    const quad = (m, color, soft, cutY, flip) => {
      gl.useProgram(F.p);
      gl.uniformMatrix4fv(F.u.uVP, false, vp);
      gl.uniformMatrix4fv(F.u.uQuad, false, m);
      gl.uniform1f(F.u.uFlip, flip || 1);
      gl.uniform4fv(F.u.uColor, color);
      gl.uniform4fv(F.u.uSoft, soft || [0, 0, 0, 0]);
      gl.uniform1f(F.u.uCutY, cutY == null ? 1e5 : cutY);
      gl.uniform1f(F.u.uSky, 0);
      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };
    const place = (p, u, v) => new Float32Array([u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, 0, 0, 1, 0, p[0], p[1], p[2], 1]);

    if (inside) {
      /* 窓の外の空 */
      gl.useProgram(F.p);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.uniformMatrix4fv(F.u.uVP, false, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
      gl.uniformMatrix4fv(F.u.uQuad, false, place([-1, -1, 0], [2, 0, 0], [0, 2, 0]));
      gl.uniform1f(F.u.uFlip, 1);
      gl.uniform1f(F.u.uCutY, 1e5);
      gl.uniform1f(F.u.uSky, 1);
      gl.uniform3f(F.u.uTop, 0.87, 0.93, 0.98);
      gl.uniform3f(F.u.uBottom, 0.96, 0.975, 0.985);
      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
    } else {
      /* 建物の下のやわらかいかげ */
      const o = this.model;
      const e = 90;
      const x0 = o.X[0] - e;
      const z0 = o.Y[0] - e;
      const lx = o.X[o.nx] - o.X[0] + 2 * e;
      const lz = o.Y[o.ny] - o.Y[0] + 2 * e;
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      quad(place([x0, -13, z0], [lx, 0, 0], [0, 0, lz]), [0.06, 0.09, 0.17, 0.3], [0.17, 0.32, 0, 0]);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
    }

    const M = this.main;
    const setMain = () => {
      gl.useProgram(M.p);
      gl.uniformMatrix4fv(M.u.uVP, false, vp);
      gl.uniform3fv(M.u.uEye, cam.eye);
      gl.uniform1fv(M.u.uCut, this.cut);
      gl.uniform1f(M.u.uHasLight, this.lightReady ? 1 : 0);
      gl.uniform1f(M.u.uGain, opt.gain || 1);
      gl.uniform1f(M.u.uFloorPass, 0);
      const s = this.shadows || [];
      gl.uniform1i(M.u.uShN, s.length);
      if (s.length) {
        gl.uniform4fv(M.u.uSh, new Float32Array(s.flatMap(({ r, id }) => { const m = motion[id] || still0; return [r[0] + m.x, r[1] + m.y, r[2] + m.x, r[3] + m.y]; })));
        gl.uniform2fv(M.u.uShP, new Float32Array(s.flatMap(q => [q.soft, q.dark])));
      }
      const bx = this.boxes || [];
      gl.uniform1i(M.u.uBoxN, bx.length);
      if (bx.length) {
        const move = (p, id) => { const m = motion[id] || still0; return [p[0] + m.x, p[1], p[2] + m.y]; };
        gl.uniform3fv(M.u.uBox0, new Float32Array(bx.flatMap(q => move(q.lo, q.id))));
        gl.uniform3fv(M.u.uBox1, new Float32Array(bx.flatMap(q => move(q.hi, q.id))));
      }
    };
    const still = v => {
      gl.uniform4f(M.u.uMove, 0, 0, 1, 0);
      gl.bindVertexArray(v.vao);
      gl.drawElements(gl.TRIANGLES, v.count, v.type, 0);
    };
    const things = flip => {
      gl.uniform1f(M.u.uFlip, flip);
      gl.uniform3f(M.u.uAmb, 0.9, 0.89, 0.87);
      gl.uniform3f(M.u.uAmbDir, 0, 0, 0);
      still(this.roomVao);
      still(this.smallVao);
      if (inside) { still(this.topVao); still(this.smallTopVao); }
      this.objects.forEach(q => {
        const t = shownAt(q, motion);
        gl.uniform4f(M.u.uMove, t.x, t.z, Math.cos(t.a), Math.sin(t.a));
        gl.uniform3fv(M.u.uAmb, q.light.amb);
        gl.uniform3fv(M.u.uAmbDir, q.light.dir);
        gl.bindVertexArray(q.mesh.vao);
        gl.drawElements(gl.TRIANGLES, q.mesh.count, q.mesh.type, 0);
      });
    };
    const windows = flip => {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      this.stat.glass.forEach(q => {
        const cut = this.cut[q.group];
        const c = q.frost ? (inside ? [0.93, 0.95, 0.96, 0.62] : [0.78, 0.86, 0.9, 0.42]) : (inside ? [0.9, 0.96, 1, 0.1] : [0.62, 0.78, 0.88, 0.34]);
        quad(place(q.p, q.u, q.v), c, null, cut, flip);
      });
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
    };

    const mirror = opt.mirror !== false;
    if (mirror) {
      /* 白い床のつや：床に部屋を映してから、床を半分すかして重ねる */
      setMain();
      gl.uniform1f(M.u.uFlip, 1);
      gl.enable(gl.STENCIL_TEST);
      gl.stencilFunc(gl.ALWAYS, 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      gl.colorMask(false, false, false, false);
      gl.depthMask(false);
      still(this.floorVao);
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      gl.stencilFunc(gl.EQUAL, 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      gl.frontFace(gl.CW);
      things(-1);
      if (inside) windows(-1);
      gl.frontFace(gl.CCW);
      gl.disable(gl.STENCIL_TEST);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      setMain();
      gl.uniform1f(M.u.uFlip, 1);
      gl.uniform1f(M.u.uFloorPass, 1);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      still(this.floorVao);
      gl.disable(gl.BLEND);
      gl.uniform1f(M.u.uFloorPass, 0);
    } else {
      setMain();
      gl.uniform1f(M.u.uFlip, 1);
      still(this.floorVao);
    }
    setMain();
    things(1);

    /* 切り口 */
    if (!inside) {
      gl.useProgram(this.capP.p);
      gl.uniformMatrix4fv(this.capP.u.uVP, false, vp);
      gl.uniform1fv(this.capP.u.uCut, this.cut);
      gl.uniform1f(this.capP.u.uGain, 1);
      gl.bindVertexArray(this.capVao.vao);
      gl.disable(gl.CULL_FACE);
      gl.drawElements(gl.TRIANGLES, this.capVao.count, gl.UNSIGNED_SHORT, 0);
      gl.enable(gl.CULL_FACE);
    }
    windows(1);
    gl.bindVertexArray(null);
  };

  /* 3Dの点が画面のどこに見えるか（CSSピクセル） */
  View.prototype.project = function (p, width, height) {
    const m = this.vp;
    const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
    const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    return { x: (x / w + 1) / 2 * width, y: (1 - y / w) / 2 * height, front: w > 1 };
  };

  /* ---------- 3Dが使えない端末：真上からの図だけを描く ---------- */

  function FlatView(canvas, model) {
    this.canvas = canvas;
    this.c = canvas.getContext('2d');
    this.model = model;
    this.items = [];
    this.seats = [];
    this.cut = new Float32Array(GROUPS);
  }
  FlatView.prototype.project = View.prototype.project;
  FlatView.prototype.setLight = () => false;
  FlatView.prototype.setItems = function (items, seats) { this.items = items; this.seats = seats || []; };
  FlatView.prototype.draw = function (cam, opt) {
    const c = this.c;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const { plan, cells } = this.model;
    this.vp = multiply(perspective(cam.fov, W / H, cam.near, cam.far), viewMatrix(cam.eye, basis(cam.yaw, cam.pitch)));
    const css = v => 'rgb(' + v.map(q => Math.round(q)).join(',') + ')';
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = css(opt.background.map(v => v * 255));
    c.fillRect(0, 0, W, H);
    const shape = (pts, col) => {
      c.beginPath();
      pts.forEach((p, k) => { const q = this.project([p[0], 0, p[1]], W, H); if (k) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); });
      c.closePath();
      c.fillStyle = col;
      c.fill();
      c.strokeStyle = col;             // 境目のすき間を消す
      c.lineWidth = 1;
      c.stroke();
    };
    const rect = (r, col) => shape([[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]], col);
    const FLOOR = { wood: '#F2EDE3', tile: '#DED2C2', marble: '#4A4A4E', bath: '#F6F4EF', plain: '#F6F4EF' };
    const WALL = '#686B72';
    const BROWN = '#4A3429';
    if (plan.balcony) rect(plan.balcony, '#C9CBCB');
    plan.rooms.forEach(r => r.rects.forEach(q => rect(q, FLOOR[r.floor])));
    cells.forEach(q => { if (q.type === 'wall') rect(q.rect, WALL); });
    plan.openings.forEach(o => {
      const r = o.rect;
      const x = (r[2] - r[0]) > (r[3] - r[1]);
      if (['sash', 'glassdoor', 'window'].includes(o.kind)) { rect(r, '#8FBAD8'); return; }
      if (o.kind === 'entrance') { rect(r, BROWN); return; }
      rect(r, FLOOR.wood);
      if (o.kind === 'step') return;
      if (o.kind === 'closet') { rect(x ? [r[0], r[1], r[2], r[1] + 3] : [r[0], r[1], r[0] + 3, r[3]], BROWN); return; }
      const f = o.frame || 0;
      if (f) {
        rect(x ? [r[0], r[1], r[0] + f, r[3]] : [r[0], r[1], r[2], r[1] + f], BROWN);
        rect(x ? [r[2] - f, r[1], r[2], r[3]] : [r[0], r[3] - f, r[2], r[3]], BROWN);
      }
      const m = x ? (r[1] + r[3]) / 2 : (r[0] + r[2]) / 2;
      const from = o.leafFrom || (x ? r[0] : r[1]);
      rect(x ? [from, m - 2, r[2], m + 2] : [m - 2, from, m + 2, r[3]], BROWN);
    });
    const k = plan.kitchen;
    rect([k.rect[0], k.rect[1], k.rect[2], k.rect[1] + k.work], '#C9CCCE');
    rect([k.rect[0], k.rect[1] + k.work, k.rect[2], k.rect[3]], BROWN);
    rect([k.rect[0] + 9, k.rect[1] + 7, k.rect[0] + 69, k.rect[1] + 54], '#2A2A2C');
    rect([k.rect[0] + 116, k.rect[1] + 9, k.rect[0] + 180, k.rect[1] + 52], '#9EA2A5');
    /* 家具：中心と向きから四角を置く */
    const part = (it, x0, y0, x1, y1, col) => {
      const owner = it.type ? it : this.items.find(q => q.id === it.of);               // 椅子は机と一緒に動く
      const t = shownAt({ x: it.x, z: it.y, rot: it.rot, id: owner.id, at: [owner.x, owner.y] }, opt.motion);
      const cs = Math.cos(t.a);
      const sn = Math.sin(t.a);
      shape([[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(p => [t.x + p[0] * cs - p[1] * sn, t.z + p[0] * sn + p[1] * cs]), col);
    };
    this.seats.forEach(s => part(s, -21, -22, 21, 22, this.items.find(q => q.id === s.of).type === 'desk' ? '#5C6474' : '#D9D3C7'));
    this.items.forEach(it => {
      if (it.off) return;
      const w = it.w / 2;
      const d = it.d / 2;
      if (it.type === 'table') part(it, -w, -d, w, d, '#CDA476');
      if (it.type === 'desk') {
        part(it, -w, -d, w, d, '#88654A');
        if (it.w >= 50 && it.d >= 45) { part(it, -16, -d + 14, 16, -d + 36, '#BABDC2'); part(it, -14, -d + 16.5, 14, -d + 26, '#46484E'); }
      }
      if (it.type === 'sofa') {
        const arm = Math.min(14, it.w * 0.13);
        const back = Math.min(18, it.d * 0.24) + Math.min(13, it.d * 0.16);
        const n = Math.max(1, Math.round((it.w - arm * 2) / 56));
        part(it, -w, -d, w, d, '#7F8B82');
        for (let k = 0; k < n; k++) {
          const s = (it.w - arm * 2) / n;
          part(it, -w + arm + s * k + 0.8, -d + back, -w + arm + s * (k + 1) - 0.8, d - 1, '#9BA79F');
        }
      }
      if (it.type === 'fridge') { part(it, -w, -d, w, d, '#B9BBBB'); part(it, -w, d - 6, w, d, '#8E9192'); }
      if (it.type === 'bed') {
        part(it, -w, -d, w, d, '#CDA476');
        part(it, -w + 3, -d + 5, w - 3, d - 3, '#FAF8F4');
        part(it, -w + 2, -d + it.d * 0.33, w - 2, d - 2, '#9EADBE');
        part(it, -32, -d + 10, 32, -d + 48, '#E9E6DF');
      }
    });
  };

  global.RoomView = { View, FlatView, basis, multiply };
})(window);
