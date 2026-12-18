import { describe, expect, it } from "vitest";
import { computeDensity } from "../src/core/indices";
import { L } from "../src/core/labels";
import type { Grid } from "../src/core/grid";

// 1×1×2 mm の格子。k が増えると頭側。i<5 が右肺、i>=5 が左肺
const grid: Grid = { dims: [10, 10, 9], indexToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] };
const N = 900;

function build(values: (p: number) => number) {
  const data = new Float32Array(N);
  const labels = new Uint8Array(N);
  for (let p = 0; p < N; p++) {
    data[p] = values(p);
    labels[p] = p % 10 < 5 ? L.RIGHT : L.LEFT;
  }
  return { data, labels };
}

describe("computeDensity", () => {
  it("-950 ちょうどの扱いが演算子で変わる", () => {
    const { data, labels } = build((p) => (p < 10 ? -951 : p < 30 ? -950 : p < 60 ? -949 : -800));
    const lt = computeDensity(data, labels, grid, { hu: -950, operator: "<" }).regions[0]!;
    const le = computeDensity(data, labels, grid, { hu: -950, operator: "<=" }).regions[0]!;
    expect(lt.laaVoxels).toBe(10);
    expect(le.laaVoxels).toBe(30);
    expect(lt.laaPercent).toBeCloseTo((100 * 10) / 900, 10);
  });

  it("パーセンタイルは nearest-rank、体積と平均は解析値", () => {
    // 値は -999, -998, …（1 ボクセル 1 値）を 900 個
    const { data, labels } = build((p) => -999 + p);
    const all = computeDensity(data, labels, grid).regions[0]!;
    expect(all.perc15).toBe(-999 + Math.ceil(0.15 * 900) - 1);
    expect(all.perc1).toBe(-999 + Math.ceil(0.01 * 900) - 1);
    expect(all.meanHu).toBeCloseTo(-999 + 899 / 2, 8);
    expect(all.volumeMl).toBeCloseTo((900 * 2) / 1000, 10);
  });

  it("左右と上中下に分かれ、足すと全体になる", () => {
    const { data, labels } = build((p) => (p >= 600 ? -980 : -850)); // 頭側 3 枚だけ低吸収
    const r = computeDensity(data, labels, grid);
    const by = new Map(r.regions.map((x) => [x.id, x]));
    expect(by.get("right")!.voxels + by.get("left")!.voxels).toBe(900);
    expect(by.get("right-upper")!.laaPercent).toBe(100);
    expect(by.get("right-middle")!.laaPercent).toBe(0);
    expect(by.get("right-lower")!.laaPercent).toBe(0);
    expect(r.hasLobes).toBe(false);
    expect(r.upperMinusLower.right).toBeNull();
    // 右・左のヒストグラムの総数は各領域のボクセル数と一致し、足すと全肺のヒストグラムになる
    const sum = (h: ArrayLike<number>) => Array.from(h).reduce((a, b) => a + b, 0);
    expect(sum(r.sideHistograms.right)).toBe(by.get("right")!.voxels);
    expect(sum(r.sideHistograms.left)).toBe(by.get("left")!.voxels);
    expect(Array.from(r.histogram)).toEqual(Array.from(r.histogram, (_, i) => r.sideHistograms.right[i]! + r.sideHistograms.left[i]!));
  });

  it("既定は、両肺の上端〜下端の高さの 3 等分（左右で共通）", () => {
    // z = 2k [mm]（k=0..8）。端のスライスの厚み（2 mm）の半分を足して z=-1〜17 → 3 等分の境は z=5 と z=11
    const { data, labels } = build(() => -850);
    const r = computeDensity(data, labels, grid);
    expect(r.zones).toEqual({ upperMidMm: 11, midLowerMm: 5, source: "thirds" });
    const by = new Map(r.regions.map((x) => [x.id, x]));
    for (const side of ["right", "left"]) for (const zone of ["upper", "middle", "lower"]) expect(by.get(`${side}-${zone}`)!.voxels).toBe(3 * 50);
  });

  it("利用者が指定した境界で割り当てが変わる（上: z>=9 の 4 枚、中: z 3〜9 の 3 枚、下: 2 枚）", () => {
    const { data, labels } = build((p) => (Math.floor(p / 100) >= 5 ? -980 : -850)); // k>=5（z>=10）だけ低吸収
    const r = computeDensity(data, labels, grid, undefined, { upperMidMm: 9, midLowerMm: 3, source: "manual" });
    expect(r.zones!.source).toBe("manual");
    const by = new Map(r.regions.map((x) => [x.id, x]));
    expect(by.get("right-upper")!.voxels).toBe(4 * 50);
    expect(by.get("right-middle")!.voxels).toBe(3 * 50);
    expect(by.get("right-lower")!.voxels).toBe(2 * 50);
    expect(by.get("left-upper")!.voxels).toBe(4 * 50);
    expect(by.get("right-upper")!.laaPercent).toBe(100);
    expect(by.get("right-middle")!.laaPercent).toBe(0);
  });

  it("片方の肺が縮んでも（無気肺）、境界は両肺の上端〜下端のままで、縮んだ肺の上肺野は空になる", () => {
    const { data, labels } = build(() => -850);
    // 左肺（i>=5）を k=3..5 だけにする。右肺は全 9 枚
    for (let p = 0; p < N; p++) {
      const k = Math.floor(p / 100);
      if (p % 10 >= 5 && (k < 3 || k > 5)) labels[p] = 0;
    }
    const r = computeDensity(data, labels, grid);
    expect(r.zones).toEqual({ upperMidMm: 11, midLowerMm: 5, source: "thirds" });
    const by = new Map(r.regions.map((x) => [x.id, x]));
    expect(by.get("left-upper")).toBeUndefined();
    expect(by.get("left-lower")).toBeUndefined();
    expect(by.get("left-middle")!.voxels).toBe(3 * 50);
    expect(by.get("right-upper")!.voxels).toBe(3 * 50);
  });

  it("境界の順序が逆なら計算しない（黙って別の境界にしない）", () => {
    const { data, labels } = build(() => -850);
    expect(() => computeDensity(data, labels, grid, undefined, { upperMidMm: 3, midLowerMm: 9, source: "manual" })).toThrow("zone-order");
  });

  it("肺が無ければ境界は null", () => {
    expect(computeDensity(new Float32Array(N), new Uint8Array(N), grid).zones).toBeNull();
  });

  it("気道のラベルは肺に数えない", () => {
    const { data, labels } = build(() => -1000);
    labels.fill(L.AIRWAY, 0, 100);
    labels.fill(L.TRACHEA, 100, 200);
    expect(computeDensity(data, labels, grid).regions[0]!.voxels).toBe(700);
  });
});
