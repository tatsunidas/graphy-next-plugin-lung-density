import { describe, expect, it } from "vitest";
import { computeDensity } from "../src/core/indices";
import { BAND_COUNT, LAMBDA_TOLERANCE, SIGMAS, bandEnergies, forEachLevel, measureBands, normalizeKernel, validReference } from "../src/core/kernelNorm";
import { L } from "../src/core/labels";
import type { Grid } from "../src/core/grid";

type Dims = [number, number, number];

/** 再現できる正規乱数。 */
function gaussian(seed: number): () => number {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/** 端から margin 以上離れたボクセルだけ 1 のマスク。 */
function interior(dims: Dims, margin: number): Uint8Array {
  const [nx, ny, nz] = dims;
  const m = new Uint8Array(nx * ny * nz);
  for (let k = margin; k < nz - margin; k++)
    for (let j = margin; j < ny - margin; j++) for (let i = margin; i < nx - margin; i++) m[(k * ny + j) * nx + i] = 1;
  return m;
}

/**
 * 白色雑音（標準偏差 s）を 3 方向のガウシアンでぼかした像どうしの差の標準偏差。連続のガウシアンの式から出す（コードの核は使わない）。
 * Σg_a² = (4πa²)^(-3/2)、Σg_a·g_b = (2π(a²+b²))^(-3/2)。σ = 0 は恒等。
 */
function theory(s: number, a: number, b: number): number {
  const self = (x: number) => (x === 0 ? 1 : (4 * Math.PI * x * x) ** -1.5);
  return s * Math.sqrt(self(a) + self(b) - 2 * (2 * Math.PI * (a * a + b * b)) ** -1.5);
}

/** 素朴な畳み込み（検算用の別実装。3 方向、端は端の値を延ばす、打ち切りは 4σ）。 */
function naiveBlur(src: Float32Array, dims: Dims, sigma: number): Float32Array {
  const r = Math.ceil(4 * sigma);
  const w = Array.from({ length: 2 * r + 1 }, (_, t) => Math.exp(-((t - r) ** 2) / (2 * sigma * sigma)));
  const sum = w.reduce((x, y) => x + y, 0);
  const clamp = (v: number, n: number) => Math.min(n - 1, Math.max(0, v));
  let cur = src;
  for (let axis = 0; axis < 3; axis++) {
    const out = new Float32Array(src.length);
    const stride = [1, dims[0], dims[0] * dims[1]][axis]!;
    const n = dims[axis]!;
    for (let p = 0; p < src.length; p++) {
      const c = Math.floor(p / stride) % n;
      let s = 0;
      for (let t = -r; t <= r; t++) s += w[t + r]! * cur[p + (clamp(c + t, n) - c) * stride]!;
      out[p] = s / sum;
    }
    cur = out;
  }
  return cur;
}

describe("forEachLevel（ぼかした像）", () => {
  it("全部が肺のとき、素朴な畳み込みと一致する（間引きと補間を使う段を含む）", () => {
    const dims: Dims = [150, 140, 130];
    const n = 150 * 140 * 130;
    const g = gaussian(21);
    const data = Float32Array.from({ length: n }, (_, p) => (p % 150 > 80 ? -700 : -900) + 100 * g());
    const all = new Uint8Array(n).fill(1);
    let seen = 0;
    forEachLevel(data, all, dims, (i, level) => {
      const ref = naiveBlur(data, dims, SIGMAS[i]!);
      // 端から離れた所で比べる（打ち切りの長さが違うので、端の近くは見ない）
      let worst = 0;
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = 62; k < 68; k++)
        for (let j = 66; j < 74; j++)
          for (let x = 66; x < 84; x++) {
            const p = (k * 140 + j) * 150 + x;
            worst = Math.max(worst, Math.abs(level[p]! - ref[p]!));
            lo = Math.min(lo, ref[p]!);
            hi = Math.max(hi, ref[p]!);
          }
      // 原画像の段差（200 HU）に対して 0.5% 以内
      expect(worst / 200).toBeLessThan(0.005);
      expect(hi - lo).toBeGreaterThan(5);
      seen++;
    });
    expect(seen).toBe(BAND_COUNT);
  }, 120000);
});

describe("帯の強さ", () => {
  it("白色雑音では理論値と合う（細かい 3 帯。粗い帯は独立な標本が少ないので見ない）", () => {
    const s = 100;
    const dims: Dims = [120, 120, 120];
    const g = gaussian(11);
    const data = Float32Array.from({ length: 120 ** 3 }, () => s * g());
    // ぼかしは全体で行い、強さは端から離れた所で測る
    const all = new Uint8Array(data.length).fill(1);
    const inner = interior(dims, 48);
    const prev = new Float32Array(data);
    const e: number[] = [];
    forEachLevel(data, all, dims, (_i, cur) => {
      let a = 0;
      let b = 0;
      let c = 0;
      for (let p = 0; p < data.length; p++)
        if (inner[p]) {
          const v = prev[p]! - cur[p]!;
          a += v;
          b += v * v;
          c++;
        }
      e.push(Math.sqrt(b / c - (a / c) ** 2));
      prev.set(cur);
    });
    for (let i = 0; i < 3; i++) {
      const r = e[i]! / theory(s, SIGMAS[i]!, SIGMAS[i + 1]!);
      expect(r).toBeGreaterThan(0.95);
      expect(r).toBeLessThan(1.05);
    }
    // 断面内だけのぼかしなら別の値になる（方向の数の取り違えを見つけられる）
    expect(theory(s, 1, 2) / (s * Math.sqrt(1 / (4 * Math.PI) + 1 / (16 * Math.PI) - 2 / (2 * Math.PI * 5)))).toBeLessThan(0.7);
  }, 60000);
});

/** 小さな胸部の模型（断面内 128×128、24 枚）。肺は楕円 2 つ、値は base。 */
function chest(base: number): { data: Float32Array; labels: Uint8Array; dims: Dims; grid: Grid } {
  const dims: Dims = [128, 128, 24];
  const data = new Float32Array(128 * 128 * 24);
  const labels = new Uint8Array(data.length);
  for (let k = 0, p = 0; k < 24; k++)
    for (let j = 0; j < 128; j++)
      for (let i = 0; i < 128; i++, p++) {
        const body = ((i - 64) / 60) ** 2 + ((j - 64) / 50) ** 2 <= 1;
        const right = ((i - 38) / 20) ** 2 + ((j - 64) / 34) ** 2 <= 1;
        const left = ((i - 90) / 20) ** 2 + ((j - 64) / 34) ** 2 <= 1;
        data[p] = right || left ? base : body ? 40 : -1000;
        labels[p] = right ? L.RIGHT : left ? L.LEFT : 0;
      }
  return { data, labels, dims, grid: { dims, indexToWorld: [0.7, 0, 0, 0, 0, 0.7, 0, 0, 0, 0, 1.25, 0, 0, 0, 0, 1] } };
}

function addNoise(data: Float32Array, labels: Uint8Array, sd: number, seed: number): Float32Array {
  const g = gaussian(seed);
  return data.map((v, p) => (labels[p] ? v + sd * g() : v));
}

const lungMask = (labels: Uint8Array) => labels.map((v) => (v ? 1 : 0));
const stats = (d: Float32Array, c: ReturnType<typeof chest>) => computeDensity(d, c.labels, c.grid).regions[0]!;

describe("normalizeKernel", () => {
  const c = chest(-900);
  // 軟らかい関数に相当: 弱い雑音。鋭い関数に相当: そこへ細かい雑音を足す
  const soft = addNoise(c.data, c.labels, 25, 5);
  const sharp = addNoise(soft, c.labels, 70, 6);
  const reference = bandEnergies(soft, c.labels, c.dims)!;

  it("基準にした系列の帯の強さへ合う。原画像は書き換えない。肺の外は変えない", () => {
    const copy = new Float32Array(sharp);
    const r = normalizeKernel(sharp, c.labels, c.dims, reference);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(sharp).toEqual(copy);
    expect(r.iterations).toBeGreaterThan(0);
    const e = measureBands(r.data, lungMask(c.labels), c.dims);
    e.forEach((x, i) => expect(Math.abs(reference[i]! / x - 1)).toBeLessThanOrEqual(LAMBDA_TOLERANCE + 1e-6));
    // 入力の帯の強さは基準値から外れていた（検査が空振りでない）
    expect(r.energiesBefore[0]! / reference[0]!).toBeGreaterThan(2);
    let changed = 0;
    let outsideChanged = 0;
    for (let p = 0; p < sharp.length; p++) {
      if (r.data[p] === sharp[p]) continue;
      if (c.labels[p]) changed++;
      else outsideChanged++;
    }
    expect(outsideChanged).toBe(0);
    expect(changed).toBeGreaterThan(1000);
  });

  it("鋭い関数に相当する雑音で増えた %LAA が、正規化で基準の系列の値に近づく。平均 CT 値はほぼ動かない", () => {
    const before = stats(sharp, c).laaPercent - stats(soft, c).laaPercent;
    expect(before).toBeGreaterThan(5);
    const r = normalizeKernel(sharp, c.labels, c.dims, reference);
    if (!r.ok) throw new Error(r.reason);
    expect(Math.abs(stats(r.data, c).laaPercent - stats(soft, c).laaPercent)).toBeLessThan(before / 5);
    expect(Math.abs(stats(r.data, c).meanHu - stats(sharp, c).meanHu)).toBeLessThan(2);
  });

  it("基準にした系列そのものは変えない（反復 0 回）", () => {
    const r = normalizeKernel(soft, c.labels, c.dims, reference);
    expect(r).toMatchObject({ ok: true, iterations: 0 });
    if (r.ok) expect(r.data).toEqual(soft);
  });

  it("肺の外の値を変えても、肺の中の結果は同じ（胸壁の段差を帯に入れない）", () => {
    const a = normalizeKernel(sharp, c.labels, c.dims, reference);
    const other = sharp.map((v, p) => (c.labels[p] ? v : 500));
    const b = normalizeKernel(other, c.labels, c.dims, reference);
    if (!a.ok || !b.ok) throw new Error("not ok");
    let different = 0;
    for (let p = 0; p < sharp.length; p++) if (b.data[p] !== (c.labels[p] ? a.data[p] : 500)) different++;
    expect(different).toBe(0);
  });

  it("値を返さない場合: 肺が無い・肺の中が一定・上限で収束しない・基準値が不正", () => {
    expect(normalizeKernel(sharp, new Uint8Array(sharp.length), c.dims, reference)).toMatchObject({ ok: false, reason: "no-lung" });
    expect(normalizeKernel(c.data, c.labels, c.dims, reference)).toMatchObject({ ok: false, reason: "flat-band" });
    // 基準値を大きく外した入力を、反復 1 回までに制限する
    expect(normalizeKernel(sharp, c.labels, c.dims, reference.map((x) => x * 5), { maxIterations: 1 })).toMatchObject({ ok: false, reason: "not-converged" });
    for (const bad of [[], [1, 2, 3, 4], [1, 2, 3, 4, 0], [1, 2, 3, 4, NaN], [1, 2, 3, 4, -5]]) {
      expect(validReference(bad)).toBe(false);
      expect(normalizeKernel(sharp, c.labels, c.dims, bad)).toMatchObject({ ok: false, reason: "bad-reference" });
    }
    expect(bandEnergies(c.data, c.labels, c.dims)).toBeNull();
    expect(bandEnergies(sharp, new Uint8Array(sharp.length), c.dims)).toBeNull();
  });
});
