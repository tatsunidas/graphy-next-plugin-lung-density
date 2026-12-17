/**
 * 肺の MIP（最大値投影）。肺のマスクの内側のボクセルだけを、前後（冠状断）または左右（矢状断）に投影し、
 * 線ごとの CT 値の最大と最小を残す。表示は「頭が上、患者の右が画像の左（冠状断）、前が画像の左（矢状断）」。
 * 色に使う量は最小の CT 値（最も空気に近い所）、下地の濃淡は最大の CT 値（血管が見える）。診断の量ではない。
 */
import { columnSpacingMm, type Grid, rowSpacingMm, sliceSpacingMm, slicesCranialFirst } from "./grid";
import { isLung, LEFT_LABELS, RIGHT_LABELS } from "./labels";

export interface Projection {
  width: number;
  height: number;
  /** 線上の CT 値の最大・最小。`has` が 0 の画素（肺の外）は使わない。 */
  max: Float32Array;
  min: Float32Array;
  has: Uint8Array;
  /** 1 画素の縦の実寸 ÷ 横の実寸（表示の縦横比）。 */
  aspect: number;
}

export interface Mips {
  /** 両肺の冠状断。 */
  cor: Projection;
  /** 右肺・左肺それぞれの矢状断。 */
  sagR: Projection;
  sagL: Projection;
  /** ボリュームのスライス k → 画像の行（頭が 0）。MIP の上に Ax の高さの線を引くのに使う。 */
  rowOfK: Int32Array;
}

const empty = (width: number, height: number, aspect: number): Projection => ({
  width,
  height,
  max: new Float32Array(width * height).fill(-Infinity),
  min: new Float32Array(width * height).fill(Infinity),
  has: new Uint8Array(width * height),
  aspect,
});

export function computeMips(data: Float32Array, labels: Uint8Array, grid: Grid): Mips {
  const [nx, ny, nz] = grid.dims;
  if (data.length !== nx * ny * nz || labels.length !== data.length) throw new Error("size-mismatch");
  const m = grid.indexToWorld;
  const order = slicesCranialFirst(grid);
  const rowOfK = new Int32Array(nz);
  order.forEach((k, row) => (rowOfK[k] = row));
  // 列の向き: 冠状断は患者の右が左（x が増える向きに並べる）、矢状断は前が左（y が増える＝後ろへ向かう向きに並べる）
  const colU = (i: number) => (m[0]! < 0 ? nx - 1 - i : i);
  const rowU = (j: number) => (m[5]! < 0 ? ny - 1 - j : j);
  const sliceMm = sliceSpacingMm(grid);
  const cor = empty(nx, nz, sliceMm / columnSpacingMm(grid));
  const sagR = empty(ny, nz, sliceMm / rowSpacingMm(grid));
  const sagL = empty(ny, nz, sliceMm / rowSpacingMm(grid));
  const right = new Uint8Array(256);
  const left = new Uint8Array(256);
  for (const v of RIGHT_LABELS) right[v] = 1;
  for (const v of LEFT_LABELS) left[v] = 1;
  const put = (pr: Projection, u: number, row: number, v: number) => {
    const q = row * pr.width + u;
    pr.has[q] = 1;
    if (v > pr.max[q]!) pr.max[q] = v;
    if (v < pr.min[q]!) pr.min[q] = v;
  };
  for (let k = 0, p = 0; k < nz; k++) {
    const row = rowOfK[k]!;
    for (let j = 0; j < ny; j++) {
      const uj = rowU(j);
      for (let i = 0; i < nx; i++, p++) {
        const label = labels[p]!;
        if (!isLung(label)) continue;
        const v = data[p]!;
        if (!Number.isFinite(v)) continue;
        put(cor, colU(i), row, v);
        put(right[label] ? sagR : sagL, uj, row, v);
      }
    }
  }
  return { cor, sagR, sagL, rowOfK };
}

/** 肺のボクセルが最も多いスライス（最初に出す画像を、肺の入った断面にする）。 */
export function lungRichestSlice(labels: Uint8Array, grid: Grid): number {
  const [nx, ny, nz] = grid.dims;
  let best = 0;
  let bestCount = -1;
  for (let k = 0; k < nz; k++) {
    let n = 0;
    for (let p = k * nx * ny, end = p + nx * ny; p < end; p++) if (isLung(labels[p]!)) n++;
    if (n > bestCount) {
      bestCount = n;
      best = k;
    }
  }
  return best;
}
