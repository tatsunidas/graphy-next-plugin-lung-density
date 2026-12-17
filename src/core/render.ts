/** 説明用の画像: 断面に低吸収域・密度・Gas Fraction の色を重ねる。患者の右が画像の左、前が上になるように並べる。 */
import { type Grid } from "./grid";
import type { Threshold } from "./indices";
import { isLung } from "./labels";
import type { Projection } from "./mip";

/** 肺野条件の表示（WL −600 / WW 1500）。 */
const WINDOW_LOW = -1350;
const WINDOW_WIDTH = 1500;

/** plain: 原画 / laa: しきい値未満を 1 色 / fusion: CT 値の連続カラー / gas: Gas Fraction の連続カラー / outline: 肺の輪郭（確認用）。 */
export type ViewMode = "plain" | "laa" | "fusion" | "gas" | "outline";
export type Rgb = [number, number, number];

/** 密度フュージョンの色（CT 値 → 色）。−1000 HU（空気）が黄、−700 HU が紫。範囲の外は端の色。 */
export const FUSION_STOPS: [number, Rgb][] = [
  [-1000, [253, 231, 37]],
  [-930, [93, 200, 99]],
  [-880, [33, 144, 140]],
  [-800, [59, 82, 139]],
  [-700, [68, 1, 84]],
];
/** Gas Fraction の色（0.70 → 濃い青、1.00 → 白）。 */
export const GAS_STOPS: [number, Rgb][] = [
  [0.7, [8, 48, 107]],
  [0.8, [33, 113, 181]],
  [0.9, [158, 202, 225]],
  [1.0, [247, 251, 255]],
];

export const LAA_COLOR: Rgb = [255, 190, 0];
export const OUTLINE_COLOR: Rgb = [78, 161, 255];

export function interpolate(stops: [number, Rgb][], x: number): Rgb {
  if (!(x > stops[0]![0])) return stops[0]![1];
  const last = stops[stops.length - 1]!;
  if (x >= last[0]) return last[1];
  for (let s = 0; s < stops.length - 1; s++) {
    const [a, ca] = stops[s]!;
    const [b, cb] = stops[s + 1]!;
    if (x >= a && x <= b) {
      const f = (x - a) / (b - a);
      return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
    }
  }
  return last[1];
}

/** Gas Fraction: CT 値 ÷ (−1000)。単位なし。0 未満・1 超も丸めない。 */
export const gasFraction = (hu: number): number => hu / -1000;

export const grayOf = (hu: number): number => Math.max(0, Math.min(255, ((hu - WINDOW_LOW) / WINDOW_WIDTH) * 255));

/**
 * 1 画素の色。`base` は下地の濃淡に使う CT 値、`low` は色に使う CT 値（断面では同じ値。MIP では線上の最小値）。
 * `inside` が偽（肺の外）なら濃淡だけ。
 */
export function shade(mode: ViewMode, base: number, low: number, inside: boolean, alpha: number, threshold: Threshold | null): Rgb {
  const g = grayOf(base);
  if (!inside || mode === "plain" || mode === "outline") return [g, g, g];
  if (mode === "laa") {
    const hit = threshold !== null && (low < threshold.hu || (threshold.operator === "<=" && low === threshold.hu));
    return hit ? LAA_COLOR : [g, g, g];
  }
  const c = mode === "fusion" ? interpolate(FUSION_STOPS, low) : interpolate(GAS_STOPS, gasFraction(low));
  return [g * (1 - alpha) + c[0] * alpha, g * (1 - alpha) + c[1] * alpha, g * (1 - alpha) + c[2] * alpha];
}

export function renderSlice(
  data: Float32Array,
  labels: Uint8Array,
  grid: Grid,
  k: number,
  threshold: Threshold | null,
  mode: ViewMode = "laa",
  alpha = 0.6,
): Uint8ClampedArray {
  const [nx, ny] = grid.dims;
  const m = grid.indexToWorld;
  const flipX = m[0]! < 0; // 列が患者の右へ進むなら左右を反転
  const flipY = m[5]! < 0; // 行が患者の前へ進むなら上下を反転
  const out = new Uint8ClampedArray(nx * ny * 4);
  const effective: ViewMode = mode === "laa" && threshold === null ? "plain" : mode;
  for (let y = 0; y < ny; y++) {
    const j = flipY ? ny - 1 - y : y;
    for (let x = 0; x < nx; x++) {
      const i = flipX ? nx - 1 - x : x;
      const p = k * nx * ny + j * nx + i;
      const v = data[p]!;
      const inside = isLung(labels[p]!);
      let c = shade(effective, v, v, inside, alpha, threshold);
      if (effective === "outline" && inside) {
        const edge =
          i === 0 || j === 0 || i === nx - 1 || j === ny - 1 ||
          !isLung(labels[p - 1]!) || !isLung(labels[p + 1]!) || !isLung(labels[p - nx]!) || !isLung(labels[p + nx]!);
        if (edge) c = OUTLINE_COLOR;
      }
      const o = (y * nx + x) * 4;
      out[o] = c[0];
      out[o + 1] = c[1];
      out[o + 2] = c[2];
      out[o + 3] = 255;
    }
  }
  return out;
}

export const MARK_COLOR: Rgb = [80, 220, 255];

/** MIP の画像。下地は線上の最大の CT 値、色は最小の CT 値。肺の外は黒。`markRow` はその行に細い線を引く（Ax の高さ）。 */
export function renderMip(pr: Projection, mode: ViewMode, alpha: number, threshold: Threshold | null, markRow: number | null = null): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pr.width * pr.height * 4);
  const effective: ViewMode = mode === "laa" && threshold === null ? "plain" : mode;
  for (let q = 0; q < pr.width * pr.height; q++) {
    const o = q * 4;
    out[o + 3] = 255;
    const mark = markRow !== null && Math.floor(q / pr.width) === markRow;
    const c = mark ? MARK_COLOR : pr.has[q] ? shade(effective, pr.max[q]!, pr.min[q]!, true, alpha, threshold) : null;
    if (!c) continue;
    out[o] = c[0];
    out[o + 1] = c[1];
    out[o + 2] = c[2];
  }
  return out;
}
