/* 部屋の明るさ（窓の光・照明・壁や床の照り返し）を前もって計算する。bake.mjs から呼ぶ。
 *
 *   gcc -O3 -march=native -ffast-math -o bake bake.c -lm -lpthread
 *   ./bake scene.bin light.ppm 512
 *
 * scene.bin … 面のならび（bake.mjs が書く）。すべて座標軸に平行な長方形。
 * light.ppm … 面ごとの明るさを並べた画像。値は sqrt(明るさ / RANGE)。
 */
#include <math.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { float x, y, z; } V;
static inline V v3(float x, float y, float z) { V r = {x, y, z}; return r; }
static inline V add(V a, V b) { return v3(a.x + b.x, a.y + b.y, a.z + b.z); }
static inline V mul(V a, float s) { return v3(a.x * s, a.y * s, a.z * s); }
static inline V had(V a, V b) { return v3(a.x * b.x, a.y * b.y, a.z * b.z); }
static inline float dot(V a, V b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
static inline float len(V a) { return sqrtf(dot(a, a)); }

typedef struct {
  V p, u, v, n, alb, emit;
  int lx, ly, lw, lh;
  int axis;                 /* 面の向きの軸 */
  float c, a0, a1, b0, b1;  /* 面の位置と、残り2軸の範囲 */
} Face;

typedef struct { float lo[3], hi[3]; int left, right, start, count; } Node;

static Face *F;
static int NF, W, H, SPP, BOUNCE = 5;
static int *order;
static Node *N;
static int NN;
static float *R;            /* 結果 */
static uint8_t *ok;
static int *lamp;
static int NL;
static float RANGE, EXPOSE, SKY;

#define COMP(v, k) ((k) == 0 ? (v).x : (k) == 1 ? (v).y : (v).z)

static void face_box(const Face *f, float *lo, float *hi) {
  for (int k = 0; k < 3; k++) {
    float a = COMP(f->p, k), b = a + COMP(f->u, k) + COMP(f->v, k);
    lo[k] = fminf(a, b) - 0.001f;
    hi[k] = fmaxf(a, b) + 0.001f;
  }
}

static int sort_axis;
static int by_axis(const void *a, const void *b) {
  float la[3], ha[3], lb[3], hb[3];
  face_box(&F[*(const int *)a], la, ha);
  face_box(&F[*(const int *)b], lb, hb);
  float d = (la[sort_axis] + ha[sort_axis]) - (lb[sort_axis] + hb[sort_axis]);
  return d < 0 ? -1 : d > 0 ? 1 : 0;
}

static float area(const float *lo, const float *hi) {
  float x = hi[0] - lo[0], y = hi[1] - lo[1], z = hi[2] - lo[2];
  return x * y + y * z + z * x;
}

/* 面を木に分けて、光線が当たる面を早く探せるようにする */
static int build(int start, int count) {
  int id = NN++;
  Node *n = &N[id];
  for (int k = 0; k < 3; k++) { n->lo[k] = 1e9f; n->hi[k] = -1e9f; }
  for (int i = start; i < start + count; i++) {
    float lo[3], hi[3];
    face_box(&F[order[i]], lo, hi);
    for (int k = 0; k < 3; k++) { n->lo[k] = fminf(n->lo[k], lo[k]); n->hi[k] = fmaxf(n->hi[k], hi[k]); }
  }
  n->start = start; n->count = count; n->left = n->right = -1;
  if (count <= 3) return id;
  float best = 1e30f; int baxis = -1, bsplit = 0;
  float *acc = malloc(sizeof(float) * count);
  for (int ax = 0; ax < 3; ax++) {
    sort_axis = ax;
    qsort(order + start, count, sizeof(int), by_axis);
    float lo[3] = {1e9f, 1e9f, 1e9f}, hi[3] = {-1e9f, -1e9f, -1e9f};
    for (int i = 0; i < count; i++) {
      float a[3], b[3];
      face_box(&F[order[start + i]], a, b);
      for (int k = 0; k < 3; k++) { lo[k] = fminf(lo[k], a[k]); hi[k] = fmaxf(hi[k], b[k]); }
      acc[i] = area(lo, hi);
    }
    for (int k = 0; k < 3; k++) { lo[k] = 1e9f; hi[k] = -1e9f; }
    for (int i = count - 1; i > 0; i--) {
      float a[3], b[3];
      face_box(&F[order[start + i]], a, b);
      for (int k = 0; k < 3; k++) { lo[k] = fminf(lo[k], a[k]); hi[k] = fmaxf(hi[k], b[k]); }
      float c = acc[i - 1] * i + area(lo, hi) * (count - i);
      if (c < best) { best = c; baxis = ax; bsplit = i; }
    }
  }
  free(acc);
  if (best >= area(n->lo, n->hi) * count) return id;
  sort_axis = baxis;
  qsort(order + start, count, sizeof(int), by_axis);
  int l = build(start, bsplit);
  int r = build(start + bsplit, count - bsplit);
  N[id].left = l; N[id].right = r;
  return id;
}

/* 光線が箱に入る距離（当たらなければ大きな値） */
static inline float enter(const Node *n, const float *o, const float *inv, float t1) {
  float t0 = 1e-3f;
  for (int k = 0; k < 3; k++) {
    float a = (n->lo[k] - o[k]) * inv[k], b = (n->hi[k] - o[k]) * inv[k];
    t0 = fmaxf(t0, fminf(a, b));
    t1 = fminf(t1, fmaxf(a, b));
  }
  return t0 <= t1 ? t0 : 1e30f;
}

/* 光線が最初に当たる面。any のときは tmax までに何かに当たればよい（skip の面は無視） */
static int trace(V o, V d, float tmax, float *thit, int any, int skip) {
  float inv[3] = {1.0f / d.x, 1.0f / d.y, 1.0f / d.z};
  float oo[3] = {o.x, o.y, o.z}, dd[3] = {d.x, d.y, d.z};
  struct { int n; float t; } stack[64];
  int sp = 0, hit = -1, cur = 0;
  float t = tmax;
  if (enter(&N[0], oo, inv, t) > 1e29f) { *thit = t; return -1; }
  for (;;) {
    const Node *n = &N[cur];
    if (n->left < 0) {
      for (int i = n->start; i < n->start + n->count; i++) {
        const Face *f = &F[order[i]];
        int ax = f->axis;
        float s = (f->c - oo[ax]) * inv[ax];
        if (!(s > 0.01f && s < t)) continue;
        int ka = (ax + 1) % 3, kb = (ax + 2) % 3;
        float a = oo[ka] + dd[ka] * s, b = oo[kb] + dd[kb] * s;
        if (a < f->a0 || a > f->a1 || b < f->b0 || b > f->b1) continue;
        if (order[i] == skip) continue;
        t = s; hit = order[i];
        if (any) { *thit = t; return hit; }
      }
    } else {
      float a = enter(&N[n->left], oo, inv, t), b = enter(&N[n->right], oo, inv, t);
      int l = n->left, r = n->right;
      if (b < a) { float q = a; a = b; b = q; l = n->right; r = n->left; }
      if (a < 1e29f) {
        if (b < 1e29f) { stack[sp].n = r; stack[sp++].t = b; }
        cur = l;
        continue;
      }
    }
    do { if (!sp) { *thit = t; return hit; } sp--; } while (stack[sp].t >= t);
    cur = stack[sp].n;
  }
}

typedef struct { uint32_t s; } Rng;
static inline float rnd(Rng *r) {
  r->s ^= r->s << 13; r->s ^= r->s >> 17; r->s ^= r->s << 5;
  return (r->s >> 8) * (1.0f / 16777216.0f);
}

static inline V hemi(V n, float a, float b) {
  float r = sqrtf(a), ph = 6.2831853f * b, z = sqrtf(fmaxf(0.0f, 1.0f - a));
  float x = r * cosf(ph), y = r * sinf(ph);
  V t = fabsf(n.y) > 0.5f ? v3(1, 0, 0) : v3(0, 1, 0);
  V s = v3(n.y * t.z - n.z * t.y, n.z * t.x - n.x * t.z, n.x * t.y - n.y * t.x);
  V q = v3(n.y * s.z - n.z * s.y, n.z * s.x - n.x * s.z, n.x * s.y - n.y * s.x);
  return add(add(mul(s, x), mul(q, y)), mul(n, z));
}

/* 窓の外：くもり空の明るさ。下のほうは向かいの建物と地面 */
static inline V sky(V d) {
  float h = d.y;
  float k = h < -0.02f ? 0.30f : h < 0.22f ? 0.46f + 1.6f * fmaxf(0, h) : 0.82f + 0.34f * h;
  return mul(v3(0.93f, 0.985f, 1.06f), k * SKY);
}

/* 照明からの直接の光 */
static V direct(V p, V n, Rng *r) {
  float w[64], sum = 0;
  for (int i = 0; i < NL; i++) {
    const Face *f = &F[lamp[i]];
    V c = add(f->p, mul(add(f->u, f->v), 0.5f));
    V d = v3(c.x - p.x, c.y - p.y, c.z - p.z);
    float l2 = dot(d, d) + 25.0f, l = sqrtf(l2);
    float cs = dot(d, n) / l + 0.12f, cl = -dot(d, f->n) / l + 0.02f;
    float a = len(f->u) * len(f->v);
    w[i] = (cs > 0 && cl > 0) ? cs * cl * a * f->emit.x / l2 : 0;
    sum += w[i];
  }
  if (sum <= 0) return v3(0, 0, 0);
  float q = rnd(r) * sum; int k = 0;
  while (k < NL - 1 && q >= w[k]) { q -= w[k]; k++; }
  const Face *f = &F[lamp[k]];
  V c = add(f->p, add(mul(f->u, rnd(r)), mul(f->v, rnd(r))));
  V d = v3(c.x - p.x, c.y - p.y, c.z - p.z);
  float l2 = dot(d, d), l = sqrtf(l2);
  d = mul(d, 1.0f / l);
  float cs = dot(d, n), cl = -dot(d, f->n);
  if (cs <= 0 || cl <= 0 || w[k] <= 0) return v3(0, 0, 0);
  float t;
  if (trace(p, d, l - 0.05f, &t, 1, lamp[k]) >= 0) return v3(0, 0, 0);
  float a = len(f->u) * len(f->v);
  float g = cs * cl * a / (3.14159265f * fmaxf(l2, 30.0f)) * (sum / w[k]);
  return mul(f->emit, fminf(g, 4.0f));
}

/* 1点に届く光（白い面ならこの明るさに見える） */
static V gather(V p, V n, float a, float b, Rng *r, int *back) {
  V L = direct(p, n, r), T = v3(1, 1, 1);
  for (int i = 0; i < BOUNCE; i++) {
    V d = i == 0 ? hemi(n, a, b) : hemi(n, rnd(r), rnd(r));
    float t;
    int h = trace(p, d, 1e6f, &t, 0, -1);
    if (h < 0) { L = add(L, had(T, sky(d))); break; }
    const Face *f = &F[h];
    if (dot(d, f->n) > 0) { if (i == 0) (*back)++; break; }
    if (f->emit.x > 0) break;
    T = had(T, f->alb);
    if (i > 1) {
      float q = fmaxf(T.x, fmaxf(T.y, T.z));
      if (rnd(r) > q) break;
      T = mul(T, 1.0f / q);
    }
    p = add(p, mul(d, t));
    n = f->n;
    p = add(p, mul(n, 0.02f));
    L = add(L, had(T, direct(p, n, r)));
  }
  return L;
}

static int next_face;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

static void *worker(void *arg) {
  (void)arg;
  for (;;) {
    pthread_mutex_lock(&lock);
    int k = next_face++;
    pthread_mutex_unlock(&lock);
    if (k >= NF) return NULL;
    const Face *f = &F[k];
    if (f->lw < 1) continue;
    float lu = len(f->u), lv = len(f->v);
    float du = 1.0f / (f->lw - 1), dv = 1.0f / (f->lh - 1);
    float eu = fminf(0.45f, 0.35f / lu), ev = fminf(0.45f, 0.35f / lv);
    for (int j = 0; j < f->lh; j++) for (int i = 0; i < f->lw; i++) {
      Rng r = { (uint32_t)(k * 73856093u ^ (i + 1) * 19349663u ^ (j + 1) * 83492791u) | 1u };
      for (int q = 0; q < 6; q++) rnd(&r);
      float sa = rnd(&r), sb = rnd(&r);
      V s = v3(0, 0, 0);
      int back = 0;
      for (int q = 0; q < SPP; q++) {
        float fu = (i + rnd(&r) - 0.5f) * du, fv = (j + rnd(&r) - 0.5f) * dv;
        fu = fminf(1 - eu, fmaxf(eu, fu));
        fv = fminf(1 - ev, fmaxf(ev, fv));
        V p = add(add(f->p, add(mul(f->u, fu), mul(f->v, fv))), mul(f->n, 0.05f));
        float a = sa + q * 0.7548776662f, b = sb + q * 0.5698402910f;
        s = add(s, gather(p, f->n, a - floorf(a), b - floorf(b), &r, &back));
      }
      int o = ((f->ly + j) * W + f->lx + i);
      R[o * 3] = s.x / SPP; R[o * 3 + 1] = s.y / SPP; R[o * 3 + 2] = s.z / SPP;
      ok[o] = back < SPP * 0.3f ? 1 : 2;
    }
  }
}

/* 物の中に入って測れなかった所を、となりの値で埋める */
static void fill(const Face *f) {
  for (int pass = 0; pass < 64; pass++) {
    int left = 0;
    for (int j = 0; j < f->lh; j++) for (int i = 0; i < f->lw; i++) {
      int o = (f->ly + j) * W + f->lx + i;
      if (ok[o] != 2) continue;
      float s[3] = {0, 0, 0}; int n = 0;
      for (int b = -1; b <= 1; b++) for (int a = -1; a <= 1; a++) {
        int x = i + a, y = j + b;
        if (x < 0 || y < 0 || x >= f->lw || y >= f->lh) continue;
        int q = (f->ly + y) * W + f->lx + x;
        if (ok[q] != 1) continue;
        for (int c = 0; c < 3; c++) s[c] += R[q * 3 + c];
        n++;
      }
      if (n) { for (int c = 0; c < 3; c++) R[o * 3 + c] = s[c] / n; ok[o] = 3; } else left++;
    }
    for (int j = 0; j < f->lh; j++) for (int i = 0; i < f->lw; i++) {
      int o = (f->ly + j) * W + f->lx + i;
      if (ok[o] == 3) ok[o] = 1;
    }
    if (!left) break;
  }
}

/* ざらつきを取る（差の大きい所はぼかさない）。幅を広げながら3回 */
static void smooth(const Face *f, float *tmp) {
  static const float g[3] = {0.375f, 0.25f, 0.0625f};
  for (int pass = 0; pass < 6; pass++) {
    int hor = pass % 2 == 0, step = 1 << (pass / 2);
    float keep = pass < 2 ? 14.0f : pass < 4 ? 60.0f : 240.0f;
    for (int j = 0; j < f->lh; j++) for (int i = 0; i < f->lw; i++) {
      int o = (f->ly + j) * W + f->lx + i;
      float s[3] = {0, 0, 0}, w = 0;
      for (int a = -2; a <= 2; a++) {
        int x = i + (hor ? a * step : 0), y = j + (hor ? 0 : a * step);
        if (x < 0 || y < 0 || x >= f->lw || y >= f->lh) continue;
        int q = (f->ly + y) * W + f->lx + x;
        float d = (R[q * 3 + 1] - R[o * 3 + 1]) / (R[o * 3 + 1] + 0.03f);
        float k = g[abs(a)] * expf(-d * d * keep);
        for (int c = 0; c < 3; c++) s[c] += R[q * 3 + c] * k;
        w += k;
      }
      for (int c = 0; c < 3; c++) tmp[o * 3 + c] = s[c] / w;
    }
    for (int j = 0; j < f->lh; j++) for (int i = 0; i < f->lw; i++) {
      int o = (f->ly + j) * W + f->lx + i;
      for (int c = 0; c < 3; c++) R[o * 3 + c] = tmp[o * 3 + c];
    }
  }
}

int main(int argc, char **argv) {
  if (argc < 4) { fprintf(stderr, "使い方: bake scene.bin light.ppm サンプル数\n"); return 1; }
  FILE *fp = fopen(argv[1], "rb");
  if (!fp) { perror(argv[1]); return 1; }
  int head[4]; float opt[4];
  if (fread(head, 4, 4, fp) != 4 || fread(opt, 4, 4, fp) != 4) return 1;
  NF = head[0]; W = head[1]; H = head[2];
  RANGE = opt[0]; EXPOSE = opt[1]; SKY = opt[2];
  SPP = atoi(argv[3]);
  F = calloc(NF, sizeof(Face));
  lamp = malloc(sizeof(int) * NF);
  for (int i = 0; i < NF; i++) {
    float b[18]; int l[4];
    if (fread(b, 4, 18, fp) != 18 || fread(l, 4, 4, fp) != 4) return 1;
    Face *f = &F[i];
    f->p = v3(b[0], b[1], b[2]); f->u = v3(b[3], b[4], b[5]); f->v = v3(b[6], b[7], b[8]);
    f->n = v3(b[9], b[10], b[11]); f->alb = v3(b[12], b[13], b[14]); f->emit = v3(b[15], b[16], b[17]);
    f->lx = l[0]; f->ly = l[1]; f->lw = l[2]; f->lh = l[3];
    f->axis = fabsf(f->n.x) > 0.5f ? 0 : fabsf(f->n.y) > 0.5f ? 1 : 2;
    int ka = (f->axis + 1) % 3, kb = (f->axis + 2) % 3;
    float lo[3], hi[3];
    face_box(f, lo, hi);
    f->c = COMP(f->p, f->axis);
    f->a0 = lo[ka]; f->a1 = hi[ka]; f->b0 = lo[kb]; f->b1 = hi[kb];
    if (f->emit.x > 0 && f->n.y < -0.5f && NL < 64) lamp[NL++] = i;
  }
  fclose(fp);
  order = malloc(sizeof(int) * NF);
  for (int i = 0; i < NF; i++) order[i] = i;
  N = calloc(NF * 2 + 2, sizeof(Node));
  build(0, NF);
  R = calloc((size_t)W * H * 3, sizeof(float));
  ok = calloc((size_t)W * H, 1);
  pthread_t th[16];
  int nt = getenv("THREADS") ? atoi(getenv("THREADS")) : 2;
  if (nt > 16) nt = 16;
  for (int i = 0; i < nt; i++) pthread_create(&th[i], NULL, worker, NULL);
  for (int i = 0; i < nt; i++) pthread_join(th[i], NULL);
  float *tmp = calloc((size_t)W * H * 3, sizeof(float));
  for (int i = 0; i < NF; i++) if (F[i].lw > 0) { fill(&F[i]); smooth(&F[i], tmp); }

  uint8_t *img = calloc((size_t)W * H * 3, 1);
  for (int k = 0; k < NF; k++) {
    const Face *f = &F[k];
    if (f->lw < 1) continue;
    /* まわりに1画素ぶん広げておく（となりの面の色がにじまないように） */
    for (int j = -1; j <= f->lh; j++) for (int i = -1; i <= f->lw; i++) {
      int x = f->lx + i, y = f->ly + j;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      int cx = i < 0 ? 0 : i >= f->lw ? f->lw - 1 : i, cy = j < 0 ? 0 : j >= f->lh ? f->lh - 1 : j;
      int o = (f->ly + cy) * W + f->lx + cx;
      for (int c = 0; c < 3; c++) {
        float v = sqrtf(fminf(1.0f, R[o * 3 + c] * EXPOSE / RANGE));
        img[(y * W + x) * 3 + c] = (uint8_t)(v * 255.0f + 0.5f);
      }
    }
  }
  FILE *out = fopen(argv[2], "wb");
  if (!out) { perror(argv[2]); return 1; }
  fprintf(out, "P6\n%d %d\n255\n", W, H);
  fwrite(img, 3, (size_t)W * H, out);
  fclose(out);
  /* 部屋ごとの明るさの確かめ用 */
  for (int k = 0; k < NF; k++) {
    const Face *f = &F[k];
    if (f->lw < 8 || f->lh < 8 || f->n.y < 0.5f || f->p.y != 0) continue;
    double s = 0; int n = 0;
    for (int j = 0; j < f->lh; j++) for (int i = 0; i < f->lw; i++) { s += R[((f->ly + j) * W + f->lx + i) * 3 + 1]; n++; }
    printf("floor x%.0f z%.0f  %.3f\n", f->p.x, f->p.z, s / n * EXPOSE);
  }
  return 0;
}
