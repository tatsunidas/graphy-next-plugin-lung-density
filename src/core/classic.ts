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
  /**
   * 気管の壁が薄い断面では、管の中の空気が部分容積の画素を通して肺とつながる。そのときは直前の断面の管から
   * growMm 以内に限り、空気に近い順に厳しいしきい値でやり直す。
   */
  growMm: 3,
  strictHu: [-800, -850, -900, -950] as readonly number[],
  /** 分かれた 2 本がこの長さまで両方続けば分岐部とする（喉頭の周りの行き止まりを除く）。 */
  confirmMm: 10,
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
  | "carina-retried"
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
  const voxelMl = voxelVolumeMm3(grid) / 1000;
  /** 気管を除いた体の中の空気を 3D の成分に分け、分岐部の高さをまたぐ大きな成分を選ぶ。 */
  const candidates = (airway: Airway) => {
    for (let p = 0; p < data.length; p++) if (airway.labels[p]) inside[p] = 0;
    const comps = components3d(inside, grid.dims);
    const size = (c: number) => comps.starts[c + 1]! - comps.starts[c]!;
    const zRange = (c: number): [number, number] => {
      let lo = Infinity;
      let hi = -Infinity;
      for (let q = comps.starts[c]!; q < comps.starts[c + 1]!; q++) {
        const p = comps.voxels[q]!;
        const z = world(grid, 2, p % nx, Math.floor((p % nxy) / nx), Math.floor(p / nxy));
        if (z < lo) lo = z;
        if (z > hi) hi = z;
      }
      return [lo, hi];
    };
    const big: number[] = [];
    for (let c = 0; c < comps.starts.length - 1; c++) if (size(c) * voxelMl >= CLASSIC.minLargestMl * (opts.minRatio ?? CLASSIC.minRatio)) big.push(c);
    const spanning = big.filter((c) => {
      if (airway.carinaZ === null) return true;
      const [lo, hi] = zRange(c);
      return lo <= airway.carinaZ && airway.carinaZ <= hi;
    });
    let largest = 0;
    for (const c of spanning) largest = Math.max(largest, size(c));
    return { comps, size, zRange, big, spanning, largest };
  };

  let airway = trackAirway(data, inside, grid, bodyX, flags, null);

  // 肺の候補
  progress(0.5, "components");
  let found = candidates(airway);
  if (found.largest * voxelMl < CLASSIC.minLargestMl && airway.carinaZ !== null && found.big.length) {
    // 分岐部は肺尖より足側にある。最大の空気の成分（肺）の上端より頭側で決めた分岐部は、気管の隣の空気との分かれ目を
    // 取り違えたものなので、その高さより頭側の分かれ目を分岐部としない条件で気管を追い直す
    const top = found.big.reduce((a, b) => (found.size(b) > found.size(a) ? b : a));
    const zTop = found.zRange(top)[1];
    if (found.size(top) * voxelMl >= CLASSIC.minLargestMl && airway.carinaZ > zTop) {
      // components3d は訪れた所に 2 を書くので 1 に戻し、除いていた気管も戻す
      for (let p = 0; p < data.length; p++) inside[p] = inside[p] || airway.labels[p] ? 1 : 0;
      flags.clear();
      airway = trackAirway(data, inside, grid, bodyX, flags, zTop);
      flags.add("carina-retried");
      found = candidates(airway);
    }
  }
  const { comps, size, spanning, largest } = found;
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
/** carinaMaxZ を渡すと、その高さより頭側の分かれ目を分岐部としない（肺尖より上の、気管の隣の空気との分かれ目を除く）。 */
function trackAirway(data: Float32Array, inside: Uint8Array, grid: Grid, bodyX: Float64Array, flags: Set<ClassicFlag>, carinaMaxZ: number | null): Airway {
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

  const mapB = new Int32Array(nxy);
  const near = new Uint8Array(nxy);
  const strict = new Uint8Array(nxy);
  const steps = Math.max(1, Math.round(CLASSIC.growMm / columnSpacingMm(grid)));
  /** 漏れた断面を、直前の管の近くに限って厳しいしきい値で取り直す。 */
  const retry = (k: number, branch: number[], maxArea: number): Comp2d[] => {
    near.fill(0);
    let front = branch;
    for (const p of branch) near[p] = 1;
    for (let s = 0; s < steps; s++) {
      const next: number[] = [];
      for (const p of front) {
        const i = p % nx;
        for (const q of [i > 0 ? p - 1 : -1, i < nx - 1 ? p + 1 : -1, p - nx, p + nx]) {
          if (q >= 0 && q < nxy && !near[q]) {
            near[q] = 1;
            next.push(q);
          }
        }
      }
      front = next;
    }
    for (const t of CLASSIC.strictHu) {
      for (let p = 0; p < nxy; p++) strict[p] = near[p] && inside[k * nxy + p] && data[k * nxy + p]! < t ? 1 : 0;
      const comps = components2d(strict, nx, ny, mapB);
      const ids = new Set<number>();
      for (const p of branch) if (mapB[p]) ids.add(mapB[p]!);
      const ok = comps.filter((c) => ids.has(c.id) && c.pixels.length <= maxArea);
      if (ok.length) return ok;
    }
    return [];
  };

  /** order[at] の管を下へたどり、続いた枚数を返す（最大 limit）。 */
  const survives = (at: number, start: number[], maxArea: number, limit: number): number => {
    let branch = start;
    for (let n = 1; n <= limit; n++) {
      const k = order[at + n];
      if (k === undefined) return limit; // 画像の端まで続いた
      const found = overlapping(branch, slice(k));
      let ok = found.filter((c) => c.pixels.length <= maxArea);
      if (found.length > ok.length) ok = retry(k, branch, maxArea);
      if (!ok.length) return n - 1;
      branch = ok.reduce((a, b) => (b.pixels.length > a.pixels.length ? b : a)).pixels;
    }
    return limit;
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

  type Seed = { at: number; pixels: number[] };
  // 起点: 上半分で、run 枚続けて気管らしい形が重なる位置（from より下で最初のもの）
  const findSeed = (from: number): Seed | null => {
  for (let at = from; at < Math.ceil(order.length * 0.5); at++) {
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
      if (ok) return { at, pixels: c.pixels };
      slice(k); // map をこの断面に戻す
    }
  }
  return null;
  };

  /** 起点から下へ追う。last はたどれた最後の位置。 */
  const follow = (seed: Seed) => {
  labels.fill(0);
  let leaked = false;
  let last = seed.at;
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
      let ok = found.filter((c) => c.pixels.length <= maxArea);
      if (found.length > ok.length) {
        ok = retry(k, branch, maxArea);
        if (!ok.length) leaked = true;
      }
      if (carinaAt < 0 && ok.length >= 2) {
        const two = [...ok].sort((a, b) => b.pixels.length - a.pixels.length).slice(0, 2);
        const limit = Math.max(2, Math.round(CLASSIC.confirmMm / dz));
        const length = two.map((c) => survives(at, c.pixels, maxArea, limit));
        slice(k); // map をこの断面に戻す
        const aboveLungs = carinaMaxZ !== null && world(grid, 2, (nx - 1) / 2, (ny - 1) / 2, k) > carinaMaxZ;
        if (aboveLungs && length[0] === limit && length[1] === limit) {
          // どちらも行き止まりでない: 最後まで追って、長く続く方（気管）を採る
          const rest = order.length - at;
          length[0] = survives(at, two[0]!.pixels, maxArea, rest);
          length[1] = survives(at, two[1]!.pixels, maxArea, rest);
          slice(k);
        }
        if (aboveLungs || length[0]! < limit || length[1]! < limit) {
          const main = length[1]! > length[0]! ? two[1]! : two[0]!;
          mark(k, main.pixels, L.TRACHEA);
          next.push(main.pixels);
          continue;
        }
        carinaAt = at;
        carinaZ = world(grid, 2, (nx - 1) / 2, (ny - 1) / 2, k);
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
    if (branches.length) last = at;
    if (carinaAt < 0 && branches.length) {
      areas.push(branches[0]!.length);
      if (areas.length >= run) maxArea = median(areas) * CLASSIC.leakFactor;
    }
  }
  if (carinaZ === null) midX = world(grid, 0, seed.pixels.reduce((s, p) => s + (p % nx), 0) / seed.pixels.length, (ny - 1) / 2, order[seed.at]!);
  return { carinaZ, midX, leaked, last };
  };

  // 分岐部まで追えない起点（喉頭の周りなど）は捨てて、その下の起点でやり直す。どれも駄目なら一番長く追えた起点を採る
  let best: { seed: Seed; length: number } | null = null;
  let result: ReturnType<typeof follow> | null = null;
  for (let from = 0, seed = findSeed(0); seed; seed = findSeed(from)) {
    const r = follow(seed);
    if (r.carinaZ !== null) {
      result = r;
      break;
    }
    if (!best || r.last - seed.at > best.length) best = { seed, length: r.last - seed.at };
    from = Math.max(r.last, seed.at + run) + 1;
  }
  if (!result) {
    if (!best) {
      flags.add("no-trachea");
      return { labels, carinaZ: null, midX: null };
    }
    result = follow(best.seed);
    flags.add("no-carina");
  }
  if (result.leaked) flags.add("airway-leak");
  return { labels, carinaZ: result.carinaZ, midX: result.midX };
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
