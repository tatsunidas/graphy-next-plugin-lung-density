/**
 * しきい値と連結成分による肺野の抽出（左右まで。肺葉は出さない）。
 * 手順: 空気と組織の境をデータから決める → 体の中の空気だけを残す → 気管と主気管支を追って除く →
 * 3D の連結成分から肺を選ぶ → 左右に分ける → 肺に囲まれた穴（血管など）を埋める。
 * 横断像で、値が HU であることが前提。重い病変（浸潤・線維化）は肺から欠けるので、必ず目で確かめる。
 */
import { type Grid, columnSpacingMm, pixelAreaMm2, rowSpacingMm, slicesCranialFirst, sliceSpacingMm, voxelVolumeMm3, world } from "./grid";
import { L } from "./labels";

/** 抽出の定数。大きさは mm・mL で持ち、ボクセル数は画像の間隔から求める。 */
export const CLASSIC = {
  /** 成人の気管の断面積（およそ 1.5〜3.5 cm²）を余裕を持って含む範囲。 */
  tracheaAreaMm2: [50, 600] as const,
  /** 気管の種は体の左右中央からこの距離以内。 */
  tracheaOffsetMm: 35,
  /** 種とみなすのに必要な、上下に続く長さ。 */
  tracheaRunMm: 10,
  /** 追跡中の断面積が、気管の断面積のこの倍を超えたら肺へ漏れたとみなして止める。 */
  leakFactor: 2.5,
  /** 分岐部より下で主気管支を追う長さ。 */
  bronchusLengthMm: 40,
  /** 肺とみなす連結成分: 最大の成分に対する体積比と、最大の成分の最小体積。 */
  minRatio: 0.05,
  minLargestMl: 100,
} as const;

export type ClassicFlag =
  | "touches-first-or-last-slice"
  | "touches-fov-edge"
  | "no-trachea"
  | "no-carina"
  | "airway-leak"
  | "single-lung"
  | "lungs-were-connected"
  | "split-at-midline";

export interface ClassicResult {
  ok: true;
  labels: Uint8Array;
  thresholdHu: number;
  flags: ClassicFlag[];
}
export interface ClassicFailure {
  ok: false;
  reason: "air-tissue-not-separable" | "no-lung";
}

export interface ClassicOptions {
  minRatio?: number;
  onProgress?: (fraction: number, stage: string) => void;
}

/** 二峰の境（isodata）。装置の下限や FOV 外の詰め物は −1100 に寄せてから使う。 */
export function airTissueThreshold(data: Float32Array): { threshold: number; low: number; high: number } {
  const step = Math.max(1, Math.floor(data.length / 2_000_000));
  let t = -400;
  let low = 0;
  let high = 0;
  for (let it = 0; it < 100; it++) {
    let a = 0;
    let na = 0;
    let b = 0;
    let nb = 0;
    for (let p = 0; p < data.length; p += step) {
      const v = Math.max(-1100, data[p]!);
      if (v < t) {
        a += v;
        na++;
      } else if (v >= t) {
        b += v;
        nb++;
      }
    }
    low = na ? a / na : NaN;
    high = nb ? b / nb : NaN;
    const next = (low + high) / 2;
    if (!Number.isFinite(next) || Math.abs(next - t) < 0.5) break;
    t = next;
  }
  return { threshold: t, low, high };
}

interface Comp2d {
  id: number;
  pixels: number[];
  minI: number;
  maxI: number;
  minJ: number;
  maxJ: number;
  sumI: number;
  sumJ: number;
}

/** 2D の 4 近傍の連結成分。map には成分の id（1 始まり）が入る。 */
function components2d(mask: Uint8Array, nx: number, ny: number, map: Int32Array): Comp2d[] {
  map.fill(0);
  const out: Comp2d[] = [];
  const stack: number[] = [];
  for (let s = 0; s < nx * ny; s++) {
    if (!mask[s] || map[s]) continue;
    const c: Comp2d = { id: out.length + 1, pixels: [], minI: nx, maxI: 0, minJ: ny, maxJ: 0, sumI: 0, sumJ: 0 };
    map[s] = c.id;
    stack.push(s);
    while (stack.length) {
      const p = stack.pop()!;
      const i = p % nx;
      const j = (p - i) / nx;
      c.pixels.push(p);
      c.sumI += i;
      c.sumJ += j;
      if (i < c.minI) c.minI = i;
      if (i > c.maxI) c.maxI = i;
      if (j < c.minJ) c.minJ = j;
      if (j > c.maxJ) c.maxJ = j;
      for (const q of [i > 0 ? p - 1 : -1, i < nx - 1 ? p + 1 : -1, j > 0 ? p - nx : -1, j < ny - 1 ? p + nx : -1]) {
        if (q >= 0 && mask[q] && !map[q]) {
          map[q] = c.id;
          stack.push(q);
        }
      }
    }
    out.push(c);
  }
  return out;
}

/** 画像の縁から、passable な画素だけをたどって届く画素に 1 を立てる。 */
function floodFromBorder(passable: Uint8Array, nx: number, ny: number, reached: Uint8Array, stack: Int32Array): void {
  reached.fill(0);
  let top = 0;
  const push = (p: number) => {
    if (passable[p] && !reached[p]) {
      reached[p] = 1;
      stack[top++] = p;
    }
  };
  for (let i = 0; i < nx; i++) {
    push(i);
    push((ny - 1) * nx + i);
  }
  for (let j = 0; j < ny; j++) {
    push(j * nx);
    push(j * nx + nx - 1);
  }
  while (top) {
    const p = stack[--top]!;
    const i = p % nx;
    if (i > 0) push(p - 1);
    if (i < nx - 1) push(p + 1);
    if (p >= nx) push(p - nx);
    if (p < nx * (ny - 1)) push(p + nx);
  }
}

interface Components3d {
  /** 全成分のボクセル番号を続けて並べたもの。 */
  voxels: Int32Array;
  /** 成分 c は voxels[starts[c] .. starts[c+1])。 */
  starts: number[];
}

/** mask==1 のボクセルの 6 近傍の連結成分。終わると mask の 1 は 2 になる。 */
function components3d(mask: Uint8Array, dims: [number, number, number]): Components3d {
  const [nx, ny] = dims;
  const nxy = nx * ny;
  let n = 0;
  for (let p = 0; p < mask.length; p++) if (mask[p] === 1) n++;
  const voxels = new Int32Array(n);
  const starts = [0];
  let tail = 0;
  const visit = (q: number) => {
    if (mask[q] === 1) {
      mask[q] = 2;
      voxels[tail++] = q;
    }
  };
  for (let s = 0; s < mask.length; s++) {
    if (mask[s] !== 1) continue;
    let head = tail;
    visit(s);
    while (head < tail) {
      const p = voxels[head++]!;
      const i = p % nx;
      const inSlice = p % nxy;
      if (i > 0) visit(p - 1);
      if (i < nx - 1) visit(p + 1);
      if (inSlice >= nx) visit(p - nx);
      if (inSlice < nxy - nx) visit(p + nx);
      if (p >= nxy) visit(p - nxy);
      if (p < mask.length - nxy) visit(p + nxy);
    }
    starts.push(tail);
  }
  return { voxels, starts };
}

export function extractLungs(data: Float32Array, grid: Grid, opts: ClassicOptions = {}): ClassicResult | ClassicFailure {
  const [nx, ny, nz] = grid.dims;
  const nxy = nx * ny;
  const progress = opts.onProgress ?? (() => {});
  const flags = new Set<ClassicFlag>();

  const air = airTissueThreshold(data);
  if (!(air.low < -600 && air.high > -300)) return { ok: false, reason: "air-tissue-not-separable" };
  const T = air.threshold;

  // 体の中の空気: 断面で最大の組織の塊を体とし、画像の縁から体を通らずに届く所（体の外・寝台）を除く
  progress(0.05, "body");
  const inside = new Uint8Array(data.length);
  const tissue = new Uint8Array(nxy);
  const outsidePass = new Uint8Array(nxy);
  const outside = new Uint8Array(nxy);
  const stack = new Int32Array(nxy);
  const map = new Int32Array(nxy);
  const bodyX = new Float64Array(nz).fill(NaN);
  for (let k = 0; k < nz; k++) {
    const off = k * nxy;
    for (let p = 0; p < nxy; p++) tissue[p] = data[off + p]! >= T ? 1 : 0;
    const comps = components2d(tissue, nx, ny, map);
    let body: Comp2d | null = null;
    for (const c of comps) if (!body || c.pixels.length > body.pixels.length) body = c;
    if (!body) continue;
    for (let p = 0; p < nxy; p++) outsidePass[p] = map[p] === body.id ? 0 : 1;
    floodFromBorder(outsidePass, nx, ny, outside, stack);
    for (let p = 0; p < nxy; p++) if (!outside[p] && data[off + p]! < T) inside[off + p] = 1;
    bodyX[k] = world(grid, 0, body.sumI / body.pixels.length, body.sumJ / body.pixels.length, k);
  }

  // 気管と主気管支
  progress(0.3, "airway");
  const airway = trackAirway(inside, grid, bodyX, flags);

  // 肺の候補
  progress(0.5, "components");
  for (let p = 0; p < data.length; p++) if (airway.labels[p]) inside[p] = 0;
  const comps = components3d(inside, grid.dims);
  const voxelMl = voxelVolumeMm3(grid) / 1000;
  const size = (c: number) => comps.starts[c + 1]! - comps.starts[c]!;
  const count = comps.starts.length - 1;
  const spansCarina = (c: number) => {
    if (airway.carinaZ === null) return true;
    let lo = Infinity;
    let hi = -Infinity;
    for (let q = comps.starts[c]!; q < comps.starts[c + 1]!; q++) {
      const p = comps.voxels[q]!;
      const k = Math.floor(p / nxy);
      const z = world(grid, 2, p % nx, Math.floor((p % nxy) / nx), k);
      if (z < lo) lo = z;
      if (z > hi) hi = z;
    }
    return lo <= airway.carinaZ && airway.carinaZ <= hi;
  };
  let largest = 0;
  const big: number[] = [];
  for (let c = 0; c < count; c++) if (size(c) * voxelMl >= CLASSIC.minLargestMl * (opts.minRatio ?? CLASSIC.minRatio)) big.push(c);
  const spanning = big.filter(spansCarina);
  for (const c of spanning) largest = Math.max(largest, size(c));
  if (largest * voxelMl < CLASSIC.minLargestMl) return { ok: false, reason: "no-lung" };
  const kept = spanning.filter((c) => size(c) >= (opts.minRatio ?? CLASSIC.minRatio) * largest);

  // 左右。LPS の x は患者の左が正
  progress(0.7, "left-right");
  const midX = airway.midX ?? median(Array.from(bodyX).filter(Number.isFinite));
  const labels = airway.labels;
  const leftFraction = (c: number) => {
    let left = 0;
    for (let q = comps.starts[c]!; q < comps.starts[c + 1]!; q++) {
      const p = comps.voxels[q]!;
      if (world(grid, 0, p % nx, Math.floor((p % nxy) / nx), Math.floor(p / nxy)) > midX) left++;
    }
    return left / size(c);
  };
  const sides = new Set<number>();
  for (const c of kept) {
    const f = leftFraction(c);
    const voxels = comps.voxels.subarray(comps.starts[c]!, comps.starts[c + 1]!);
    // 両側に 2 割以上またがる成分は、左右がつながっている
    if (f > 0.2 && f < 0.8) {
      flags.add("lungs-were-connected");
      splitConnected(voxels, labels, grid, midX, flags);
      sides.add(L.RIGHT).add(L.LEFT);
    } else {
      const label = f >= 0.5 ? L.LEFT : L.RIGHT;
      for (const p of voxels) labels[p] = label;
      sides.add(label);
    }
  }
  if (sides.size < 2) flags.add("single-lung");

  // 肺に囲まれた穴を断面ごとに埋める
  progress(0.85, "fill");
  const reached = new Uint8Array(nxy);
  const pass = new Uint8Array(nxy);
  for (let k = 0; k < nz; k++) {
    const off = k * nxy;
    for (const label of [L.RIGHT, L.LEFT]) {
      let any = false;
      for (let p = 0; p < nxy; p++) {
        pass[p] = labels[off + p] === label ? 0 : 1;
        if (!pass[p]) any = true;
      }
      if (!any) continue;
      floodFromBorder(pass, nx, ny, reached, stack);
      for (let p = 0; p < nxy; p++) if (pass[p] && !reached[p] && !labels[off + p]) labels[off + p] = label;
    }
  }

  const order = slicesCranialFirst(grid);
  for (const k of [order[0]!, order[order.length - 1]!]) {
    for (let p = k * nxy; p < (k + 1) * nxy; p++) {
      if (labels[p] === L.RIGHT || labels[p] === L.LEFT) {
        flags.add("touches-first-or-last-slice");
        break;
      }
    }
  }
  for (let k = 0; k < nz && !flags.has("touches-fov-edge"); k++) {
    const off = k * nxy;
    const edge = (p: number) => labels[off + p] === L.RIGHT || labels[off + p] === L.LEFT;
    for (let i = 0; i < nx; i++) if (edge(i) || edge(nxy - nx + i)) flags.add("touches-fov-edge");
    for (let j = 0; j < ny; j++) if (edge(j * nx) || edge(j * nx + nx - 1)) flags.add("touches-fov-edge");
  }
  progress(1, "done");
  return { ok: true, labels, thresholdHu: T, flags: [...flags] };
}

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};

interface Airway {
  /** 気管・主気管支だけが入ったラベル volume。 */
  labels: Uint8Array;
  carinaZ: number | null;
  midX: number | null;
}

/** 頭側から気管の種を探し、断面の重なりをたどって分岐部と主気管支を追う。 */
function trackAirway(inside: Uint8Array, grid: Grid, bodyX: Float64Array, flags: Set<ClassicFlag>): Airway {
  const [nx, ny] = grid.dims;
  const nxy = nx * ny;
  const px = pixelAreaMm2(grid);
  const dz = sliceSpacingMm(grid);
  const order = slicesCranialFirst(grid);
  const labels = new Uint8Array(inside.length);
  const mapA = new Int32Array(nxy);
  const slice = (k: number) => components2d(inside.subarray(k * nxy, (k + 1) * nxy), nx, ny, mapA);
  const overlapping = (prev: number[], comps: Comp2d[]): Comp2d[] => {
    const ids = new Set<number>();
    for (const p of prev) if (mapA[p]) ids.add(mapA[p]!);
    return comps.filter((c) => ids.has(c.id));
  };

  const run = Math.max(2, Math.round(CLASSIC.tracheaRunMm / dz));
  const looksLikeTrachea = (c: Comp2d, k: number) => {
    const area = c.pixels.length * px;
    if (area < CLASSIC.tracheaAreaMm2[0] || area > CLASSIC.tracheaAreaMm2[1]) return false;
    const w = (c.maxI - c.minI + 1) * columnSpacingMm(grid);
    const h = (c.maxJ - c.minJ + 1) * rowSpacingMm(grid);
    if (Math.max(w, h) > 1.8 * Math.min(w, h) || area < 0.55 * w * h) return false;
    const x = world(grid, 0, c.sumI / c.pixels.length, c.sumJ / c.pixels.length, k);
    return Math.abs(x - bodyX[k]!) <= CLASSIC.tracheaOffsetMm;
  };

  // 種: 上半分で、run 枚続けて気管らしい形が重なる最初の位置
  let seed: { at: number; pixels: number[] } | null = null;
  for (let at = 0; at < Math.ceil(order.length * 0.5) && !seed; at++) {
    const k = order[at]!;
    for (const c of slice(k).filter((x) => looksLikeTrachea(x, k))) {
      let prev = c.pixels;
      let ok = true;
      for (let n = 1; n < run && ok; n++) {
        const k2 = order[at + n];
        if (k2 === undefined) {
          ok = false;
          break;
        }
        const next = overlapping(prev, slice(k2)).filter((x) => looksLikeTrachea(x, k2));
        if (next.length) prev = next[0]!.pixels;
        else ok = false;
      }
      if (ok) {
        seed = { at, pixels: c.pixels };
        break;
      }
      slice(k); // map をこの断面に戻す
    }
  }
  if (!seed) {
    flags.add("no-trachea");
    return { labels, carinaZ: null, midX: null };
  }

  const areas: number[] = [];
  const mark = (k: number, pixels: number[], label: number) => {
    for (const p of pixels) labels[k * nxy + p] = label;
  };
  let maxArea = seed.pixels.length * CLASSIC.leakFactor;
  let carinaZ: number | null = null;
  let midX: number | null = null;
  let carinaAt = -1;
  let branches: number[][] = [seed.pixels];
  mark(order[seed.at]!, seed.pixels, L.TRACHEA);
  // 種より頭側へも続く気管を拾う
  let up = seed.pixels;
  for (let at = seed.at - 1; at >= 0; at--) {
    const k = order[at]!;
    const next = overlapping(up, slice(k)).filter((c) => c.pixels.length <= maxArea);
    if (!next.length) break;
    up = next[0]!.pixels;
    mark(k, up, L.TRACHEA);
  }

  for (let at = seed.at + 1; at < order.length && branches.length; at++) {
    const k = order[at]!;
    if (carinaAt >= 0 && (at - carinaAt) * dz > CLASSIC.bronchusLengthMm) break;
    const comps = slice(k);
    const next: number[][] = [];
    for (const branch of branches) {
      const found = overlapping(branch, comps);
      const ok = found.filter((c) => c.pixels.length <= maxArea);
      if (found.length > ok.length) flags.add("airway-leak");
      if (carinaAt < 0 && ok.length >= 2) {
        carinaAt = at;
        carinaZ = world(grid, 2, (nx - 1) / 2, (ny - 1) / 2, k);
        const two = [...ok].sort((a, b) => b.pixels.length - a.pixels.length).slice(0, 2);
        midX = (world(grid, 0, two[0]!.sumI / two[0]!.pixels.length, two[0]!.sumJ / two[0]!.pixels.length, k) +
          world(grid, 0, two[1]!.sumI / two[1]!.pixels.length, two[1]!.sumJ / two[1]!.pixels.length, k)) / 2;
        for (const c of two) {
          mark(k, c.pixels, L.AIRWAY);
          next.push(c.pixels);
        }
        continue;
      }
      if (!ok.length) continue;
      for (const c of ok) mark(k, c.pixels, carinaAt < 0 ? L.TRACHEA : L.AIRWAY);
      // 分岐部より下で枝がさらに分かれたら、そこで追跡を終える（肺葉の枝）
      if (carinaAt < 0 || ok.length === 1) next.push(ok[0]!.pixels);
    }
    branches = next;
    if (carinaAt < 0 && branches.length) {
      areas.push(branches[0]!.length);
      if (areas.length >= run) maxArea = median(areas) * CLASSIC.leakFactor;
    }
  }
  if (carinaZ === null) {
    flags.add("no-carina");
    midX = world(grid, 0, seed.pixels.reduce((s, p) => s + (p % nx), 0) / seed.pixels.length, (ny - 1) / 2, order[seed.at]!);
  }
  return { labels, carinaZ, midX };
}

/** 左右がつながった成分を、断面内で細らせて 2 つに割れた所を種にして戻す。割れなければ正中で分ける。 */
function splitConnected(voxels: Int32Array, labels: Uint8Array, grid: Grid, midX: number, flags: Set<ClassicFlag>): void {
  const [nx, ny, nz] = grid.dims;
  const nxy = nx * ny;
  const total = nxy * nz;
  const xOf = (p: number) => world(grid, 0, p % nx, Math.floor((p % nxy) / nx), Math.floor(p / nxy));
  const work = new Uint8Array(total);
  for (const p of voxels) work[p] = 1;
  const maxIterations = Math.ceil(10 / columnSpacingMm(grid));
  let current = Int32Array.from(voxels);
  for (let it = 0; it < maxIterations; it++) {
    const removed: number[] = [];
    const kept: number[] = [];
    for (const p of current) {
      const i = p % nx;
      const inSlice = p % nxy;
      const border = i === 0 || i === nx - 1 || inSlice < nx || inSlice >= nxy - nx || !work[p - 1] || !work[p + 1] || !work[p - nx] || !work[p + nx];
      (border ? removed : kept).push(p);
    }
    for (const p of removed) work[p] = 0;
    current = Int32Array.from(kept);
    const copy = work.slice();
    const comps = components3d(copy, grid.dims);
    const list = [];
    for (let c = 0; c + 1 < comps.starts.length; c++) {
      const vox = comps.voxels.subarray(comps.starts[c]!, comps.starts[c + 1]!);
      if (vox.length >= 0.2 * current.length) list.push(vox);
    }
    if (list.length < 2) continue;
    list.sort((a, b) => b.length - a.length);
    const meanX = (v: Int32Array) => v.reduce((s, p) => s + xOf(p), 0) / v.length;
    const [a, b] = [list[0]!, list[1]!];
    const aLeft = meanX(a) > meanX(b);
    // 2 つの種から、元の成分の中を同時に広げて戻す
    const inMask = new Uint8Array(total);
    for (const p of voxels) inMask[p] = 1;
    const queue = new Int32Array(voxels.length);
    let tail = 0;
    for (const [seed, label] of [[a, aLeft ? L.LEFT : L.RIGHT], [b, aLeft ? L.RIGHT : L.LEFT]] as const) {
      for (const p of seed) {
        labels[p] = label;
        inMask[p] = 0;
        queue[tail++] = p;
      }
    }
    for (let head = 0; head < tail; head++) {
      const p = queue[head]!;
      const i = p % nx;
      const inSlice = p % nxy;
      for (const q of [i > 0 ? p - 1 : -1, i < nx - 1 ? p + 1 : -1, inSlice >= nx ? p - nx : -1, inSlice < nxy - nx ? p + nx : -1, p - nxy, p + nxy]) {
        if (q >= 0 && q < inMask.length && inMask[q]) {
          inMask[q] = 0;
          labels[q] = labels[p]!;
          queue[tail++] = q;
        }
      }
    }
    // 種につながらなかった残り
    for (const p of voxels) if (inMask[p]) labels[p] = xOf(p) > midX ? L.LEFT : L.RIGHT;
    return;
  }
  flags.add("split-at-midline");
  for (const p of voxels) labels[p] = xOf(p) > midX ? L.LEFT : L.RIGHT;
}
