import { describe, expect, it } from "vitest";
import { computeDensity } from "../src/core/indices";
import { LAMBDA_TOLERANCE, REFERENCE_ENERGIES, SIGMAS, effectiveSigmas, forEachLevel, measureBands, normalizeKernel } from "../src/core/kernelNorm";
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

/** 端から margin 以上離れたボクセルだけ 1 のマスク（端の扱いの影響を除く）。 */
function interior(dims: Dims, margin: number, marginZ: number): Uint8Array {
  const [nx, ny, nz] = dims;
  const m = new Uint8Array(nx * ny * nz);
  for (let k = marginZ; k < nz - marginZ; k++)
    for (let j = margin; j < ny - margin; j++) for (let i = margin; i < nx - margin; i++) m[(k * ny + j) * nx + i] = 1;
  return m;
}

/**
 * 白色雑音（標準偏差 s）をガウシアンでぼかした像どうしの差の標準偏差。連続のガウシアンの式から出す（コードの核は使わない）。
 * d 次元で、Σg_a² = (4πa²)^(-d/2)、Σg_a·g_b = (2π(a²+b²))^(-d/2)。σ = 0 は恒等。
 */
function theory(s: number, a: number, b: number, d: number): number {
  const self = (x: number) => (x === 0 ? 1 : (4 * Math.PI * x * x) ** (-d / 2));
  const cross = (2 * Math.PI * (a * a + b * b)) ** (-d / 2);
  return s * Math.sqrt(self(a) + self(b) - 2 * cross);
}

/** 素朴な畳み込み（検算用の別実装。断面内だけ、端は端の値を延ばす、打ち切りは 4σ）。 */
function naiveBlur2d(src: Float32Array, nx: number, ny: number, sigma: number): Float32Array {
  const r = Math.ceil(4 * sigma);
  const w = Array.from({ length: 2 * r + 1 }, (_, t) => Math.exp(-((t - r) ** 2) / (2 * sigma * sigma)));
  const sum = w.reduce((x, y) => x + y, 0);
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const clamp = (v: number, n: number) => Math.min(n - 1, Math.max(0, v));
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      let s = 0;
      for (let t = -r; t <= r; t++) s += w[t + r]! * src[j * nx + clamp(i + t, nx)]!;
      tmp[j * nx + i] = s / sum;
    }
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      let s = 0;
      for (let t = -r; t <= r; t++) s += w[t + r]! * tmp[clamp(j + t, ny) * nx + i]!;
      out[j * nx + i] = s / sum;
    }
  return out;
}

describe("forEachLevel（ぼかした像）", () => {
  for (const chain of ["direct", "cascade"] as const) {
    it(`素朴な畳み込みと一致する（${chain}。間引きと補間を使う段を含む）`, () => {
      const nx = 230;
      const ny = 190;
      const g = gaussian(21);
      // 雑音＋段差（肺の縁に相当）
      const data = Float32Array.from({ length: nx * ny }, (_, p) => (p % nx > 120 ? 40 : -860) + 100 * g());
      const sig = effectiveSigmas(chain);
      let seen = 0;
      forEachLevel(data, [nx, ny, 1], { dim: "2d", chain }, (i, level) => {
        const ref = naiveBlur2d(data, nx, ny, sig[i]!);
        // 比べるのは端から離れた所（打ち切りの長さが違うので、端の近くは見ない）
        let worst = 0;
        let lo = Infinity;
        let hi = -Infinity;
        for (let j = 70; j < ny - 70; j++)
          for (let x = 70; x < nx - 70; x++) {
            const p = j * nx + x;
            worst = Math.max(worst, Math.abs(level[p]! - ref[p]!));
            lo = Math.min(lo, ref[p]!);
            hi = Math.max(hi, ref[p]!);
          }
        // 像の値の幅に対して 0.3% 以内
        expect(worst / (hi - lo)).toBeLessThan(0.003);
        seen++;
      });
      expect(seen).toBe(5);
    });
  }
});

describe("帯の強さ（白色雑音の理論値との一致）", () => {
  const s = 100;
  for (const chain of ["direct", "cascade"] as const) {
    it(`2D・${chain}`, () => {
      const dims: Dims = [512, 512, 2];
      const g = gaussian(7);
      const data = Float32Array.from({ length: 512 * 512 * 2 }, () => s * g());
      const e = measureBands(data, interior(dims, 48, 0), dims, { dim: "2d", chain });
      const sig = effectiveSigmas(chain);
      e.forEach((x, i) => expect(x / theory(s, sig[i]!, sig[i + 1]!, 2)).toBeGreaterThan(0.94));
      e.forEach((x, i) => expect(x / theory(s, sig[i]!, sig[i + 1]!, 2)).toBeLessThan(1.06));
    });
  }
  it("3D・direct（細かい 3 帯。粗い帯は独立な標本が少ないので見ない）", () => {
    const dims: Dims = [120, 120, 120];
    const g = gaussian(11);
    const data = Float32Array.from({ length: 120 ** 3 }, () => s * g());
    const e = measureBands(data, interior(dims, 48, 48), dims, { dim: "3d", chain: "direct" });
    for (let i = 0; i < 3; i++) {
      const r = e[i]! / theory(s, SIGMAS[i]!, SIGMAS[i + 1]!, 3);
      expect(r).toBeGreaterThan(0.94);
      expect(r).toBeLessThan(1.06);
    }
  }, 60000);
  it("2D と 3D、direct と cascade は別の値になる（取り違えを見つけられる）", () => {
    expect(theory(s, 1, 2, 2) / theory(s, 1, 2, 3)).toBeGreaterThan(1.5);
    expect(theory(s, 1, Math.sqrt(5), 2) / theory(s, 1, 2, 2)).toBeGreaterThan(1.03);
  });
});

/** 小さな胸部の模型（断面内 128×128、6 枚）。肺は楕円 2 つ、値は base。 */
function chest(base: number): { data: Float32Array; labels: Uint8Array; dims: Dims; grid: Grid } {
  const dims: Dims = [128, 128, 6];
  const data = new Float32Array(128 * 128 * 6);
  const labels = new Uint8Array(data.length);
  for (let k = 0, p = 0; k < 6; k++)
    for (let j = 0; j < 128; j++)
      for (let i = 0; i < 128; i++, p++) {
        const body = ((i - 64) / 60) ** 2 + ((j - 64) / 50) ** 2 <= 1;
        const right = ((i - 38) / 20) ** 2 + ((j - 64) / 34) ** 2 <= 1;
        const left = ((i - 90) / 20) ** 2 + ((j - 64) / 34) ** 2 <= 1;
        data[p] = right || left ? base : body ? 40 : -1000;
        labels[p] = right ? L.RIGHT : left ? L.LEFT : 0;
      }
  return { data, labels, dims, grid: { dims, indexToWorld: [0.7, 0, 0, 0, 0, 0.7, 0, 0, 0, 0, 0.75, 0, 0, 0, 0, 1] } };
}

function addNoise(data: Float32Array, labels: Uint8Array, sd: number, seed: number): Float32Array {
  const g = gaussian(seed);
  return data.map((v, p) => (labels[p] ? v + sd * g() : v));
}

const mask = (labels: Uint8Array) => labels.map((v) => (v ? 1 : 0));
const OPT = { dim: "2d", chain: "direct" } as const;

describe("normalizeKernel", () => {
  it("正規化後の帯の強さが基準値の ±5% に入る。原画像は書き換えない", () => {
    const c = chest(-860);
    const noisy = addNoise(c.data, c.labels, 150, 3);
    const copy = new Float32Array(noisy);
    const r = normalizeKernel(noisy, c.labels, c.dims, OPT);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(noisy).toEqual(copy);
    expect(r.iterations).toBeGreaterThan(0);
    const e = measureBands(r.data, mask(c.labels), c.dims, OPT);
    e.forEach((x, i) => expect(Math.abs(REFERENCE_ENERGIES[i]! / x - 1)).toBeLessThanOrEqual(LAMBDA_TOLERANCE + 1e-6));
    // 入力の帯の強さは基準値から外れていた（検査が空振りでない）
    expect(Math.abs(REFERENCE_ENERGIES[0]! / r.energiesBefore[0]! - 1)).toBeGreaterThan(0.3);
  });

  it("鋭い関数に相当する雑音を足すと %LAA が増え、正規化で 2 つの像の差が縮む", () => {
    const c = chest(-900);
    const soft = addNoise(c.data, c.labels, 25, 5);
    const sharp = addNoise(soft, c.labels, 70, 6);
    const laa = (d: Float32Array) => computeDensity(d, c.labels, c.grid).regions[0]!.laaPercent;
    const before = laa(sharp) - laa(soft);
    expect(before).toBeGreaterThan(5);
    const a = normalizeKernel(soft, c.labels, c.dims, OPT);
    const b = normalizeKernel(sharp, c.labels, c.dims, OPT);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    const after = Math.abs(laa(b.data) - laa(a.data));
    expect(after).toBeLessThan(before / 4);
  });

  it("肺の周りが一様なら平均 CT 値の動きは小さい。縁に大きな段差があると、粗い帯を通じて平均も動く（方法の性質）", () => {
    const mean = (d: Float32Array, c: ReturnType<typeof chest>) => computeDensity(d, c.labels, c.grid).regions[0]!.meanHu;
    // 周りも肺と同じ値: 粗い帯に縁の段差が無い
    const u = chest(-860);
    u.data.fill(-860);
    const uniform = addNoise(u.data, u.labels, 150, 9);
    const a = normalizeKernel(uniform, u.labels, u.dims, OPT);
    if (!a.ok) throw new Error(a.reason);
    const shiftUniform = Math.abs(mean(a.data, u) - mean(uniform, u));
    // 胸壁（40 HU）に囲まれた小さな肺: 粗い帯の強さは縁の段差が大半で、基準値へ縮めると肺の中の値が引っ張られる
    const c = chest(-860);
    const walled = addNoise(c.data, c.labels, 150, 9);
    const b = normalizeKernel(walled, c.labels, c.dims, OPT);
    if (!b.ok) throw new Error(b.reason);
    expect(b.energiesBefore[4]! / REFERENCE_ENERGIES[4]!).toBeGreaterThan(2);
    const shiftWalled = Math.abs(mean(b.data, c) - mean(walled, c));
    expect(shiftWalled).toBeGreaterThan(50);
    expect(shiftUniform).toBeLessThan(shiftWalled / 5);
  });

  it("肺の中だけでぼかす方式（support: lung）は、肺の外の値に左右されず、胸壁に囲まれていても平均 CT 値の動きが小さい", () => {
    const LUNG_ONLY = { ...OPT, support: "lung" } as const;
    const mean = (d: Float32Array, c: ReturnType<typeof chest>) => computeDensity(d, c.labels, c.grid).regions[0]!.meanHu;
    const c = chest(-860);
    const walled = addNoise(c.data, c.labels, 150, 9);
    const image = normalizeKernel(walled, c.labels, c.dims, OPT);
    const lung = normalizeKernel(walled, c.labels, c.dims, LUNG_ONLY);
    if (!image.ok || !lung.ok) throw new Error("not ok");
    const shiftImage = Math.abs(mean(image.data, c) - mean(walled, c));
    const shiftLung = Math.abs(mean(lung.data, c) - mean(walled, c));
    expect(shiftLung).toBeLessThan(shiftImage / 5);
    // 帯の強さは基準値の ±5% に入る
    const e = measureBands(lung.data, mask(c.labels), c.dims, LUNG_ONLY);
    e.forEach((x, i) => expect(Math.abs(REFERENCE_ENERGIES[i]! / x - 1)).toBeLessThanOrEqual(LAMBDA_TOLERANCE + 1e-6));
    // 肺の外の値を変えても、肺の中の結果は同じ。肺の外は書き換えない
    const other = walled.map((v, p) => (c.labels[p] ? v : 500));
    const again = normalizeKernel(other, c.labels, c.dims, LUNG_ONLY);
    if (!again.ok) throw new Error(again.reason);
    for (let p = 0; p < walled.length; p++) {
      if (c.labels[p]) expect(again.data[p]).toBe(lung.data[p]);
      else expect(again.data[p]).toBe(500);
    }
    // 対照: 像の全体でぼかす方式は、肺の外の値で結果が変わる
    const imageOther = normalizeKernel(other, c.labels, c.dims, OPT);
    if (!imageOther.ok) throw new Error(imageOther.reason);
    expect(Math.abs(mean(imageOther.data, c) - mean(image.data, c))).toBeGreaterThan(5);
  });

  it("処理範囲（肺を囲む箱＋余白）の外は入力のまま", () => {
    const dims: Dims = [260, 40, 3];
    const data = new Float32Array(260 * 40 * 3);
    const labels = new Uint8Array(data.length);
    const g = gaussian(2);
    for (let p = 0; p < data.length; p++) {
      const i = p % 260;
      data[p] = -850 + 80 * g();
      if (i < 40) labels[p] = L.RIGHT;
    }
    const r = normalizeKernel(data, labels, dims, OPT);
    if (!r.ok) throw new Error(r.reason);
    let changedInside = 0;
    for (let p = 0; p < data.length; p++) {
      const i = p % 260;
      if (i > 39 + 48) expect(r.data[p]).toBe(data[p]);
      else if (r.data[p] !== data[p]) changedInside++;
    }
    expect(changedInside).toBeGreaterThan(1000);
  });

  it("肺が無い・肺の中が一定・上限で収束しない、のときは値を返さない", () => {
    const c = chest(-860);
    expect(normalizeKernel(c.data, new Uint8Array(c.data.length), c.dims, OPT)).toMatchObject({ ok: false, reason: "no-lung" });
    // 肺の中も周りも一定: 帯の強さが 0
    const flat = new Float32Array(c.data.length).fill(-860);
    expect(normalizeKernel(flat, c.labels, c.dims, OPT)).toMatchObject({ ok: false, reason: "flat-band" });
    const noisy = addNoise(c.data, c.labels, 150, 3);
    expect(normalizeKernel(noisy, c.labels, c.dims, { ...OPT, maxIterations: 1 })).toMatchObject({ ok: false, reason: "not-converged" });
  });

  it("すでに基準値どおりの像は変えない（反復 0 回）", () => {
    const c = chest(-860);
    const first = normalizeKernel(addNoise(c.data, c.labels, 150, 3), c.labels, c.dims, OPT);
    if (!first.ok) throw new Error(first.reason);
    const again = normalizeKernel(first.data, c.labels, c.dims, OPT);
    expect(again).toMatchObject({ ok: true, iterations: 0 });
    if (again.ok) expect(again.data).toEqual(first.data);
  });
});
