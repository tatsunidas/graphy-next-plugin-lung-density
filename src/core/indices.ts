/**
 * 肺密度の指標。定義:
 * - %LAA = 100 × (しきい値より低いボクセル数) / (肺のボクセル数)。演算子は "<" か "<="（結果に必ず記録する）。
 *   既定の −950 HU と "<" は病理との対応の報告（Gevenois ら, Am J Respir Crit Care Med 1995;152:653 / 1996;154:187）。
 * - PercN = 肺のボクセルの N% がその値以下になる最小の CT 値（nearest-rank・補間なし。値は整数 HU に丸める）。
 * - 平均肺密度は丸める前の値の平均。体積はボクセル数 × ボクセル体積。
 * - Gas Fraction = ボクセルの CT 値 ÷ (−1000)（単位なし。0 未満・1 超も丸めない）。領域の値はその平均。
 * 正常・異常の判定はしない。
 */
import { type Grid, voxelVolumeMm3, world } from "./grid";
import type { ZoneBounds } from "./zones";
import { L, LABEL_COUNT, LEFT_LABELS, LOBE_LABELS, RIGHT_LABELS, isLung } from "./labels";

export type Operator = "<" | "<=";
export interface Threshold {
  hu: number;
  operator: Operator;
}
export const DEFAULT_THRESHOLD: Threshold = { hu: -950, operator: "<" };

/** ヒストグラムの範囲（整数 HU）。外の値は端に寄せる（パーセンタイルの順位は保たれる）。 */
export const HIST_MIN = -1100;
export const HIST_MAX = 300;
const BINS = HIST_MAX - HIST_MIN + 1;
const ZONES = 3;

export interface RegionStats {
  id: string;
  voxels: number;
  volumeMl: number;
  laaVoxels: number;
  laaVolumeMl: number;
  laaPercent: number;
  perc15: number;
  perc1: number;
  meanHu: number;
  /** Gas Fraction の平均 = 肺のボクセルの CT 値 ÷ (−1000) の平均（単位なし。平均 HU ÷ (−1000) と同じ値）。 */
  gasFraction: number;
}

export interface DensityResult {
  threshold: Threshold;
  /** 肺のボクセルがある領域だけ。順序は all, right, left, 肺葉, 上中下。 */
  regions: RegionStats[];
  /** 全肺の 1 HU ヒストグラム（index 0 = HIST_MIN）。 */
  histogram: Uint32Array;
  /** 右肺・左肺それぞれの 1 HU ヒストグラム（レポート用）。 */
  sideHistograms: { right: Uint32Array; left: Uint32Array };
  /** CT 値が −1024 以下の割合（装置の下限で切れていないかの目安）[%]。 */
  floorPercent: number;
  /** 上葉 − 下葉の %LAA（肺葉があるときだけ）。 */
  upperMinusLower: { right: number | null; left: number | null };
  hasLobes: boolean;
  /** 上中下の境界の決め方。landmarks = 肺の上端・分岐部・下端、thirds = 各肺の高さを 3 等分（分岐部が無いとき）。 */
  zoneBasis: "landmarks" | "thirds";
}

const ZONE_NAMES = ["upper", "middle", "lower"] as const;

export function computeDensity(
  data: Float32Array,
  labels: Uint8Array,
  grid: Grid,
  threshold: Threshold = DEFAULT_THRESHOLD,
  bounds: ZoneBounds | null = null,
): DensityResult {
  const [nx, ny, nz] = grid.dims;
  if (data.length !== nx * ny * nz || labels.length !== data.length) throw new Error("size-mismatch");

  // 上中下: 目印があれば、上 = 上端〜分岐部、分岐部〜下端の半分より上が中・下が下（左右の肺で共通）。
  // 無ければ、左右それぞれの肺の高さ（患者の頭尾方向）を 3 等分する
  const side = new Uint8Array(LABEL_COUNT); // 1=右 2=左
  for (const v of RIGHT_LABELS) side[v] = 1;
  for (const v of LEFT_LABELS) side[v] = 2;
  const zMin = [0, Infinity, Infinity];
  const zMax = [0, -Infinity, -Infinity];
  const m = grid.indexToWorld;
  for (let k = 0, p = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      let z = world(grid, 2, 0, j, k);
      for (let i = 0; i < nx; i++, p++, z += m[8]!) {
        const s = side[labels[p]!]!;
        if (!s) continue;
        if (z < zMin[s]!) zMin[s] = z;
        if (z > zMax[s]!) zMax[s] = z;
      }
    }
  }

  const midZ = bounds ? (bounds.z.carina + bounds.z.bottom) / 2 : 0;
  // (ラベル, 上中下) の升ごとに 1 回で数え、領域はあとで足し合わせる
  const cells = LABEL_COUNT * ZONES;
  const hist = new Uint32Array(cells * BINS);
  const count = new Float64Array(cells);
  const laa = new Float64Array(cells);
  const sum = new Float64Array(cells);
  const inclusive = threshold.operator === "<=";
  let floor = 0;
  let lungTotal = 0;
  for (let k = 0, p = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      let z = world(grid, 2, 0, j, k);
      for (let i = 0; i < nx; i++, p++, z += m[8]!) {
        const label = labels[p]!;
        if (!isLung(label)) continue;
        const v = data[p]!;
        if (!Number.isFinite(v)) continue;
        const s = side[label]!;
        let zone: number;
        if (bounds) zone = z >= bounds.z.carina ? 0 : z >= midZ ? 1 : 2;
        else {
          const third = (zMax[s]! - zMin[s]!) / ZONES;
          zone = z >= zMax[s]! - third ? 0 : z < zMin[s]! + third ? 2 : 1;
        }
        const c = label * ZONES + zone;
        const bin = Math.min(BINS - 1, Math.max(0, Math.round(v) - HIST_MIN));
        hist[c * BINS + bin]!++;
        count[c]!++;
        sum[c]! += v;
        if (v < threshold.hu || (inclusive && v === threshold.hu)) laa[c]!++;
        if (v <= -1024) floor++;
        lungTotal++;
      }
    }
  }

  const voxelMl = voxelVolumeMm3(grid) / 1000;
  const merge = (id: string, labelSet: readonly number[], zone: number | null): { stats: RegionStats; hist: Uint32Array } | null => {
    const h = new Uint32Array(BINS);
    let n = 0;
    let low = 0;
    let total = 0;
    for (const label of labelSet) {
      for (let zz = 0; zz < ZONES; zz++) {
        if (zone !== null && zz !== zone) continue;
        const c = label * ZONES + zz;
        if (!count[c]) continue;
        n += count[c]!;
        low += laa[c]!;
        total += sum[c]!;
        for (let b = 0; b < BINS; b++) h[b]! += hist[c * BINS + b]!;
      }
    }
    if (!n) return null;
    return {
      hist: h,
      stats: {
        id,
        voxels: n,
        volumeMl: n * voxelMl,
        laaVoxels: low,
        laaVolumeMl: low * voxelMl,
        laaPercent: (100 * low) / n,
        perc15: percentile(h, n, 15),
        perc1: percentile(h, n, 1),
        meanHu: total / n,
        gasFraction: total / n / -1000,
      },
    };
  };

  const regions: RegionStats[] = [];
  const add = (r: ReturnType<typeof merge>) => {
    if (r) regions.push(r.stats);
    return r;
  };
  const all = add(merge("all", [...RIGHT_LABELS, ...LEFT_LABELS], null));
  const rightM = add(merge("right", RIGHT_LABELS, null));
  const leftM = add(merge("left", LEFT_LABELS, null));
  const lobeIds: Record<number, string> = { [L.RUL]: "RUL", [L.RML]: "RML", [L.RLL]: "RLL", [L.LUL]: "LUL", [L.LLL]: "LLL" };
  for (const label of LOBE_LABELS) add(merge(lobeIds[label]!, [label], null));
  for (const [name, set] of [["right", RIGHT_LABELS], ["left", LEFT_LABELS]] as const) {
    ZONE_NAMES.forEach((z, i) => add(merge(`${name}-${z}`, set, i)));
  }

  const byId = new Map(regions.map((r) => [r.id, r]));
  const diff = (a: string, b: string) => {
    const x = byId.get(a);
    const y = byId.get(b);
    return x && y ? x.laaPercent - y.laaPercent : null;
  };
  return {
    threshold: { ...threshold },
    regions,
    histogram: all ? all.hist : new Uint32Array(BINS),
    sideHistograms: { right: rightM ? rightM.hist : new Uint32Array(BINS), left: leftM ? leftM.hist : new Uint32Array(BINS) },
    floorPercent: lungTotal ? (100 * floor) / lungTotal : 0,
    upperMinusLower: { right: diff("RUL", "RLL"), left: diff("LUL", "LLL") },
    zoneBasis: bounds ? "landmarks" : "thirds",
    hasLobes: LOBE_LABELS.some((v) => byId.has(lobeIds[v]!)),
  };
}

/** nearest-rank のパーセンタイル（累積数が ceil(p% × n) 以上になる最小の値）。 */
export function percentile(hist: Uint32Array, n: number, p: number): number {
  const rank = Math.max(1, Math.ceil((p * n) / 100));
  let acc = 0;
  for (let b = 0; b < hist.length; b++) {
    acc += hist[b]!;
    if (acc >= rank) return b + HIST_MIN;
  }
  return HIST_MAX;
}

/** 1 スライスの左右の肺野面積と低吸収域の面積。 */
export interface SliceSide {
  lungAreaCm2: number;
  laaAreaCm2: number;
  laaPercent: number | null;
}

export function sliceStats(
  data: Float32Array,
  labels: Uint8Array,
  grid: Grid,
  k: number,
  threshold: Threshold,
  pixelMm2: number,
): { right: SliceSide; left: SliceSide; total: SliceSide } {
  const [nx, ny] = grid.dims;
  const n = [0, 0];
  const low = [0, 0];
  const inclusive = threshold.operator === "<=";
  for (let p = k * nx * ny, end = p + nx * ny; p < end; p++) {
    const label = labels[p]!;
    if (!isLung(label)) continue;
    const s = RIGHT_LABELS.includes(label) ? 0 : 1;
    const v = data[p]!;
    n[s]!++;
    if (v < threshold.hu || (inclusive && v === threshold.hu)) low[s]!++;
  }
  const side = (count: number, l: number): SliceSide => ({
    lungAreaCm2: (count * pixelMm2) / 100,
    laaAreaCm2: (l * pixelMm2) / 100,
    laaPercent: count ? (100 * l) / count : null,
  });
  return { right: side(n[0]!, low[0]!), left: side(n[1]!, low[1]!), total: side(n[0]! + n[1]!, low[0]! + low[1]!) };
}
