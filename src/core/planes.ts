/**
 * MPR（Ax・Cor・Sag）の画像と、位置 (i, j, k) の各面の表示座標。横断像の格子（isAxial）だけを扱う。
 * 表示は、頭が上、画面の左が患者の右（Ax・Cor）、画面の左が患者の前（Sag）。
 */
import { columnSpacingMm, type Grid, rowSpacingMm, sliceSpacingMm, slicesCranialFirst } from "./grid";
import { isLung } from "./labels";
import type { Threshold } from "./indices";
import { renderSlice, shade, type ViewMode } from "./render";
import { sliceZ, zStepMm } from "./zones";

export type Plane = "ax" | "cor" | "sag";

export interface PlaneImage {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  /** 1 画素の縦の実寸 ÷ 横の実寸（表示の縦横比）。 */
  aspect: number;
}

export interface Position {
  i: number;
  j: number;
  k: number;
}

export interface PlaneMap {
  nx: number;
  ny: number;
  nz: number;
  /** 列が患者の右へ進むか（Ax・Cor の左右を反転する）。 */
  flipX: boolean;
  /** 行が患者の前へ進むか（Ax の上下・Sag の左右を反転する）。 */
  flipY: boolean;
  /** 画像の行 → スライス k（頭側が行 0）。 */
  order: number[];
  /** スライス k → 画像の行。 */
  rowOfK: Int32Array;
  /** 行 0 の頭側の面の z [mm] と、1 行の z の間隔 [mm]。 */
  topEdgeMm: number;
  stepMm: number;
}

export function planeMap(grid: Grid): PlaneMap {
  const [nx, ny, nz] = grid.dims;
  const m = grid.indexToWorld;
  const order = slicesCranialFirst(grid);
  const rowOfK = new Int32Array(nz);
  order.forEach((k, row) => (rowOfK[k] = row));
  const stepMm = zStepMm(grid);
  return { nx, ny, nz, flipX: m[0]! < 0, flipY: m[5]! < 0, order, rowOfK, stepMm, topEdgeMm: sliceZ(grid, order[0]!) + stepMm / 2 };
}

/** 反転は自分自身の逆なので、i ↔ 表示の列、j ↔ 表示の行（Ax）・列（Sag）の変換は同じ式。 */
export const flipI = (m: PlaneMap, i: number): number => (m.flipX ? m.nx - 1 - i : i);
export const flipJ = (m: PlaneMap, j: number): number => (m.flipY ? m.ny - 1 - j : j);

/** 各面の 1 画素の縦の実寸 ÷ 横の実寸。 */
export function planeAspect(grid: Grid, plane: Plane): number {
  if (plane === "ax") return rowSpacingMm(grid) / columnSpacingMm(grid);
  return sliceSpacingMm(grid) / (plane === "cor" ? columnSpacingMm(grid) : rowSpacingMm(grid));
}

/** 各面の画像の大きさ。 */
export function planeSize(m: PlaneMap, plane: Plane): { width: number; height: number } {
  return plane === "ax" ? { width: m.nx, height: m.ny } : plane === "cor" ? { width: m.nx, height: m.nz } : { width: m.ny, height: m.nz };
}

/** 位置が各面のどの画素にあたるか。 */
export function displayPoint(m: PlaneMap, plane: Plane, p: Position): [number, number] {
  if (plane === "ax") return [flipI(m, p.i), flipJ(m, p.j)];
  if (plane === "cor") return [flipI(m, p.i), m.rowOfK[p.k]!];
  return [flipJ(m, p.j), m.rowOfK[p.k]!];
}

/** 面の画素 (x, y) を指したとき、その面が決める座標だけを更新した位置。 */
export function pickPosition(m: PlaneMap, plane: Plane, x: number, y: number, now: Position): Position {
  const cx = Math.max(0, Math.min(planeSize(m, plane).width - 1, Math.floor(x)));
  const cy = Math.max(0, Math.min(planeSize(m, plane).height - 1, Math.floor(y)));
  if (plane === "ax") return { ...now, i: flipI(m, cx), j: flipJ(m, cy) };
  if (plane === "cor") return { ...now, i: flipI(m, cx), k: m.order[cy]! };
  return { ...now, j: flipJ(m, cx), k: m.order[cy]! };
}

/** z [mm] の高さが Cor・Sag の画像の何行目か（小数。行の頭側の縁が整数）。 */
export const rowOfZ = (m: PlaneMap, zMm: number): number => (m.topEdgeMm - zMm) / m.stepMm;

export function renderPlane(
  data: Float32Array,
  labels: Uint8Array,
  grid: Grid,
  plane: Plane,
  index: number,
  threshold: Threshold | null,
  mode: ViewMode = "laa",
  alpha = 0.6,
): PlaneImage {
  const m = planeMap(grid);
  const { nx, ny } = m;
  if (plane === "ax") {
    const k = Math.max(0, Math.min(m.nz - 1, index));
    return { rgba: renderSlice(data, labels, grid, k, threshold, mode, alpha), width: nx, height: ny, aspect: planeAspect(grid, "ax") };
  }
  const { width, height } = planeSize(m, plane);
  const out = new Uint8ClampedArray(width * height * 4);
  const effective: ViewMode = mode === "laa" && threshold === null ? "plain" : mode;
  const fixed = Math.max(0, Math.min((plane === "cor" ? ny : nx) - 1, index));
  for (let row = 0; row < height; row++) {
    const k = m.order[row]!;
    for (let u = 0; u < width; u++) {
      const p = plane === "cor" ? k * nx * ny + fixed * nx + flipI(m, u) : k * nx * ny + flipJ(m, u) * nx + fixed;
      const v = data[p]!;
      const c = shade(effective, v, v, isLung(labels[p]!), alpha, threshold);
      const o = (row * width + u) * 4;
      out[o] = c[0];
      out[o + 1] = c[1];
      out[o + 2] = c[2];
      out[o + 3] = 255;
    }
  }
  return { rgba: out, width, height, aspect: planeAspect(grid, plane) };
}

/**
 * 最初に出す位置: 肺のボクセルが最も多い Ax のスライス、Cor の行、Sag の列
 * （縦隔の面を最初に出さない。Sag は片方の肺の中央を通る）。
 */
export function lungRichestPosition(labels: Uint8Array, grid: Grid): Position {
  const [nx, ny, nz] = grid.dims;
  const ci = new Float64Array(nx);
  const cj = new Float64Array(ny);
  const ck = new Float64Array(nz);
  for (let k = 0, p = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, p++) {
        if (!isLung(labels[p]!)) continue;
        ci[i]!++;
        cj[j]!++;
        ck[k]!++;
      }
    }
  }
  const argmax = (a: Float64Array) => a.reduce((best, v, n) => (v > a[best]! ? n : best), 0);
  return { i: argmax(ci), j: argmax(cj), k: argmax(ck) };
}

/** 十字線の色（3 面の交わる位置）と、肺野の境界線の色。 */
export const CROSS_COLOR = "rgb(80,220,255)";
export const ZONE_LINE_COLOR = "rgb(255,255,255)";

/**
 * 画像の上に、3 面の交わる位置（実線）と、Cor・Sag の肺野の境界（点線）を引く。
 * `sx`・`sy` は画像の 1 画素が描く側の何画素にあたるか。
 */
export function drawGuides(
  ctx: CanvasRenderingContext2D,
  m: PlaneMap,
  plane: Plane,
  pos: Position,
  zones: { upperMidMm: number; midLowerMm: number } | null,
  sx: number,
  sy: number,
  width: number,
  height: number,
): void {
  const [x, y] = displayPoint(m, plane, pos);
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = CROSS_COLOR;
  ctx.beginPath();
  ctx.moveTo((x + 0.5) * sx, 0);
  ctx.lineTo((x + 0.5) * sx, height * sy);
  ctx.moveTo(0, (y + 0.5) * sy);
  ctx.lineTo(width * sx, (y + 0.5) * sy);
  ctx.stroke();
  if (zones && plane !== "ax") {
    ctx.strokeStyle = ZONE_LINE_COLOR;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    for (const z of [zones.upperMidMm, zones.midLowerMm]) {
      const r = rowOfZ(m, z) * sy;
      ctx.moveTo(0, r);
      ctx.lineTo(width * sx, r);
    }
    ctx.stroke();
  }
  ctx.restore();
}
