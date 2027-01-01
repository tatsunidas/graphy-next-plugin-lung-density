/**
 * 再構成関数の違いの正規化（周波数の帯ごとに強さをそろえる）。
 * 方法の出典: Gallardo-Estrella L, et al. Eur Radiol 2016;26:478-486 (doi:10.1007/s00330-015-3824-y) の Appendix A1。
 * - 帯: L_σ を「σ のガウシアンでぼかした像」（L_0 = 原画像）として、F_i = L_σ(i-1) − L_σ(i)（i = 1..5）、F_6 = L_σ(5)。
 * - 帯の強さ e_i: 肺の中のボクセルでの F_i の標準偏差 [HU]。
 * - 正規化: I_N = F_6 + Σ λ_i F_i、λ_i = r_i / e_i。全部の λ_i が 1 ± 0.05 に入るまで繰り返す。
 *
 * 出典に書かれていない点は、同じ撮影を 2 つの再構成関数で再構成した公開データ（スライス厚 1.25 mm）で決めた:
 * - ガウシアンは 3 方向（σ はボクセル単位）。各 σ は原画像に掛ける。
 * - ぼかしは肺の中のボクセルだけで行う（L = G*(I·M) / G*M）。像の全体でぼかすと、肺の縁の段差が粗い帯に入り、
 *   その帯を縮めたときに肺の平均 CT 値が数十 HU 以上動く。
 * - 基準値 r_i は出典の値を使わない（スライス厚などの条件が違うと合わない）。同じ装置・同じスライス厚の
 *   軟らかい再構成関数の系列で測った帯の強さを、利用者が基準値として選ぶ。
 * - 反復の上限は MAX_ITERATIONS。超えたら値を返さない。
 * ガウシアンは 3σ で打ち切った畳み込み。十分ぼけた段は、断面内を間引いた格子で計算して補間で戻す（計算を軽くするため）。
 * 原画像は書き換えない。肺の外のボクセルは変えない。
 */
import { isLung } from "./labels";

/** 帯に分ける方法と反復の出典（基準値は使っていない）。 */
export const NORM_CITATION = "Gallardo-Estrella L, et al. Eur Radiol 2016;26:478-486, doi:10.1007/s00330-015-3824-y";
/** 方法の名前（記録に残す。計算の中身を変えたら名前を変える）。 */
export const NORM_METHOD = "band-energy-lung3d-v1";
/** ガウシアンの σ [ボクセル]。 */
export const SIGMAS: readonly number[] = [0, 1, 2, 4, 8, 16];
export const BAND_COUNT = SIGMAS.length - 1;
export const LAMBDA_TOLERANCE = 0.05;
/** 反復の上限（出典に記載なし。公開データでは 1〜6 回で収束した）。 */
export const MAX_ITERATIONS = 20;
/** 帯の強さがこれ未満なら「模様が無い」とみなす [HU]。CT 値の刻み（1 HU）よりずっと小さく、計算の丸めの誤差よりは大きい値。 */
export const MIN_ENERGY = 0.01;

export interface NormOptions {
  maxIterations?: number;
  onProgress?: (fraction: number) => void;
}

export type NormFailure = "no-lung" | "flat-band" | "not-converged" | "bad-reference";

export type NormResult =
  | {
      ok: true;
      /** 正規化後の像（入力と同じ大きさ。肺の外は入力のまま）。 */
      data: Float32Array;
      iterations: number;
      /** 入力の像の帯の強さ。 */
      energiesBefore: number[];
      /** 最後に測った帯の強さ（基準値の ±5% 以内）。 */
      energiesAfter: number[];
    }
  | { ok: false; reason: NormFailure; iterations: number; energies: number[] };

type Dims = [number, number, number];

function kernel(sigma: number): Float64Array {
  const r = Math.ceil(3 * sigma);
  const k = new Float64Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] = k[i]! / s;
  return k;
}

/** 1 方向の畳み込み（端は端の値を延ばす）。src と dst は同じ配列でもよい。 */
function blurAxis(src: Float32Array, dst: Float32Array, dims: Dims, axis: 0 | 1 | 2, sigma: number): void {
  const [nx, ny] = dims;
  const n = dims[axis];
  const stride = axis === 0 ? 1 : axis === 1 ? nx : nx * ny;
  const k = kernel(sigma);
  const r = (k.length - 1) / 2;
  const line = new Float64Array(n + 2 * r);
  const na = axis === 0 ? ny : nx;
  const nb = axis === 2 ? ny : dims[2];
  const sa = axis === 0 ? nx : 1;
  const sb = axis === 2 ? nx : nx * ny;
  for (let b = 0; b < nb; b++) {
    for (let a = 0; a < na; a++) {
      const base = a * sa + b * sb;
      const first = src[base]!;
      const last = src[base + (n - 1) * stride]!;
      for (let i = 0; i < r; i++) {
        line[i] = first;
        line[n + r + i] = last;
      }
      for (let i = 0; i < n; i++) line[r + i] = src[base + i * stride]!;
      for (let i = 0; i < n; i++) {
        // 核は左右対称: 中心と、両側の和
        let s = k[r]! * line[i + r]!;
        for (let t = 0; t < r; t++) s += k[t]! * (line[i + t]! + line[i + 2 * r - t]!);
        dst[base + i * stride] = s;
      }
    }
  }
}

/** 断面内を 1/2 に間引く（偶数番目を残す）。 */
function decimate(src: Float32Array, dims: Dims): { data: Float32Array; dims: Dims } {
  const [nx, ny, nz] = dims;
  const cx = (nx + 1) >> 1;
  const cy = (ny + 1) >> 1;
  const out = new Float32Array(cx * cy * nz);
  for (let k = 0, q = 0; k < nz; k++)
    for (let j = 0; j < cy; j++) {
      const base = (k * ny + 2 * j) * nx;
      for (let i = 0; i < cx; i++, q++) out[q] = src[base + 2 * i]!;
    }
  return { data: out, dims: [cx, cy, nz] };
}

/** 断面内を 2 倍に戻す（間の点は 4 点の 3 次補間: −1/16, 9/16, 9/16, −1/16。端は端の値を延ばす）。 */
function upsample(src: Float32Array, dims: Dims, full: Dims): Float32Array {
  const [cx, cy, nz] = dims;
  const [nx, ny] = full;
  const out = new Float32Array(nx * ny * nz);
  const row = new Float64Array(nx);
  const mid = (a: number, b: number, c: number, d: number) => (9 * (b + c) - a - d) / 16;
  for (let k = 0; k < nz; k++) {
    // x 方向に広げた行を、偶数の行に置く
    for (let j = 0; j < cy; j++) {
      const sb = (k * cy + j) * cx;
      const ob = (k * ny + 2 * j) * nx;
      for (let i = 0; i < nx; i++) {
        const m = i >> 1;
        if (!(i & 1)) out[ob + i] = src[sb + m]!;
        else {
          const at = (t: number) => src[sb + Math.min(cx - 1, Math.max(0, t))]!;
          out[ob + i] = mid(at(m - 1), at(m), at(m + 1), at(m + 2));
        }
      }
    }
    // 奇数の行を、上下の偶数の行から補間する
    for (let j = 1; j < ny; j += 2) {
      const m = j >> 1;
      const rowAt = (t: number) => (k * ny + 2 * Math.min(cy - 1, Math.max(0, t))) * nx;
      const [a, b, c, d] = [rowAt(m - 1), rowAt(m), rowAt(m + 1), rowAt(m + 2)];
      for (let i = 0; i < nx; i++) row[i] = mid(out[a + i]!, out[b + i]!, out[c + i]!, out[d + i]!);
      out.set(row, (k * ny + j) * nx);
    }
  }
  return out;
}

/** ここまでぼけた像（σ がこの値以上）は、断面内を 1/2 に間引いても細かい成分を失わない。 */
const DECIMATE_FROM_SIGMA = 4;

/** ぼかした像を 1 段ずつ作る。ガウシアンは重ねると σ の 2 乗が足されるので、前の段の像に「足りない分」だけを掛ける。 */
class LevelChain {
  private cur: { data: Float32Array; dims: Dims };
  private factor = 1;
  private i = 0;
  constructor(data: Float32Array, private readonly dims: Dims) {
    this.cur = { data: new Float32Array(data), dims };
  }
  /** 次の段の像（元の格子の大きさ。次の呼び出しの元になるので書き換えないこと）。 */
  next(): Float32Array {
    const i = ++this.i;
    // 前の段が十分ぼけていれば、もう一段間引く
    if (SIGMAS[i - 1]! / this.factor >= DECIMATE_FROM_SIGMA) {
      this.cur = decimate(this.cur.data, this.cur.dims);
      this.factor *= 2;
    }
    const step = Math.sqrt(SIGMAS[i]! ** 2 - SIGMAS[i - 1]! ** 2);
    const c = this.cur;
    blurAxis(c.data, c.data, c.dims, 0, step / this.factor);
    blurAxis(c.data, c.data, c.dims, 1, step / this.factor);
    blurAxis(c.data, c.data, c.dims, 2, step);
    let full = c.data;
    let d = c.dims;
    for (let f = this.factor; f > 1; f /= 2) {
      const target: Dims = f === 2 ? this.dims : [(this.dims[0] + 1) >> 1, (this.dims[1] + 1) >> 1, this.dims[2]];
      full = upsample(full, d, target);
      d = target;
    }
    return full;
  }
}

/**
 * ぼかした像 L_1..L_5 を順に作って fn に渡す（fn(i, L_i)。L_i は次の呼び出しまで有効）。
 * mask が 0 でないボクセルだけを使ってぼかす（L = G*(I·M) / G*M）。mask が 0 の所は入力の値のまま。
 */
export function forEachLevel(data: Float32Array, mask: Uint8Array, dims: Dims, fn: (i: number, level: Float32Array) => void): void {
  const n = data.length;
  const masked = new Float32Array(n);
  const weight = new Float32Array(n);
  for (let p = 0; p < n; p++)
    if (mask[p]) {
      masked[p] = data[p]!;
      weight[p] = 1;
    }
  const num = new LevelChain(masked, dims);
  const den = new LevelChain(weight, dims);
  const level = new Float32Array(n);
  for (let i = 1; i <= BAND_COUNT; i++) {
    const a = num.next();
    const b = den.next();
    for (let p = 0; p < n; p++) level[p] = mask[p] && b[p]! > 1e-6 ? a[p]! / b[p]! : data[p]!;
    fn(i, level);
  }
}

function bandStd(prev: Float32Array, cur: Float32Array, mask: Uint8Array): number {
  let s = 0;
  let s2 = 0;
  let c = 0;
  for (let p = 0; p < prev.length; p++) {
    if (!mask[p]) continue;
    const v = prev[p]! - cur[p]!;
    s += v;
    s2 += v * v;
    c++;
  }
  return c ? Math.sqrt(Math.max(0, s2 / c - (s / c) ** 2)) : 0;
}

/** 1 回分: 帯に分けて強さを測り、λ = r_i / e_i を掛けて足し直す。out に結果、戻り値は帯の強さ（どれかが 0 なら null）。 */
function pass(input: Float32Array, out: Float32Array, mask: Uint8Array, dims: Dims, reference: readonly number[], prev: Float32Array, tick: () => void): number[] | null {
  const n = input.length;
  prev.set(input);
  out.fill(0);
  const energies: number[] = [];
  let flat = false;
  forEachLevel(input, mask, dims, (i, cur) => {
    if (flat) return;
    const e = bandStd(prev, cur, mask);
    energies.push(e);
    if (!(e >= MIN_ENERGY)) {
      flat = true;
      return;
    }
    const lambda = reference[i - 1]! / e;
    for (let p = 0; p < n; p++) out[p] = out[p]! + lambda * (prev[p]! - cur[p]!);
    prev.set(cur);
    tick();
  });
  if (flat) return null;
  for (let p = 0; p < n; p++) out[p] = mask[p] ? out[p]! + prev[p]! : input[p]!;
  return energies;
}

/** 帯の強さ e_1..e_5 を測る（mask が 0 でないボクセルの標準偏差）。像は書き換えない。 */
export function measureBands(data: Float32Array, mask: Uint8Array, dims: Dims, onProgress?: (fraction: number) => void): number[] {
  const prev = new Float32Array(data);
  const energies: number[] = [];
  forEachLevel(data, mask, dims, (i, cur) => {
    energies.push(bandStd(prev, cur, mask));
    prev.set(cur);
    onProgress?.(i / BAND_COUNT);
  });
  return energies;
}

/** 肺を囲む箱に余白を付けた範囲（両端を含む）。肺が無ければ null。 */
export function lungBox(labels: Uint8Array, dims: Dims, margin: number, marginZ: number): { lo: Dims; hi: Dims } | null {
  const [nx, ny, nz] = dims;
  const lo: Dims = [nx, ny, nz];
  const hi: Dims = [-1, -1, -1];
  for (let k = 0, p = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, p++) {
        if (!isLung(labels[p]!)) continue;
        if (i < lo[0]) lo[0] = i;
        if (i > hi[0]) hi[0] = i;
        if (j < lo[1]) lo[1] = j;
        if (j > hi[1]) hi[1] = j;
        if (k < lo[2]) lo[2] = k;
        if (k > hi[2]) hi[2] = k;
      }
  if (hi[0] < 0) return null;
  const m = [margin, margin, marginZ];
  for (let a = 0; a < 3; a++) {
    lo[a] = Math.max(0, lo[a]! - m[a]!);
    hi[a] = Math.min(dims[a]! - 1, hi[a]! + m[a]!);
  }
  return { lo, hi };
}

/** 肺を囲む箱の中だけを取り出す（肺の外の値は使わないので余白は要らない）。 */
function crop(data: Float32Array, labels: Uint8Array, dims: Dims): { sub: Dims; input: Float32Array; mask: Uint8Array; at: (i: number, j: number, k: number) => number } | null {
  const [nx, ny] = dims;
  const box = lungBox(labels, dims, 0, 0);
  if (!box) return null;
  const sub: Dims = [box.hi[0] - box.lo[0] + 1, box.hi[1] - box.lo[1] + 1, box.hi[2] - box.lo[2] + 1];
  const m = sub[0] * sub[1] * sub[2];
  const input = new Float32Array(m);
  const mask = new Uint8Array(m);
  const at = (i: number, j: number, k: number) => (k + box.lo[2]) * nx * ny + (j + box.lo[1]) * nx + i + box.lo[0];
  for (let k = 0, q = 0; k < sub[2]; k++)
    for (let j = 0; j < sub[1]; j++)
      for (let i = 0; i < sub[0]; i++, q++) {
        const p = at(i, j, k);
        input[q] = data[p]!;
        mask[q] = isLung(labels[p]!) ? 1 : 0;
      }
  return { sub, input, mask, at };
}

const sizeCheck = (data: Float32Array, labels: Uint8Array, dims: Dims) => {
  if (data.length !== dims[0] * dims[1] * dims[2] || labels.length !== data.length) throw new Error("size-mismatch");
};

/** この系列の帯の強さ（基準値として保存する値）。肺が無い・どれかの帯が 0 なら null。 */
export function bandEnergies(data: Float32Array, labels: Uint8Array, dims: Dims, onProgress?: (fraction: number) => void): number[] | null {
  sizeCheck(data, labels, dims);
  const c = crop(data, labels, dims);
  if (!c) return null;
  const e = measureBands(c.input, c.mask, c.sub, onProgress);
  return e.every((x) => x >= MIN_ENERGY) ? e : null;
}

export const validReference = (r: readonly number[]): boolean => r.length === BAND_COUNT && r.every((x) => Number.isFinite(x) && x > 0);

export function normalizeKernel(data: Float32Array, labels: Uint8Array, dims: Dims, reference: readonly number[], o: NormOptions = {}): NormResult {
  sizeCheck(data, labels, dims);
  if (!validReference(reference)) return { ok: false, reason: "bad-reference", iterations: 0, energies: [] };
  const maxIterations = o.maxIterations ?? MAX_ITERATIONS;
  const c = crop(data, labels, dims);
  if (!c) return { ok: false, reason: "no-lung", iterations: 0, energies: [] };
  const { sub, mask, at } = c;
  let input: Float32Array = c.input;
  const m = input.length;
  let out: Float32Array = new Float32Array(m);
  const prev = new Float32Array(m);
  let done = 0;
  // 進み具合は、収束までの回数が分からないので「上限までの割合」ではなく、回数で頭打ちになる形にする
  const tick = () => o.onProgress?.(1 - Math.exp(-++done / (4 * BAND_COUNT)));
  let before: number[] = [];
  let energies: number[] = [];
  for (let it = 1; it <= maxIterations + 1; it++) {
    const e = pass(input, out, mask, sub, reference, prev, tick);
    if (!e) return { ok: false, reason: "flat-band", iterations: it - 1, energies };
    energies = e;
    if (it === 1) before = e;
    if (e.every((x, i) => Math.abs(reference[i]! / x - 1) <= LAMBDA_TOLERANCE)) {
      // この回の λ は全部 1 ± 0.05。入力（前の回の出力）を結果にする
      const result = new Float32Array(data);
      for (let k = 0, q = 0; k < sub[2]; k++)
        for (let j = 0; j < sub[1]; j++) for (let i = 0; i < sub[0]; i++, q++) if (mask[q]) result[at(i, j, k)] = input[q]!;
      o.onProgress?.(1);
      return { ok: true, data: result, iterations: it - 1, energiesBefore: before, energiesAfter: e };
    }
    [input, out] = [out, input];
  }
  return { ok: false, reason: "not-converged", iterations: maxIterations, energies };
}
