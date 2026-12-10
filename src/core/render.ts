/** 説明用の画像: 断面に低吸収域の色を重ねる。患者の右が画像の左、前が上になるように並べる。 */
import { type Grid } from "./grid";
import type { Threshold } from "./indices";
import { isLung } from "./labels";

/** 肺野条件の表示（WL −600 / WW 1500）。 */
const WINDOW_LOW = -1350;
const WINDOW_WIDTH = 1500;

export function renderSlice(data: Float32Array, labels: Uint8Array, grid: Grid, k: number, threshold: Threshold | null): Uint8ClampedArray {
  const [nx, ny] = grid.dims;
  const m = grid.indexToWorld;
  const flipX = m[0]! < 0; // 列が患者の右へ進むなら左右を反転
  const flipY = m[5]! < 0; // 行が患者の前へ進むなら上下を反転
  const out = new Uint8ClampedArray(nx * ny * 4);
  const inclusive = threshold?.operator === "<=";
  for (let y = 0; y < ny; y++) {
    const j = flipY ? ny - 1 - y : y;
    for (let x = 0; x < nx; x++) {
      const i = flipX ? nx - 1 - x : x;
      const p = k * nx * ny + j * nx + i;
      const v = data[p]!;
      const g = Math.max(0, Math.min(255, ((v - WINDOW_LOW) / WINDOW_WIDTH) * 255));
      const low = threshold !== null && isLung(labels[p]!) && (v < threshold.hu || (inclusive && v === threshold.hu));
      const o = (y * nx + x) * 4;
      out[o] = low ? 255 : g;
      out[o + 1] = low ? 190 : g;
      out[o + 2] = low ? 0 : g;
      out[o + 3] = 255;
    }
  }
  return out;
}
