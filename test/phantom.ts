/**
 * 合成の胸部ファントム（患者情報なし）。座標は LPS mm（+x が患者の左、+z が頭）。
 * 右肺を大きくして、左右の取り違えが数値で分かるようにする。
 */
import type { Grid } from "../src/core/grid";

export const AIR_OUT = -1000;
export const TISSUE = 40;
export const LUNG = -850;
export const TRACHEA_AIR = -990;

export interface PhantomOptions {
  /** 両肺を前方の空気の橋でつなぐ。 */
  bridge?: boolean;
  /** 胃の空気（分岐部より下）と食道の空気（分岐部の高さ）を入れる。 */
  gas?: boolean;
  /** 肺を作らない。 */
  noLung?: boolean;
  /** 肺尖より上で、気管の後ろを並んで走る空気の管（食道の空気）を入れる。上端で気管とつながる。 */
  apexGas?: boolean;
  /** 列の向きを患者の右向きにする（IOP の行方向を反転）。 */
  flipX?: boolean;
}

export function phantom(o: PhantomOptions = {}): { data: Float32Array; grid: Grid; truth: { right: number; left: number } } {
  const dims: [number, number, number] = [160, 128, 120];
  const [sx, sy, sz] = [2, 2, 2.5];
  const origin = [o.flipX ? 159 : -159, -127, -148.75];
  const dx = o.flipX ? -sx : sx;
  const grid: Grid = { dims, indexToWorld: [dx, 0, 0, origin[0]!, 0, sy, 0, origin[1]!, 0, 0, sz, origin[2]!, 0, 0, 0, 1] };
  const data = new Float32Array(dims[0] * dims[1] * dims[2]);
  const truth = { right: 0, left: 0 };
  const ell = (x: number, y: number, z: number, c: number[], r: number[]) =>
    ((x - c[0]!) / r[0]!) ** 2 + ((y - c[1]!) / r[1]!) ** 2 + ((z - c[2]!) / r[2]!) ** 2 <= 1;
  for (let k = 0, p = 0; k < dims[2]; k++) {
    for (let j = 0; j < dims[1]; j++) {
      for (let i = 0; i < dims[0]; i++, p++) {
        const x = origin[0]! + i * dx;
        const y = origin[1]! + j * sy;
        const z = origin[2]! + k * sz;
        let v = (x / 150) ** 2 + (y / 112) ** 2 <= 1 ? TISSUE : AIR_OUT;
        if (!o.noLung) {
          if (ell(x, y, z, [-85, 0, -5], [55, 70, 110])) {
            v = LUNG;
            truth.right++;
          } else if (ell(x, y, z, [82, 0, -5], [47, 65, 105])) {
            v = LUNG;
            truth.left++;
          }
        }
        if (z >= 40 && x * x + y * y <= 81) v = TRACHEA_AIR;
        if (z < 40 && z >= 20) {
          const off = (22 * (40 - z)) / 20;
          if (Math.min((x - off) ** 2, (x + off) ** 2) + y * y <= 49) v = TRACHEA_AIR;
        }
        if (o.apexGas) {
          if (z >= 112 && z <= 140 && x * x + (y - 16) ** 2 <= 25) v = -950;
          if (z >= 136 && z <= 140 && Math.abs(x) <= 3 && y >= 0 && y <= 16) v = -950;
        }
        if (o.bridge && y >= -14 && y <= -10 && Math.abs(x) <= 60 && z >= -40 && z <= -10) v = LUNG;
        if (o.gas) {
          if (ell(x, y, z, [30, -60, -125], [30, 25, 20])) v = -950;
          if (z >= 0 && z <= 70 && (x - 4) ** 2 + (y - 30) ** 2 <= 20) v = -900;
        }
        data[p] = v;
      }
    }
  }
  return { data, grid, truth };
}
