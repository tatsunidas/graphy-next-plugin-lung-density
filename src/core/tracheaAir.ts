/**
 * 気管内空気の CT 値（装置の状態の目安。値の補正はしない）。
 * 分岐部の直上に直径 1 cm の球を置く（Zach JA ら, Invest Radiol 2012;47:596 の方法）。
 * 分岐部の高さは、気管のラベルの下側で 2 本に分かれ始める所。分かれなければラベルの下端。
 * （分割モデルの気管は主気管支の根元まで含むことがあるので、下端をそのまま使わない。）
 */
import { type Grid, pixelAreaMm2, sliceSpacingMm, slicesCranialFirst, world } from "./grid";
import { L } from "./labels";

const RADIUS_MM = 5;

export interface TracheaAir {
  meanHu: number;
  sdHu: number;
  voxels: number;
  centerLps: [number, number, number];
}

/** この面積に満たない塊は、分かれた枝とは数えない。 */
const MIN_BRANCH_MM2 = 30;
/** 2 本に分かれた状態がこの長さ続けば、分岐とする。 */
const MIN_SPLIT_MM = 6;

/** 1 断面の気管ラベルのうち、MIN_BRANCH_MM2 以上の塊の数。 */
function branches(labels: Uint8Array, nx: number, ny: number, k: number, minPixels: number): number {
  const off = k * nx * ny;
  const seen = new Set<number>();
  let count = 0;
  for (let s = 0; s < nx * ny; s++) {
    if (labels[off + s] !== L.TRACHEA || seen.has(s)) continue;
    const stack = [s];
    seen.add(s);
    let n = 0;
    while (stack.length) {
      const p = stack.pop()!;
      n++;
      const i = p % nx;
      for (const q of [i > 0 ? p - 1 : -1, i < nx - 1 ? p + 1 : -1, p - nx, p + nx]) {
        if (q >= 0 && q < nx * ny && labels[off + q] === L.TRACHEA && !seen.has(q)) {
          seen.add(q);
          stack.push(q);
        }
      }
    }
    if (n >= minPixels) count++;
  }
  return count;
}

/** 分岐部の直上のスライス。気管が無ければ null。 */
export function carinaSlice(labels: Uint8Array, grid: Grid): number | null {
  const [nx, ny] = grid.dims;
  const withTrachea = slicesCranialFirst(grid).filter((k) => {
    for (let p = k * nx * ny; p < (k + 1) * nx * ny; p++) if (labels[p] === L.TRACHEA) return true;
    return false;
  });
  if (!withTrachea.length) return null;
  const minPixels = Math.max(1, Math.round(MIN_BRANCH_MM2 / pixelAreaMm2(grid)));
  const need = Math.max(2, Math.round(MIN_SPLIT_MM / sliceSpacingMm(grid)));
  let run = 0;
  // 下半分で、2 本以上に分かれた状態が続き始める所を上から探す（上端の喉頭は見ない）
  for (let n = Math.floor(withTrachea.length / 2); n < withTrachea.length; n++) {
    run = branches(labels, nx, ny, withTrachea[n]!, minPixels) >= 2 ? run + 1 : 0;
    if (run === need) return withTrachea[Math.max(0, n - need)]!;
  }
  return withTrachea[withTrachea.length - 1]!;
}

export function tracheaAir(data: Float32Array, labels: Uint8Array, grid: Grid): TracheaAir | null {
  const [nx, ny, nz] = grid.dims;
  const carina = carinaSlice(labels, grid);
  if (carina === null) return null;
  const centerZ = world(grid, 2, (nx - 1) / 2, (ny - 1) / 2, carina) + 2 * RADIUS_MM;
  const sum = [0, 0, 0];
  let n = 0;
  for (let k = 0, p = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, p++) {
        if (labels[p] !== L.TRACHEA || Math.abs(world(grid, 2, i, j, k) - centerZ) > RADIUS_MM) continue;
        for (let a = 0; a < 3; a++) sum[a]! += world(grid, a as 0 | 1 | 2, i, j, k);
        n++;
      }
  if (!n) return null;
  const c = sum.map((s) => s / n) as [number, number, number];
  let count = 0;
  let total = 0;
  let square = 0;
  for (let k = 0, p = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, p++) {
        if (labels[p] !== L.TRACHEA) continue;
        const d = Math.hypot(world(grid, 0, i, j, k) - c[0], world(grid, 1, i, j, k) - c[1], world(grid, 2, i, j, k) - c[2]);
        if (d > RADIUS_MM) continue;
        count++;
        total += data[p]!;
        square += data[p]! ** 2;
      }
  if (!count) return null;
  const mean = total / count;
  return { meanHu: mean, sdHu: Math.sqrt(Math.max(0, square / count - mean * mean)), voxels: count, centerLps: c };
}
