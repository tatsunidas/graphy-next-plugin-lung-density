/**
 * 3D 表示（VR）: 肺のマスクの内側だけを粗い格子へ縮め、CPU のレイマーチングで描く。
 * 本体の 3D 表示や WebGL に依存しない。表示用で、測定値ではない。
 * 視線・格子は患者座標（LPS, mm）で扱うので、傾いた格子・反転した格子でも向きは変わらない。
 */
import { columnSpacingMm, type Grid, rowSpacingMm, sliceSpacingMm } from "./grid";
import type { Threshold } from "./indices";
import { isLung } from "./labels";
import { LAA_COLOR } from "./render";

/** 粗い格子の最長辺のセル数（これより細かくは縮めない）。 */
export const VR_CELLS = 128;
/** 肺の境界を 1 回横切ったときの光学的厚み（不透明度 = 1 − e^−0.4 ≈ 0.33。手前の殻が見え、中の低吸収域も奥の殻も透ける）。 */
export const SHELL_OPTICAL_DEPTH = 0.4;
/** 低吸収域だけが 5 mm 続く光線の光学的厚みが 1 になる長さ [mm]。 */
export const LAA_PENETRATION_MM = 5;
const SHELL_COLOR = [150, 175, 210] as const;

export interface Vr3d {
  /** 粗い格子（余白 1 セルを含む）の大きさ。 */
  dims: [number, number, number];
  /** 余白を除いたセル数。 */
  inner: [number, number, number];
  /** 粗い格子の index（余白なし）→ LPS mm。row-major 4×4。 */
  toWorld: number[];
  /** LPS mm → 粗い格子の index（余白なし）。 */
  fromWorld: number[];
  /** index の各軸 1 つぶんの長さ [mm]。 */
  cellMm: [number, number, number];
  /** セルに占める肺のボクセルの割合（余白つき）。 */
  occ: Float32Array;
  /** セルに占める低吸収域のボクセルの割合（余白つき）。 */
  laa: Float32Array;
  /** 肺の占有率の勾配の大きさ [1/mm]（余白つき）。肺の境界で大きい。 */
  edge: Float32Array;
  /** 1 セルに入る元のボクセル数。 */
  blockVoxels: number;
  center: [number, number, number];
  radiusMm: number;
}

function invert4(m: number[]): number[] {
  const a = [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
  const det = a[0]! * (a[4]! * a[8]! - a[5]! * a[7]!) - a[1]! * (a[3]! * a[8]! - a[5]! * a[6]!) + a[2]! * (a[3]! * a[7]! - a[4]! * a[6]!);
  if (Math.abs(det) < 1e-12) throw new Error("singular-grid");
  const c = [
    a[4]! * a[8]! - a[5]! * a[7]!, a[2]! * a[7]! - a[1]! * a[8]!, a[1]! * a[5]! - a[2]! * a[4]!,
    a[5]! * a[6]! - a[3]! * a[8]!, a[0]! * a[8]! - a[2]! * a[6]!, a[2]! * a[3]! - a[0]! * a[5]!,
    a[3]! * a[7]! - a[4]! * a[6]!, a[1]! * a[6]! - a[0]! * a[7]!, a[0]! * a[4]! - a[1]! * a[3]!,
  ].map((v) => v / det);
  const t = [m[3]!, m[7]!, m[11]!];
  return [
    c[0]!, c[1]!, c[2]!, -(c[0]! * t[0]! + c[1]! * t[1]! + c[2]! * t[2]!),
    c[3]!, c[4]!, c[5]!, -(c[3]! * t[0]! + c[4]! * t[1]! + c[5]! * t[2]!),
    c[6]!, c[7]!, c[8]!, -(c[6]! * t[0]! + c[7]! * t[1]! + c[8]! * t[2]!),
    0, 0, 0, 1,
  ];
}

/** 肺が無ければ null。 */
export function buildVr3d(data: Float32Array, labels: Uint8Array, grid: Grid, threshold: Threshold): Vr3d | null {
  const [nx, ny, nz] = grid.dims;
  if (data.length !== labels.length || data.length !== nx * ny * nz) throw new Error("size-mismatch");
  const lo = [nx, ny, nz];
  const hi = [-1, -1, -1];
  for (let k = 0, p = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, p++) {
    if (!isLung(labels[p]!)) continue;
    if (i < lo[0]!) lo[0] = i;
    if (i > hi[0]!) hi[0] = i;
    if (j < lo[1]!) lo[1] = j;
    if (j > hi[1]!) hi[1] = j;
    if (k < lo[2]!) lo[2] = k;
    if (k > hi[2]!) hi[2] = k;
  }
  if (hi[0]! < 0) return null;
  const sp = [columnSpacingMm(grid), rowSpacingMm(grid), sliceSpacingMm(grid)];
  const n = [hi[0]! - lo[0]! + 1, hi[1]! - lo[1]! + 1, hi[2]! - lo[2]! + 1];
  const longest = Math.max(n[0]! * sp[0]!, n[1]! * sp[1]!, n[2]! * sp[2]!);
  const f = sp.map((s) => Math.max(1, Math.round(longest / VR_CELLS / s)));
  const inner = [Math.ceil(n[0]! / f[0]!), Math.ceil(n[1]! / f[1]!), Math.ceil(n[2]! / f[2]!)] as [number, number, number];
  const dims = [inner[0] + 2, inner[1] + 2, inner[2] + 2] as [number, number, number];
  const count = new Float32Array(dims[0] * dims[1] * dims[2]);
  const lowCount = new Float32Array(count.length);
  const inclusive = threshold.operator === "<=";
  for (let k = lo[2]!; k <= hi[2]!; k++) {
    const ck = Math.floor((k - lo[2]!) / f[2]!) + 1;
    for (let j = lo[1]!; j <= hi[1]!; j++) {
      const cj = Math.floor((j - lo[1]!) / f[1]!) + 1;
      let p = (k * ny + j) * nx + lo[0]!;
      for (let i = lo[0]!; i <= hi[0]!; i++, p++) {
        if (!isLung(labels[p]!)) continue;
        const q = (ck * dims[1] + cj) * dims[0] + Math.floor((i - lo[0]!) / f[0]!) + 1;
        count[q]! += 1;
        const v = data[p]!;
        if (Number.isFinite(v) && (v < threshold.hu || (inclusive && v === threshold.hu))) lowCount[q]! += 1;
      }
    }
  }
  const blockVoxels = f[0]! * f[1]! * f[2]!;
  const occ = count.map((c) => c / blockVoxels);
  const laa = lowCount.map((c) => c / blockVoxels);
  // 粗い格子の index（余白なし）→ 元の index: lo + f·c + (f−1)/2（セルの中心）
  const m = grid.indexToWorld;
  const toWorld = [
    m[0]! * f[0]!, m[1]! * f[1]!, m[2]! * f[2]!, m[0]! * (lo[0]! + (f[0]! - 1) / 2) + m[1]! * (lo[1]! + (f[1]! - 1) / 2) + m[2]! * (lo[2]! + (f[2]! - 1) / 2) + m[3]!,
    m[4]! * f[0]!, m[5]! * f[1]!, m[6]! * f[2]!, m[4]! * (lo[0]! + (f[0]! - 1) / 2) + m[5]! * (lo[1]! + (f[1]! - 1) / 2) + m[6]! * (lo[2]! + (f[2]! - 1) / 2) + m[7]!,
    m[8]! * f[0]!, m[9]! * f[1]!, m[10]! * f[2]!, m[8]! * (lo[0]! + (f[0]! - 1) / 2) + m[9]! * (lo[1]! + (f[1]! - 1) / 2) + m[10]! * (lo[2]! + (f[2]! - 1) / 2) + m[11]!,
    0, 0, 0, 1,
  ];
  const cellMm = [sp[0]! * f[0]!, sp[1]! * f[1]!, sp[2]! * f[2]!] as [number, number, number];
  const edge = new Float32Array(occ.length);
  const at = (a: number, b: number, c: number) => (c * dims[1] + b) * dims[0] + a;
  const cl = (v: number, m: number) => Math.min(m - 1, Math.max(0, v));
  const g = (a: number, b: number, c: number) => occ[at(cl(a, dims[0]), cl(b, dims[1]), cl(c, dims[2]))]!;
  // 余白のセルも含めて勾配を出す（外接箱の端の殻が薄くならないように、範囲外は端の値で代用）
  for (let c = 0; c < dims[2]; c++) for (let b = 0; b < dims[1]; b++) for (let a = 0; a < dims[0]; a++) {
    edge[at(a, b, c)] = Math.hypot((g(a + 1, b, c) - g(a - 1, b, c)) / (2 * cellMm[0]), (g(a, b + 1, c) - g(a, b - 1, c)) / (2 * cellMm[1]), (g(a, b, c + 1) - g(a, b, c - 1)) / (2 * cellMm[2]));
  }
  // 外接箱の中心と半径（LPS mm）
  const mid = [(inner[0] - 1) / 2, (inner[1] - 1) / 2, (inner[2] - 1) / 2];
  const center = [0, 1, 2].map((r) => toWorld[r * 4]! * mid[0]! + toWorld[r * 4 + 1]! * mid[1]! + toWorld[r * 4 + 2]! * mid[2]! + toWorld[r * 4 + 3]!) as [number, number, number];
  const half = [inner[0] * cellMm[0], inner[1] * cellMm[1], inner[2] * cellMm[2]];
  return { dims, inner, toWorld, fromWorld: invert4(toWorld), cellMm, occ, laa, edge, blockVoxels, center, radiusMm: Math.hypot(half[0]!, half[1]!, half[2]!) / 2 };
}

export interface View3d {
  /** 患者の長軸まわりの回転 [rad]。0 = 前から見る、π = 後ろから。 */
  yaw: number;
  /** 見下ろす角 [rad]。0 = 水平、π/2 = 頭側から。 */
  pitch: number;
}

export const VIEW_PRESETS = {
  front: { yaw: 0, pitch: 0 },
  back: { yaw: Math.PI, pitch: 0 },
  right: { yaw: -Math.PI / 2, pitch: 0 },
  left: { yaw: Math.PI / 2, pitch: 0 },
  top: { yaw: 0, pitch: Math.PI / 2 },
} as const satisfies Record<string, View3d>;

/** 画面の右・上・奥向きの単位ベクトル（LPS）。前から見ると 右 = +x（患者の左）、上 = +z、奥 = +y（後ろ）。 */
export function viewBasis(v: View3d): { r: [number, number, number]; u: [number, number, number]; d: [number, number, number] } {
  const [sy, cy, sp, cp] = [Math.sin(v.yaw), Math.cos(v.yaw), Math.sin(v.pitch), Math.cos(v.pitch)];
  const r: [number, number, number] = [cy, sy, 0];
  const d0: [number, number, number] = [-sy, cy, 0];
  return {
    r,
    u: [d0[0] * sp, d0[1] * sp, cp],
    d: [d0[0] * cp, d0[1] * cp, -sp],
  };
}

export interface Vr3dOptions {
  shell: boolean;
}

/** 正射影。背景は黒で不透明な RGBA（width × height）を返す。 */
export function renderVr3d(vol: Vr3d, view: View3d, width: number, height: number, opts: Vr3dOptions = { shell: true }): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let q = 3; q < out.length; q += 4) out[q] = 255;
  const { r, u, d } = viewBasis(view);
  const R = vol.radiusMm;
  const span = 2 * R * 1.05;
  const F = vol.fromWorld;
  const [nx, ny, nz] = vol.dims;
  const ds = Math.min(...vol.cellMm) * 0.7;
  const lin = (v: number[]) => [F[0]! * v[0]! + F[1]! * v[1]! + F[2]! * v[2]!, F[4]! * v[0]! + F[5]! * v[1]! + F[6]! * v[2]!, F[8]! * v[0]! + F[9]! * v[1]! + F[10]! * v[2]!];
  const dI = lin(d); // 1 mm 進んだときの index の変化
  const rI = lin(r);
  const uI = lin(u);
  const c = vol.center;
  const cI = [F[0]! * c[0] + F[1]! * c[1] + F[2]! * c[2] + F[3]!, F[4]! * c[0] + F[5]! * c[1] + F[6]! * c[2] + F[7]!, F[8]! * c[0] + F[9]! * c[1] + F[10]! * c[2] + F[11]!];
  // 余白つきの格子へ（index + 1）。有効範囲は [0, dims−1)
  const lowB = [0, 0, 0];
  const highB = [nx - 1 - 1e-4, ny - 1 - 1e-4, nz - 1 - 1e-4];
  const { occ: _occ, laa, edge } = vol;
  void _occ;
  const sx = nx;
  const sxy = nx * ny;
  const [lr, lg, lb] = LAA_COLOR;
  const lamL = 1 / LAA_PENETRATION_MM;
  for (let py = 0; py < height; py++) {
    const sv = (0.5 - (py + 0.5) / height) * span;
    for (let px = 0; px < width; px++) {
      const sh = ((px + 0.5) / width - 0.5) * span;
      // 光線: index 座標で o + t·dI（t は mm、−R〜R）。余白 +1 を足す
      const o = [cI[0]! + rI[0]! * sh + uI[0]! * sv + 1, cI[1]! + rI[1]! * sh + uI[1]! * sv + 1, cI[2]! + rI[2]! * sh + uI[2]! * sv + 1];
      let t0 = -R;
      let t1 = R;
      let miss = false;
      for (let a = 0; a < 3; a++) {
        if (Math.abs(dI[a]!) < 1e-12) {
          if (o[a]! < lowB[a]! || o[a]! > highB[a]!) miss = true;
        } else {
          const ta = (lowB[a]! - o[a]!) / dI[a]!;
          const tb = (highB[a]! - o[a]!) / dI[a]!;
          t0 = Math.max(t0, Math.min(ta, tb));
          t1 = Math.min(t1, Math.max(ta, tb));
        }
      }
      if (miss || t1 <= t0) continue;
      let tr = 0;
      let tg = 0;
      let tbl = 0;
      let trans = 1;
      for (let t = t0 + ds / 2; t < t1; t += ds) {
        const x = o[0]! + dI[0]! * t;
        const y = o[1]! + dI[1]! * t;
        const z = o[2]! + dI[2]! * t;
        const ix = Math.floor(x);
        const iy = Math.floor(y);
        const iz = Math.floor(z);
        const fx = x - ix;
        const fy = y - iy;
        const fz = z - iz;
        const p0 = iz * sxy + iy * sx + ix;
        const w000 = (1 - fx) * (1 - fy) * (1 - fz);
        const w100 = fx * (1 - fy) * (1 - fz);
        const w010 = (1 - fx) * fy * (1 - fz);
        const w110 = fx * fy * (1 - fz);
        const w001 = (1 - fx) * (1 - fy) * fz;
        const w101 = fx * (1 - fy) * fz;
        const w011 = (1 - fx) * fy * fz;
        const w111 = fx * fy * fz;
        const lv = laa[p0]! * w000 + laa[p0 + 1]! * w100 + laa[p0 + sx]! * w010 + laa[p0 + sx + 1]! * w110 + laa[p0 + sxy]! * w001 + laa[p0 + sxy + 1]! * w101 + laa[p0 + sxy + sx]! * w011 + laa[p0 + sxy + sx + 1]! * w111;
        let ev = 0;
        if (opts.shell) ev = edge[p0]! * w000 + edge[p0 + 1]! * w100 + edge[p0 + sx]! * w010 + edge[p0 + sx + 1]! * w110 + edge[p0 + sxy]! * w001 + edge[p0 + sxy + 1]! * w101 + edge[p0 + sxy + sx]! * w011 + edge[p0 + sxy + sx + 1]! * w111;
        const aS = opts.shell ? 1 - Math.exp(-SHELL_OPTICAL_DEPTH * ev * ds) : 0;
        const aL = 1 - Math.exp(-lv * ds * lamL);
        const a = 1 - (1 - aS) * (1 - aL);
        if (a < 1e-4) continue;
        const shade = 1 - 0.5 * ((t + R) / (2 * R));
        // 殻（灰青、奥ほど暗い）と低吸収域（黄）を同じ位置の 2 層として合成する
        const cr = (aS * SHELL_COLOR[0] * shade + (1 - aS) * aL * lr) / a;
        const cg = (aS * SHELL_COLOR[1] * shade + (1 - aS) * aL * lg) / a;
        const cb = (aS * SHELL_COLOR[2] * shade + (1 - aS) * aL * lb) / a;
        tr += trans * a * cr;
        tg += trans * a * cg;
        tbl += trans * a * cb;
        trans *= 1 - a;
        if (trans < 0.02) break;
      }
      const q = (py * width + px) * 4;
      out[q] = tr;
      out[q + 1] = tg;
      out[q + 2] = tbl;
    }
  }
  return out;
}
