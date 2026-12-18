import { describe, expect, it } from "vitest";
import type { Grid } from "../src/core/grid";
import { L } from "../src/core/labels";
import { lungExtentSlices, zoneBounds } from "../src/core/zones";

// 8×8×20 の格子。z = 2k [mm]（k が増えると頭側）
const grid: Grid = { dims: [8, 8, 20], indexToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] };
const slice = (k: number) => k * 64;

function volume(rightK: [number, number], leftK: [number, number], trachea?: [number, number]) {
  const labels = new Uint8Array(8 * 8 * 20);
  for (let k = rightK[0]; k <= rightK[1]; k++) for (let p = 0; p < 4; p++) labels[slice(k) + p] = L.RIGHT;
  for (let k = leftK[0]; k <= leftK[1]; k++) for (let p = 4; p < 8; p++) labels[slice(k) + p] = L.LEFT;
  if (trachea) for (let k = trachea[0]; k <= trachea[1]; k++) labels[slice(k) + 8 * 3 + 3] = L.TRACHEA;
  return labels;
}

describe("肺の上端・下端", () => {
  it("上端は左右の高い方、下端は左右の低い方", () => {
    const labels = volume([2, 15], [4, 18]);
    expect(lungExtentSlices(labels, grid)).toEqual({ top: 18, bottom: 2 });
  });
  it("肺が無ければ null", () => {
    expect(lungExtentSlices(new Uint8Array(8 * 8 * 20), grid)).toBeNull();
  });
});

describe("zoneBounds", () => {
  it("気管があり上端 > 分岐部 > 下端なら、スライスと z を返す", () => {
    const labels = volume([2, 15], [4, 18], [10, 19]);
    const b = zoneBounds(labels, grid)!;
    expect(b.slices.top).toBe(18);
    expect(b.slices.bottom).toBe(2);
    expect(b.z.top).toBe(36);
    expect(b.z.bottom).toBe(4);
    expect(b.z.top > b.z.carina && b.z.carina > b.z.bottom).toBe(true);
  });
  it("気管が無ければ null", () => {
    expect(zoneBounds(volume([2, 15], [4, 18]), grid)).toBeNull();
  });
  it("分岐部が肺の範囲の外なら null（不自然な目印は使わない）", () => {
    expect(zoneBounds(volume([6, 15], [6, 15], [0, 3]), grid)).toBeNull();
  });
});
