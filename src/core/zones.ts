/**
 * 肺野（上・中・下）の境界。患者座標 z [mm]（頭側が大きい）で持ち、左右の肺で共通。
 * 既定は、両肺を合わせた上端（高い方）から下端（上端から遠い方）までの高さを 3 等分する。
 * 容積の 3 等分ではない（無気肺などで肺が縮んでも境界が動かない）。文献の上・中・下肺野
 * （上/中 = 気管分岐部、中/下 = 下肺静脈）とは別の定義なので、比べるときは手で合わせる。
 */
import { type Grid, slicesCranialFirst, world } from "./grid";
import { isLung } from "./labels";

export type ZoneSource = "thirds" | "manual";

export interface ZoneBoundaries {
  /** 上と中の境の z [mm]。これ以上が上肺野。 */
  upperMidMm: number;
  /** 中と下の境の z [mm]。これ以上（上との境の未満）が中肺野、未満が下肺野。 */
  midLowerMm: number;
  source: ZoneSource;
}

/** 肺のある範囲（上端と下端の面の z [mm]。端のスライスの厚みの半分を含む）。 */
export interface ZoneExtent {
  topMm: number;
  bottomMm: number;
}

export type ZoneCheck = "ok" | "zone-order" | "zone-outside";

/** 隣のスライスとの z の間隔 [mm]（横断像の格子では 1 つの軸にだけ現れる）。 */
export function zStepMm(grid: Grid): number {
  const m = grid.indexToWorld;
  return Math.max(Math.abs(m[8]!), Math.abs(m[9]!), Math.abs(m[10]!));
}

/** スライス k の中心の z [mm]。 */
export function sliceZ(grid: Grid, k: number): number {
  const [nx, ny] = grid.dims;
  return world(grid, 2, (nx - 1) / 2, (ny - 1) / 2, k);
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

export function lungExtent(labels: Uint8Array, grid: Grid): ZoneExtent | null {
  const e = lungExtentSlices(labels, grid);
  if (!e) return null;
  const half = zStepMm(grid) / 2;
  return { topMm: sliceZ(grid, e.top) + half, bottomMm: sliceZ(grid, e.bottom) - half };
}

/** 既定: 上端〜下端の高さの 3 等分。 */
export function thirdsBoundaries(extent: ZoneExtent): ZoneBoundaries {
  const third = (extent.topMm - extent.bottomMm) / 3;
  return { upperMidMm: extent.topMm - third, midLowerMm: extent.topMm - 2 * third, source: "thirds" };
}

/** 境界が使えるか。上 > 下 の順で、どちらも肺の範囲の中にあること。 */
export function checkBoundaries(b: Pick<ZoneBoundaries, "upperMidMm" | "midLowerMm">, extent: ZoneExtent): ZoneCheck {
  if (!Number.isFinite(b.upperMidMm) || !Number.isFinite(b.midLowerMm) || !(b.upperMidMm > b.midLowerMm)) return "zone-order";
  if (b.upperMidMm > extent.topMm || b.midLowerMm < extent.bottomMm) return "zone-outside";
  return "ok";
}

/** 0 = 上、1 = 中、2 = 下。 */
export function zoneOfZ(b: Pick<ZoneBoundaries, "upperMidMm" | "midLowerMm">, z: number): 0 | 1 | 2 {
  return z >= b.upperMidMm ? 0 : z >= b.midLowerMm ? 1 : 2;
}

/** スライス k を「中の最も頭側のスライス」にする（そのスライスの頭側の面が境界）。 */
export function withMiddleTop(grid: Grid, b: ZoneBoundaries, k: number): ZoneBoundaries {
  return { ...b, upperMidMm: sliceZ(grid, k) + zStepMm(grid) / 2, source: "manual" };
}

/** スライス k を「中の最も尾側のスライス」にする（そのスライスの尾側の面が境界）。 */
export function withMiddleBottom(grid: Grid, b: ZoneBoundaries, k: number): ZoneBoundaries {
  return { ...b, midLowerMm: sliceZ(grid, k) - zStepMm(grid) / 2, source: "manual" };
}

/** 各肺野に入るスライスの範囲（頭側のスライスから尾側のスライスへ。k の値）。無ければ null。 */
export function zoneSliceRanges(grid: Grid, b: ZoneBoundaries): Record<"upper" | "middle" | "lower", [number, number] | null> {
  const out: Record<"upper" | "middle" | "lower", [number, number] | null> = { upper: null, middle: null, lower: null };
  const names = ["upper", "middle", "lower"] as const;
  for (const k of slicesCranialFirst(grid)) {
    const name = names[zoneOfZ(b, sliceZ(grid, k))]!;
    out[name] = out[name] ? [out[name]![0], k] : [k, k];
  }
  return out;
}
