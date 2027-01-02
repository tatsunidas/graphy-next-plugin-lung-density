import { describe, expect, it } from "vitest";
import { EMPTY_CONDITIONS } from "../src/core/conditions";
import type { Grid } from "../src/core/grid";
import { computeDensity } from "../src/core/indices";
import { L } from "../src/core/labels";
import { changeGuide, comparable, daysBetween, defaultBaseline, followupReport, GUIDE, volumeAdjust } from "../src/core/longitudinal";
import type { SavedRecord } from "../src/core/report";

/**
 * 模型: 肺のボクセル k の組織の質量を m(k) [g] と決め、肺を倍率 f だけ膨らませる（ボクセル数が f 倍、
 * 1 ボクセルの質量は 1/f）。真値は作り方から決まる: 質量を保った組の密度の分布は 1/f 倍、
 * 組織を loss だけ減らした組は (1 − loss) 倍。計測側（computeDensity・volumeAdjust）の式は使わない。
 */
const VOXEL_ML = 0.008; // 2×2×2 mm
const pattern = (k: number) => 120 + ((k * 37) % 101); // 密度 [g/L]、周期 101
const conditions = { ...EMPTY_CONDITIONS, manufacturer: "M", model: "X", kernel: "SOFT", sliceThicknessMm: 1, kvp: 120 };

function scan(depth: number, scale: number, date: string, uid: string, over: Partial<SavedRecord> = {}): SavedRecord {
  const dims: [number, number, number] = [20, 20, depth];
  const grid: Grid = { dims, indexToWorld: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] };
  const n = dims[0] * dims[1] * dims[2];
  const data = new Float32Array(n);
  const labels = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    data[p] = pattern(p) * scale - 1000;
    labels[p] = p % 20 < 10 ? L.RIGHT : L.LEFT;
  }
  const d = computeDensity(data, labels, grid);
  return {
    studyDate: date, seriesUid: uid, savedAt: "t", threshold: d.threshold, method: "classic", methodDetail: "", pluginVersion: "0.2.0", conditions,
    regions: d.regions.map(({ id, laaPercent, perc15, volumeMl }) => ({ id, laaPercent, perc15, volumeMl })), zoneSource: "thirds", ...over,
  };
}

const F = 1.2; // 膨らませる倍率（40 → 48 層）
const base = scan(40, 1, "20250101", "1");
const inflated = scan(48, 1 / F, "20260101", "2");
const lost = scan(40, 0.9, "20260101", "3");
const lostInflated = scan(48, 0.9 / F, "20260101", "4");

describe("容量補正", () => {
  it("模型の前提: 肺容積は作ったとおり、補正なしの Perc15 は膨らませると下がる", () => {
    expect(base.regions[0]!.volumeMl).toBeCloseTo(20 * 20 * 40 * VOXEL_ML, 6);
    expect(inflated.regions[0]!.volumeMl / base.regions[0]!.volumeMl).toBeCloseTo(F, 6);
    expect(inflated.regions[0]!.perc15).toBeLessThan(base.regions[0]!.perc15 - 15);
  });

  it("質量を保って膨らませた組: 補正後の値は基準の Perc15 に戻る（整数 HU の丸めの範囲）", () => {
    for (const id of ["all", "right", "left"]) {
      const a = volumeAdjust(inflated, base, id)!;
      expect(Math.abs(a.perc15Hu - base.regions.find((r) => r.id === id)!.perc15)).toBeLessThanOrEqual(F); // 丸め 0.5 HU × 倍率 + 基準の丸め
    }
    expect(volumeAdjust(base, base)!.perc15Hu).toBeCloseTo(base.regions[0]!.perc15, 10);
  });

  it("組織を 10% 減らした組: 補正後も差が残る（膨らませても同じ大きさ）", () => {
    const density = base.regions[0]!.perc15 + 1000;
    const truth = -0.1 * density; // 作り方から: 分布が 0.9 倍
    expect(Math.abs(volumeAdjust(lost, base)!.perc15Hu - base.regions[0]!.perc15 - truth)).toBeLessThanOrEqual(1);
    expect(Math.abs(volumeAdjust(lostInflated, base)!.perc15Hu - base.regions[0]!.perc15 - truth)).toBeLessThanOrEqual(1.5);
  });

  it("肺容積や Perc15 の無い記録・肺容積 0 は計算しない", () => {
    const noVolume = { ...inflated, regions: inflated.regions.map(({ volumeMl: _v, ...r }) => r) } as unknown as SavedRecord;
    const zero = { ...inflated, regions: inflated.regions.map((r) => ({ ...r, volumeMl: 0 })) };
    const empty = { ...inflated, regions: [] };
    for (const r of [noVolume, zero, empty]) {
      expect(volumeAdjust(r, base)).toBeNull();
      expect(volumeAdjust(base, r)).toBeNull();
      expect(changeGuide(base, r)).toBeNull();
    }
    expect(volumeAdjust(inflated, base, "upper-right-nope")).toBeNull();
  });
});

describe("差と目安", () => {
  it("同じ条件の組: 差（補正なし・補正あり）と目安の値が出る", () => {
    const g = changeGuide(base, inflated)!;
    expect(g.perc15RawDiffHu).toBe(inflated.regions[0]!.perc15 - base.regions[0]!.perc15);
    expect(Math.abs(g.perc15AdjustedDiffHu)).toBeLessThanOrEqual(F);
    expect(g.volumeRatio).toBeCloseTo(F, 6);
    expect(g.guide).toEqual({ perc15RawHu: GUIDE.perc15RawHu, perc15AdjustedHu: GUIDE.perc15AdjustedHu, laaPercentPoints: GUIDE.laaPercentPoints });
    expect(JSON.stringify(g)).not.toMatch(/progress|significant|進行|有意/i);
  });

  it("条件が 1 つでも違う・不明なら、目安は出ない", () => {
    const others: Partial<SavedRecord>[] = [
      { conditions: { ...conditions, kernel: "SHARP" } },
      { conditions: { ...conditions, sliceThicknessMm: 2.5 } },
      { conditions: { ...conditions, model: "Y" } },
      { conditions: { ...conditions, kvp: null } },
      { threshold: { hu: -910, operator: "<" } },
      { method: "ai" as SavedRecord["method"] },
      { pluginVersion: "0.1.0" },
    ];
    for (const over of others) {
      const r = { ...inflated, ...over };
      expect(comparable(base, r)).toBe(false);
      expect(changeGuide(base, r)).toBeNull();
    }
  });

  it("しきい値が −950 HU でなければ、LAA% の目安だけ出ない", () => {
    const t = { hu: -910, operator: "<" as const };
    const g = changeGuide({ ...base, threshold: t }, { ...inflated, threshold: t })!;
    expect(g.guide.laaPercentPoints).toBeNull();
    expect(g.guide.perc15RawHu).toBe(GUIDE.perc15RawHu);
  });

  it("既定の基準: 今回と条件が同じ記録のうち、検査日が最も古いもの", () => {
    const older = scan(40, 1, "20240101", "5");
    const oldest = scan(40, 1, "20230101", "6", { conditions: { ...conditions, kernel: "SHARP" } });
    const undated = scan(40, 1, "", "7", { studyDate: null });
    expect(defaultBaseline([base, older, oldest, undated, inflated], inflated)?.seriesUid).toBe("5");
    expect(defaultBaseline([oldest, inflated], inflated)).toBeNull();
    expect(defaultBaseline([], inflated)).toBeNull();
  });
});

describe("基準からの日数", () => {
  it("DICOM の形（YYYYMMDD）と本体が渡す形（YYYY-MM-DD）の両方を読む。読めなければ null", () => {
    expect(daysBetween("20250601", "20261101")).toBe(518);
    expect(daysBetween("2025-06-01", "2026-11-01")).toBe(518);
    expect(daysBetween("2025-06-01", "20261101")).toBe(518);
    expect(daysBetween("20261101", "20250601")).toBe(-518);
    expect(daysBetween(null, "20261101")).toBeNull();
    expect(daysBetween("2025/06/01", "20261101")).toBeNull();
    expect(followupReport({ ...inflated, studyDate: "2026-01-01" }, { ...base, studyDate: "2025-01-01" })!.daysFromBaseline).toBe(365);
  });
});
