import { describe, expect, it } from "vitest";
import type { Grid } from "../src/core/grid";
import { L } from "../src/core/labels";
import {
  checkBoundaries, lungExtent, lungExtentSlices, sliceZ, thirdsBoundaries, withMiddleBottom, withMiddleTop, zoneOfZ, zoneSliceRanges, zStepMm,
} from "../src/core/zones";

// 8×8×20 の格子。z = 2k [mm]（k が増えると頭側）
const grid: Grid = { dims: [8, 8, 20], indexToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] };
const slice = (k: number) => k * 64;

function volume(rightK: [number, number], leftK: [number, number]) {
  const labels = new Uint8Array(8 * 8 * 20);
  for (let k = rightK[0]; k <= rightK[1]; k++) for (let p = 0; p < 4; p++) labels[slice(k) + p] = L.RIGHT;
  for (let k = leftK[0]; k <= leftK[1]; k++) for (let p = 4; p < 8; p++) labels[slice(k) + p] = L.LEFT;
  return labels;
}

describe("肺の上端・下端", () => {
  it("上端は左右の高い方、下端は左右の低い方", () => {
    expect(lungExtentSlices(volume([2, 15], [4, 18]), grid)).toEqual({ top: 18, bottom: 2 });
  });
  it("肺が無ければ null", () => {
    expect(lungExtentSlices(new Uint8Array(8 * 8 * 20), grid)).toBeNull();
    expect(lungExtent(new Uint8Array(8 * 8 * 20), grid)).toBeNull();
  });
  it("範囲は、端のスライスの厚みの半分を含む z", () => {
    expect(zStepMm(grid)).toBe(2);
    expect(lungExtent(volume([2, 15], [4, 18]), grid)).toEqual({ topMm: 37, bottomMm: 3 });
  });
});

describe("肺野の境界", () => {
  const extent = { topMm: 37, bottomMm: 3 };

  it("既定は上端〜下端の高さの 3 等分", () => {
    const b = thirdsBoundaries(extent);
    expect(b.source).toBe("thirds");
    expect(b.upperMidMm).toBeCloseTo(37 - 34 / 3, 10);
    expect(b.midLowerMm).toBeCloseTo(37 - (2 * 34) / 3, 10);
  });

  it("上 = 境界以上、中 = 2 つの境界の間、下 = 下の境界未満（ちょうど境界は上側の肺野）", () => {
    const b = { upperMidMm: 25, midLowerMm: 13 };
    expect([zoneOfZ(b, 26), zoneOfZ(b, 25), zoneOfZ(b, 24), zoneOfZ(b, 13), zoneOfZ(b, 12.9)]).toEqual([0, 0, 1, 1, 2]);
  });

  it("境界の検査: 順序が逆・NaN・肺の範囲の外は受け付けない", () => {
    expect(checkBoundaries({ upperMidMm: 25, midLowerMm: 13 }, extent)).toBe("ok");
    expect(checkBoundaries({ upperMidMm: 13, midLowerMm: 25 }, extent)).toBe("zone-order");
    expect(checkBoundaries({ upperMidMm: 20, midLowerMm: 20 }, extent)).toBe("zone-order");
    expect(checkBoundaries({ upperMidMm: Number.NaN, midLowerMm: 5 }, extent)).toBe("zone-order");
    expect(checkBoundaries({ upperMidMm: 40, midLowerMm: 13 }, extent)).toBe("zone-outside");
    expect(checkBoundaries({ upperMidMm: 25, midLowerMm: 0 }, extent)).toBe("zone-outside");
  });

  it("スライスを「中の上端／下端」にすると、その面が境界になり、手で指定した印が付く", () => {
    const b = thirdsBoundaries(extent);
    const top = withMiddleTop(grid, b, 12);
    expect(top.upperMidMm).toBe(sliceZ(grid, 12) + 1); // 24 + 1
    expect(top.source).toBe("manual");
    expect(top.midLowerMm).toBe(b.midLowerMm); // もう一方は変えない
    const bottom = withMiddleBottom(grid, top, 7);
    expect(bottom.midLowerMm).toBe(sliceZ(grid, 7) - 1); // 14 - 1
    expect(bottom.upperMidMm).toBe(top.upperMidMm);
  });

  it("各肺野に入るスライスの範囲（頭側から）。「中の上端」に選んだスライスは中に入り、その一つ上は上に入る", () => {
    const b = withMiddleBottom(grid, withMiddleTop(grid, thirdsBoundaries(extent), 12), 7);
    expect(zoneSliceRanges(grid, b)).toEqual({ upper: [19, 13], middle: [12, 7], lower: [6, 0] });
  });
});
