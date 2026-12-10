/** ボクセル格子と患者座標（LPS, mm）の対応。 */
export interface Grid {
  /** [nx, ny, nz]。 */
  dims: [number, number, number];
  /** index (i,j,k,1) → LPS mm。row-major 4×4。 */
  indexToWorld: number[];
}

export const voxelCount = (g: Grid): number => g.dims[0] * g.dims[1] * g.dims[2];

/** 1 ボクセルの体積 [mm³]（3×3 の行列式の絶対値。傾いた格子でも正しい）。 */
export function voxelVolumeMm3(g: Grid): number {
  const m = g.indexToWorld;
  return Math.abs(
    m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) -
      m[1]! * (m[4]! * m[10]! - m[6]! * m[8]!) +
      m[2]! * (m[4]! * m[9]! - m[5]! * m[8]!),
  );
}

/** index → LPS の指定の軸（0=x 左が正、1=y 後が正、2=z 頭が正）。 */
export function world(g: Grid, axis: 0 | 1 | 2, i: number, j: number, k: number): number {
  const m = g.indexToWorld;
  const r = axis * 4;
  return m[r]! * i + m[r + 1]! * j + m[r + 2]! * k + m[r + 3]!;
}

/** スライス内の画素の大きさ [mm²]。 */
export function pixelAreaMm2(g: Grid): number {
  const m = g.indexToWorld;
  const u = [m[0]!, m[4]!, m[8]!];
  const v = [m[1]!, m[5]!, m[9]!];
  return Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!);
}

export const columnSpacingMm = (g: Grid): number => Math.hypot(g.indexToWorld[0]!, g.indexToWorld[4]!, g.indexToWorld[8]!);
export const rowSpacingMm = (g: Grid): number => Math.hypot(g.indexToWorld[1]!, g.indexToWorld[5]!, g.indexToWorld[9]!);
export const sliceSpacingMm = (g: Grid): number => voxelVolumeMm3(g) / pixelAreaMm2(g);

/** 横断像の格子か（断面の法線の最大の成分が頭尾方向）。 */
export function isAxial(g: Grid): boolean {
  const m = g.indexToWorld;
  const n = [
    m[4]! * m[9]! - m[8]! * m[5]!,
    m[8]! * m[1]! - m[0]! * m[9]!,
    m[0]! * m[5]! - m[4]! * m[1]!,
  ].map(Math.abs);
  return n[2]! >= n[0]! && n[2]! >= n[1]!;
}

/** スライス k を、頭側（z が大きい）から順に並べた配列。 */
export function slicesCranialFirst(g: Grid): number[] {
  const [nx, ny, nz] = g.dims;
  const z = (k: number) => world(g, 2, (nx - 1) / 2, (ny - 1) / 2, k);
  return Array.from({ length: nz }, (_, k) => k).sort((a, b) => z(b) - z(a));
}
