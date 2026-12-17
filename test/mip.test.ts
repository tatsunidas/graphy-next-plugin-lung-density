import { describe, expect, it } from "vitest";
import type { Grid } from "../src/core/grid";
import { L } from "../src/core/labels";
import { computeMips, lungRichestSlice } from "../src/core/mip";
import { FUSION_STOPS, GAS_STOPS, gasFraction, interpolate, renderMip, renderSlice, shade } from "../src/core/render";

// 4×3×5 の格子（列 +x＝患者の左、行 +y＝後ろ、k +z＝頭）。間隔 1・2・3 mm
const grid = (flipX = false, flipY = false, flipZ = false): Grid => ({
  dims: [4, 3, 5],
  indexToWorld: [flipX ? -1 : 1, 0, 0, 0, 0, flipY ? -2 : 2, 0, 0, 0, 0, flipZ ? -3 : 3, 0, 0, 0, 0, 1],
});
const at = (i: number, j: number, k: number) => (k * 3 + j) * 4 + i;

function volume() {
  const data = new Float32Array(60).fill(-300);
  const labels = new Uint8Array(60);
  // 右肺: i=0 の列（患者の右側）、k=1..3、j=0..2。左肺: i=3、k=2 だけ
  for (let k = 1; k <= 3; k++) for (let j = 0; j < 3; j++) labels[at(0, j, k)] = L.RIGHT;
  labels[at(3, 1, 2)] = L.LEFT;
  data[at(0, 0, 3)] = -980; // 右肺の前（j=0）・頭側の空気に近い所
  data[at(0, 2, 3)] = -700;
  data[at(0, 1, 1)] = 50; // 右肺の血管
  data[at(3, 1, 2)] = -900;
  data[at(1, 1, 2)] = 999; // マスクの外（投影に入らない）
  return { data, labels };
}

describe("MIP", () => {
  it("肺のマスクの内側だけを投影し、最大・最小を残す（頭が上・患者の右が左・前が左）", () => {
    const { data, labels } = volume();
    const m = computeMips(data, labels, grid());
    // 冠状断: 列 = i（x が増える向き）、行 = 頭側が 0（k=4 が行 0）
    expect(m.cor.width).toBe(4);
    expect(m.cor.height).toBe(5);
    const cor = (u: number, row: number) => row * 4 + u;
    expect(m.cor.has[cor(0, 1)]).toBe(1); // k=3 → 行 1、右肺の列
    expect(m.cor.min[cor(0, 1)]).toBe(-980);
    expect(m.cor.max[cor(0, 1)]).toBe(-300);
    expect(m.cor.max[cor(0, 3)]).toBe(50); // k=1 の血管
    expect(m.cor.has[cor(1, 2)]).toBe(0); // 値 999 の所はマスク外
    expect(Math.max(...m.cor.max.filter((v) => Number.isFinite(v)))).toBeLessThan(999);
    expect(m.cor.has[cor(3, 2)]).toBe(1); // 左肺（k=2 → 行 2）は画像の右
    expect(m.rowOfK[4]).toBe(0);
    expect(m.rowOfK[0]).toBe(4);
    // 矢状断: 右肺と左肺が別。列 = j（前が左）
    const sag = (_pr: typeof m.sagR, u: number, row: number) => row * 3 + u;
    expect(m.sagR.min[sag(m.sagR, 0, 1)]).toBe(-980); // j=0（前）は左端
    expect(m.sagR.min[sag(m.sagR, 2, 1)]).toBe(-700);
    expect(m.sagR.has[sag(m.sagR, 1, 2)]).toBe(1);
    expect(m.sagL.has.reduce((a, b) => a + b, 0)).toBe(1);
    expect(m.sagL.min[sag(m.sagL, 1, 2)]).toBe(-900);
    expect(m.sagR.has[sag(m.sagR, 1, 2)] && m.sagL.has[sag(m.sagL, 1, 2)]).toBe(1);
  });

  it("格子の向きが逆でも、患者の向きは同じ", () => {
    const a = volume();
    const normal = computeMips(a.data, a.labels, grid());
    // x・y・z の向きを反転した格子へ、ボリュームも同じ並びで反転して写す
    const flipped = grid(true, true, true);
    const data = new Float32Array(60);
    const labels = new Uint8Array(60);
    for (let k = 0; k < 5; k++) for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
      data[at(3 - i, 2 - j, 4 - k)] = a.data[at(i, j, k)]!;
      labels[at(3 - i, 2 - j, 4 - k)] = a.labels[at(i, j, k)]!;
    }
    const f = computeMips(data, labels, flipped);
    expect(Array.from(f.cor.has)).toEqual(Array.from(normal.cor.has));
    expect(Array.from(f.cor.min)).toEqual(Array.from(normal.cor.min));
    expect(Array.from(f.sagR.max)).toEqual(Array.from(normal.sagR.max));
    expect(f.cor.aspect).toBeCloseTo(3, 10);
    expect(f.sagR.aspect).toBeCloseTo(1.5, 10);
  });

  it("肺の最も広いスライスを最初に出す", () => {
    const { labels } = volume();
    labels[at(1, 0, 2)] = L.RIGHT;
    expect(lungRichestSlice(labels, grid())).toBe(2);
  });
});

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
    const mid = interpolate(GAS_STOPS, 0.75);
    expect(mid[0]).toBeCloseTo((8 + 33) / 2, 6);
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
    // 透明度 0 なら濃淡だけ
    expect(shade("fusion", -900, -900, true, 0, th)).toEqual(shade("plain", -900, -900, true, 0, th));
  });

  it("断面と MIP の画素: 密度フュージョンと Gas Fraction は同じ位置に色が付き、MIP の線は指定の行", () => {
    const { data, labels } = volume();
    const g = grid();
    const th = { hu: -950, operator: "<" as const };
    const px = (img: Uint8ClampedArray, q: number) => [img[q * 4], img[q * 4 + 1], img[q * 4 + 2]];
    const gray = renderSlice(data, labels, g, 3, th, "plain", 0.6);
    const fus = renderSlice(data, labels, g, 3, th, "fusion", 1);
    // 表示は患者の右が左・前が上。この格子は列 +x（患者の左）・行 +y（後ろ）なので反転なし。(i=0,j=0) の画素 = 0
    const want = interpolate(FUSION_STOPS, -980);
    px(fus, 0).forEach((c, n) => expect(Math.abs(c! - want[n]!)).toBeLessThanOrEqual(1));
    expect(px(gray, 0)[0]).toBe(px(gray, 0)[1]); // 原画は無彩色
    expect(px(fus, at(2, 0, 0))).toEqual(px(gray, at(2, 0, 0))); // 肺の外は濃淡のまま
    const m = computeMips(data, labels, g);
    const marked = renderMip(m.cor, "gas", 0.6, th, 2);
    expect(px(marked, 2 * 4 + 1)).toEqual([80, 220, 255]);
    expect(px(marked, 0 * 4 + 0)).toEqual([0, 0, 0]); // 肺の外は黒
  });
});
