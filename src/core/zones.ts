/**
 * 上・中・下の位置の目印: 肺の上端（左右の高い方）・気管分岐部・肺の下端（左右の低い方）。
 * 3 断面の既定の位置と、肺野（上中下）の境界の両方に使う。患者座標 z [mm]（頭側が大きい）。
 */
import { type Grid, slicesCranialFirst, world } from "./grid";
import { isLung } from "./labels";
import { carinaSlice } from "./tracheaAir";

export interface ZoneBounds {
  /** 肺の上端・分岐部・肺の下端のスライス番号。 */
  slices: { top: number; carina: number; bottom: number };
  /** その z [mm]。 */
  z: { top: number; carina: number; bottom: number };
}

/** 肺のラベルがある最も頭側・最も尾側のスライス。肺が無ければ null。 */
export function lungExtentSlices(labels: Uint8Array, grid: Grid): { top: number; bottom: number } | null {
  const [nx, ny] = grid.dims;
  const has = (k: number) => {
    for (let p = k * nx * ny, e = p + nx * ny; p < e; p++) if (isLung(labels[p]!)) return true;
    return false;
  };
  const order = slicesCranialFirst(grid);
  const top = order.find(has);
  if (top === undefined) return null;
  let bottom = top;
  for (let n = order.length - 1; n >= 0; n--) {
    if (has(order[n]!)) {
      bottom = order[n]!;
      break;
    }
  }
  return { top, bottom };
}

/** 3 つの目印が揃い、上端 > 分岐部 > 下端 の順になるときだけ返す（そうでなければ null）。 */
export function zoneBounds(labels: Uint8Array, grid: Grid): ZoneBounds | null {
  const ext = lungExtentSlices(labels, grid);
  const carina = carinaSlice(labels, grid);
  if (!ext || carina === null) return null;
  const [nx, ny] = grid.dims;
  const zOf = (k: number) => world(grid, 2, (nx - 1) / 2, (ny - 1) / 2, k);
  const z = { top: zOf(ext.top), carina: zOf(carina), bottom: zOf(ext.bottom) };
  if (!(z.top > z.carina && z.carina > z.bottom)) return null;
  return { slices: { top: ext.top, carina, bottom: ext.bottom }, z };
}
