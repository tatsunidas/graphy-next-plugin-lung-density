/** Worker で走る計算（テストでは直接呼ぶ）。渡した配列は結果と一緒に返す。 */
import { type ClassicFlag, extractLungs } from "../core/classic";
import type { Grid } from "../core/grid";
import { computeDensity, type DensityResult, type Threshold } from "../core/indices";
import { bandEnergies, normalizeKernel, type NormFailure } from "../core/kernelNorm";
import type { ZoneBoundaries } from "../core/zones";
import { tracheaAir, type TracheaAir } from "../core/tracheaAir";

export type Task =
  | { type: "classic"; data: Float32Array; grid: Grid }
  | { type: "density"; data: Float32Array; labels: Uint8Array; grid: Grid; threshold: Threshold; zones: ZoneBoundaries | null }
  | { type: "bands"; data: Float32Array; labels: Uint8Array; grid: Grid }
  | { type: "normalize"; data: Float32Array; labels: Uint8Array; grid: Grid; reference: number[]; threshold: Threshold; zones: ZoneBoundaries | null; previewK: number };

/** 正規化の前後の、同じ横断面（確認用）。 */
export interface NormPreview {
  k: number;
  width: number;
  height: number;
  original: Float32Array;
  normalized: Float32Array;
}

export type TaskResult =
  | { type: "classic"; data: Float32Array; ok: true; labels: Uint8Array; thresholdHu: number; flags: ClassicFlag[] }
  | { type: "classic"; data: Float32Array; ok: false; reason: string }
  | { type: "density"; data: Float32Array; labels: Uint8Array; density: DensityResult; tracheaAir: TracheaAir | null }
  | { type: "bands"; data: Float32Array; energies: number[] | null }
  | { type: "normalize"; data: Float32Array; ok: true; density: DensityResult; iterations: number; energiesBefore: number[]; preview: NormPreview }
  | { type: "normalize"; data: Float32Array; ok: false; reason: NormFailure };

export function handle(task: Task, onProgress: (f: number, stage: string) => void): TaskResult {
  if (task.type === "classic") {
    const r = extractLungs(task.data, task.grid, { onProgress });
    return r.ok
      ? { type: "classic", data: task.data, ok: true, labels: r.labels, thresholdHu: r.thresholdHu, flags: r.flags }
      : { type: "classic", data: task.data, ok: false, reason: r.reason };
  }
  if (task.type === "bands") {
    return { type: "bands", data: task.data, energies: bandEnergies(task.data, task.labels, task.grid.dims, (f) => onProgress(f, "bands")) };
  }
  if (task.type === "normalize") {
    const r = normalizeKernel(task.data, task.labels, task.grid.dims, task.reference, { onProgress: (f) => onProgress(0.95 * f, "normalize") });
    if (!r.ok) return { type: "normalize", data: task.data, ok: false, reason: r.reason };
    onProgress(0.96, "density");
    const density = computeDensity(r.data, task.labels, task.grid, task.threshold, task.zones);
    const [nx, ny] = task.grid.dims;
    const from = task.previewK * nx * ny;
    const preview = { k: task.previewK, width: nx, height: ny, original: task.data.slice(from, from + nx * ny), normalized: r.data.slice(from, from + nx * ny) };
    return { type: "normalize", data: task.data, ok: true, density, iterations: r.iterations, energiesBefore: r.energiesBefore, preview };
  }
  onProgress(0.1, "density");
  const density = computeDensity(task.data, task.labels, task.grid, task.threshold, task.zones);
  onProgress(0.8, "trachea");
  return { type: "density", data: task.data, labels: task.labels, density, tracheaAir: tracheaAir(task.data, task.labels, task.grid) };
}

export function transferables(x: object): ArrayBuffer[] {
  const views = Object.values(x).flatMap((v) => (v && typeof v === "object" && !ArrayBuffer.isView(v) && !Array.isArray(v) ? Object.values(v as object) : [v]));
  return [...new Set(views.filter((v): v is Float32Array | Uint8Array => ArrayBuffer.isView(v)).map((v) => v.buffer as ArrayBuffer))];
}
