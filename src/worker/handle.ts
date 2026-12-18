/** Worker で走る計算（テストでは直接呼ぶ）。渡した配列は結果と一緒に返す。 */
import { type ClassicFlag, extractLungs } from "../core/classic";
import type { Grid } from "../core/grid";
import { computeDensity, type DensityResult, type Threshold } from "../core/indices";
import { computeMips, type Mips } from "../core/mip";
import type { ZoneBounds } from "../core/zones";
import { tracheaAir, type TracheaAir } from "../core/tracheaAir";

export type Task =
  | { type: "classic"; data: Float32Array; grid: Grid }
  | { type: "density"; data: Float32Array; labels: Uint8Array; grid: Grid; threshold: Threshold; bounds: ZoneBounds | null };

export type TaskResult =
  | { type: "classic"; data: Float32Array; ok: true; labels: Uint8Array; thresholdHu: number; flags: ClassicFlag[] }
  | { type: "classic"; data: Float32Array; ok: false; reason: string }
  | { type: "density"; data: Float32Array; labels: Uint8Array; density: DensityResult; mips: Mips; tracheaAir: TracheaAir | null };

export function handle(task: Task, onProgress: (f: number, stage: string) => void): TaskResult {
  if (task.type === "classic") {
    const r = extractLungs(task.data, task.grid, { onProgress });
    return r.ok
      ? { type: "classic", data: task.data, ok: true, labels: r.labels, thresholdHu: r.thresholdHu, flags: r.flags }
      : { type: "classic", data: task.data, ok: false, reason: r.reason };
  }
  onProgress(0.1, "density");
  const density = computeDensity(task.data, task.labels, task.grid, task.threshold, task.bounds);
  onProgress(0.6, "mip");
  const mips = computeMips(task.data, task.labels, task.grid);
  onProgress(0.8, "trachea");
  return { type: "density", data: task.data, labels: task.labels, density, mips, tracheaAir: tracheaAir(task.data, task.labels, task.grid) };
}

export function transferables(x: object): ArrayBuffer[] {
  return Object.values(x).filter((v): v is Float32Array | Uint8Array => ArrayBuffer.isView(v)).map((v) => v.buffer as ArrayBuffer);
}
