import { describe, expect, it } from "vitest";
import type { Grid } from "../src/core/grid";
import { L } from "../src/core/labels";
import { FUSION_STOPS, GAS_STOPS, gasFraction, interpolate, renderSlice, shade } from "../src/core/render";

const grid: Grid = { dims: [4, 3, 5], indexToWorld: [1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1] };
const at = (i: number, j: number, k: number) => (k * 3 + j) * 4 + i;

describe("色と Gas Fraction", () => {
  it("Gas Fraction = HU ÷ −1000。丸めない", () => {
    expect(gasFraction(-850)).toBe(0.85);
    expect(gasFraction(-1000)).toBe(1);
    expect(gasFraction(40)).toBeCloseTo(-0.04, 12);
  });

  it("色の表: 端と中間、範囲の外は端の色", () => {
    expect(interpolate(FUSION_STOPS, -1200)).toEqual([253, 231, 37]);
    expect(interpolate(FUSION_STOPS, -700)).toEqual([68, 1, 84]);
    expect(interpolate(FUSION_STOPS, 100)).toEqual([68, 1, 84]);
    expect(interpolate(GAS_STOPS, 1.2)).toEqual([247, 251, 255]);
    expect(interpolate(GAS_STOPS, 0.7)).toEqual([8, 48, 107]);
    expect(interpolate(GAS_STOPS, 0.75)[0]).toBeCloseTo((8 + 33) / 2, 6);
  });

  it("各モード: 原画は肺の外も中も同じ濃淡、低吸収域は 1 色、肺の外は色を付けない", () => {
    const th = { hu: -950, operator: "<" as const };
    expect(shade("plain", -900, -900, true, 0.6, th)).toEqual(shade("plain", -900, -900, false, 0.6, th));
    expect(shade("laa", -960, -960, true, 0.6, th)).toEqual([255, 190, 0]);
    expect(shade("laa", -940, -940, true, 0.6, th)).not.toEqual([255, 190, 0]);
    expect(shade("laa", -960, -960, false, 0.6, th)).not.toEqual([255, 190, 0]);
    expect(shade("fusion", -1000, -1000, true, 1, th)).toEqual([253, 231, 37]);
    expect(shade("gas", -1000, -1000, true, 1, th)).toEqual([247, 251, 255]);
    expect(shade("gas", -700, -700, true, 1, th)).toEqual([8, 48, 107]);
    expect(shade("fusion", -900, -900, true, 0, th)).toEqual(shade("plain", -900, -900, true, 0, th)); // 透明度 0 なら濃淡だけ
  });

  it("断面の画素: 密度フュージョンは肺の中だけに色が付き、原画は無彩色", () => {
    const data = new Float32Array(60).fill(-300);
    const labels = new Uint8Array(60);
    labels[at(0, 0, 3)] = L.RIGHT;
    data[at(0, 0, 3)] = -980;
    const th = { hu: -950, operator: "<" as const };
    const px = (img: Uint8ClampedArray, q: number) => [img[q * 4], img[q * 4 + 1], img[q * 4 + 2]];
    const gray = renderSlice(data, labels, grid, 3, th, "plain", 0.6);
    const fus = renderSlice(data, labels, grid, 3, th, "fusion", 1);
    const want = interpolate(FUSION_STOPS, -980);
    px(fus, 0).forEach((c, n) => expect(Math.abs(c! - want[n]!)).toBeLessThanOrEqual(1));
    expect(px(gray, 0)[0]).toBe(px(gray, 0)[1]);
    expect(px(fus, 2)).toEqual(px(gray, 2)); // 肺の外は濃淡のまま
  });
});
