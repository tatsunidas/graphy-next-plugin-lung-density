import { describe, expect, it } from "vitest";
import { computeDensity, sliceStats } from "../src/core/indices";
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

  it("目印があれば、上 = 上端〜分岐部、分岐部〜下端の半分より上が中・下が下（左右で共通）", () => {
    // z = 2k [mm]（k=0..8、頭側が大きい）。上端 z=16、分岐部 z=10、下端 z=0 → 中と下の境は z=5
    const bounds = { slices: { top: 8, carina: 5, bottom: 0 }, z: { top: 16, carina: 10, bottom: 0 } };
    const { data, labels } = build((p) => (Math.floor(p / 100) >= 5 ? -980 : -850)); // k>=5（z>=10）だけ低吸収
    const r = computeDensity(data, labels, grid, undefined, bounds);
    expect(r.zoneBasis).toBe("landmarks");
    const by = new Map(r.regions.map((x) => [x.id, x]));
    // 上: k=5..8（4 枚）、中: z=6,8 → k=3,4（2 枚）、下: k=0..2（3 枚）。右肺は 5 列
    expect(by.get("right-upper")!.voxels).toBe(4 * 50);
    expect(by.get("right-middle")!.voxels).toBe(2 * 50);
    expect(by.get("right-lower")!.voxels).toBe(3 * 50);
    expect(by.get("left-upper")!.voxels).toBe(4 * 50);
    expect(by.get("right-upper")!.laaPercent).toBe(100);
    expect(by.get("right-middle")!.laaPercent).toBe(0);
  });

  it("分岐部が無ければ、各肺の高さの 3 等分に戻る（黙って別の境界にしない）", () => {
    const { data, labels } = build(() => -850);
    const r = computeDensity(data, labels, grid, undefined, null);
    expect(r.zoneBasis).toBe("thirds");
    expect(new Map(r.regions.map((x) => [x.id, x])).get("right-upper")!.voxels).toBe(3 * 50);
  });

  it("気道のラベルは肺に数えない", () => {
    const { data, labels } = build(() => -1000);
    labels.fill(L.AIRWAY, 0, 100);
    labels.fill(L.TRACHEA, 100, 200);
    expect(computeDensity(data, labels, grid).regions[0]!.voxels).toBe(700);
  });

  it("1 断面の面積", () => {
    const { data, labels } = build((p) => (p % 100 < 20 ? -980 : -850));
    const s = sliceStats(data, labels, grid, 0, { hu: -950, operator: "<" }, 1);
    expect(s.total.lungAreaCm2).toBeCloseTo(1, 10);
    expect(s.total.laaPercent).toBeCloseTo(20, 10);
    expect(s.right.lungAreaCm2 + s.left.lungAreaCm2).toBeCloseTo(1, 10);
  });
});
