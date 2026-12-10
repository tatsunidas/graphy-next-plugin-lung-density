/**
 * 気管内空気の CT 値（装置の状態の目安。値の補正はしない）。
 * 分岐部の直上に直径 1 cm の球を置く（Zach JA ら, Invest Radiol 2012;47:596 の方法）。
 * 分岐部の高さは、気管のラベルの下端とする。
 */
import { type Grid, world } from "./grid";
import { L } from "./labels";

const RADIUS_MM = 5;

export interface TracheaAir {
  meanHu: number;
  sdHu: number;
  voxels: number;
  centerLps: [number, number, number];
}

export function tracheaAir(data: Float32Array, labels: Uint8Array, grid: Grid): TracheaAir | null {
  const [nx, ny, nz] = grid.dims;
  let bottom = Infinity;
  for (let k = 0, p = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, p++) if (labels[p] === L.TRACHEA) bottom = Math.min(bottom, world(grid, 2, i, j, k));
  if (!Number.isFinite(bottom)) return null;
  const centerZ = bottom + 2 * RADIUS_MM;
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

/** 分岐部の高さ（気管のラベルの下端の z）に最も近いスライス。気管が無ければ null。 */
export function carinaSlice(labels: Uint8Array, grid: Grid): number | null {
  const [nx, ny, nz] = grid.dims;
  let best: { z: number; k: number } | null = null;
  for (let k = 0, p = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, p++) {
        if (labels[p] !== L.TRACHEA) continue;
        const z = world(grid, 2, i, j, k);
        if (!best || z < best.z) best = { z, k };
      }
  return best ? best.k : null;
}
