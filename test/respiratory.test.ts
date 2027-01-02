import { describe, expect, it } from "vitest";
import { EMPTY_CONDITIONS } from "../src/core/conditions";
import type { Grid } from "../src/core/grid";
import { computeDensity, type Operator } from "../src/core/indices";
import { L } from "../src/core/labels";
import { mismatches, parseRecords, type Phase, type Report, type SavedRecord, toRecord } from "../src/core/report";
import { defaultPartner, PAIR_METHOD, pairIndices, pairProblems, partnerCandidates, respiratoryReport } from "../src/core/respiratory";

/**
 * 模型: 右肺・左肺それぞれに、決めた CT 値を決めた個数だけ置く。真値（平均・割合・比）は、置いた値と個数から
 * この試験の中で別に計算する（computeDensity・pairIndices の式は使わない）。
 */
type Fill = Array<[hu: number, count: number]>;
const conditions = { ...EMPTY_CONDITIONS, manufacturer: "M", model: "X", kernel: "SOFT", sliceThicknessMm: 1, kvp: 120 };
const VOXEL_ML = 0.008;

function record(right: Fill, left: Fill, phase: Phase | undefined, uid: string, o: { date?: string | null; operator?: Operator; lobes?: boolean; over?: Partial<SavedRecord> } = {}): SavedRecord {
  const total = [...right, ...left].reduce((s, [, n]) => s + n, 0);
  const dims: [number, number, number] = [total, 1, 1];
  const grid: Grid = { dims, indexToWorld: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] };
  const data = new Float32Array(total);
  const labels = new Uint8Array(total);
  let p = 0;
  for (const [fill, label] of [[right, o.lobes ? L.RUL : L.RIGHT], [left, o.lobes ? L.LLL : L.LEFT]] as const) {
    for (const [hu, n] of fill) for (let i = 0; i < n; i++, p++) {
      data[p] = hu;
      labels[p] = label;
    }
  }
  const report = { density: computeDensity(data, labels, grid), phase, expOperator: o.operator, provenance: { pluginVersion: "0.2.0", method: "classic", methodDetail: "", visuallyConfirmed: false, voxelMm: [2, 2, 2] }, conditions, warnings: [], tracheaAir: null } as Report;
  return { ...toRecord(report, o.date === undefined ? "2026-11-01" : o.date, uid, "t"), ...o.over };
}
const mean = (f: Fill) => f.reduce((s, [v, n]) => s + v * n, 0) / f.reduce((s, [, n]) => s + n, 0);
const count = (f: Fill) => f.reduce((s, [, n]) => s + n, 0);

// 吸気: 右 1000・左 800 ボクセル。呼気: 右 600・左 500 ボクセル（小さくなる）
const INSP_R: Fill = [[-920, 400], [-880, 500], [-800, 100]];
const INSP_L: Fill = [[-900, 500], [-850, 300]];
const EXP_R: Fill = [[-870, 120], [-856, 30], [-800, 300], [-700, 150]];
const EXP_L: Fill = [[-860, 100], [-856, 50], [-750, 350]];
const insp = record(INSP_R, INSP_L, "inspiration", "i");
const exp = record(EXP_R, EXP_L, "expiration", "e");

describe("吸気・呼気の組", () => {
  it("呼気の低吸収域の割合と、呼気/吸気の平均肺密度比が、置いた値から計算した真値と一致する", () => {
    const r = pairIndices(insp, exp, "expiration")!;
    expect(r.method).toBe(PAIR_METHOD);
    expect(r.threshold).toEqual({ hu: -856, operator: "<" });
    const by = Object.fromEntries(r.regions.map((x) => [x.id, x]));
    expect(Object.keys(by)).toEqual(["all", "right", "left"]);
    // 真値: −856 未満は右 120/600、左 100/500、全肺 220/1100
    expect(by.right!.expLowPercent).toBeCloseTo(20, 9);
    expect(by.left!.expLowPercent).toBeCloseTo(20, 9);
    expect(by.all!.expLowPercent).toBeCloseTo((100 * 220) / 1100, 9);
    expect(by.right!.meanRatio).toBeCloseTo(mean(EXP_R) / mean(INSP_R), 9);
    expect(by.left!.meanRatio).toBeCloseTo(mean(EXP_L) / mean(INSP_L), 9);
    expect(by.all!.meanRatio).toBeCloseTo(mean([...EXP_R, ...EXP_L]) / mean([...INSP_R, ...INSP_L]), 9);
    expect(by.all!.inspVolumeMl).toBeCloseTo(1800 * VOXEL_ML, 9);
    expect(by.all!.expVolumeMl).toBeCloseTo(1100 * VOXEL_ML, 9);
    expect(by.all!.inspMeanHu).toBeCloseTo(mean([...INSP_R, ...INSP_L]), 9);
    expect(by.all!.meanRatio).toBeLessThan(1);
    expect(r.expVolumeNotSmaller).toBe(false);
    expect(r.sameStudyDate).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/normal|abnormal|trapping|正常|異常/i);
  });

  it("「以下」にすると、ちょうど −856 HU のボクセルが数えられる", () => {
    const e = record(EXP_R, EXP_L, "expiration", "e", { operator: "<=" });
    const r = pairIndices(insp, e, "expiration")!;
    expect(r.threshold.operator).toBe("<=");
    const by = Object.fromEntries(r.regions.map((x) => [x.id, x]));
    expect(by.right!.expLowPercent).toBeCloseTo((100 * (120 + 30)) / count(EXP_R), 9);
    expect(by.left!.expLowPercent).toBeCloseTo((100 * (100 + 50)) / count(EXP_L), 9);
    // 吸気側の設定は効かない（割合は呼気の記録のもの）
    const i2 = record(INSP_R, INSP_L, "inspiration", "i", { operator: "<=" });
    expect(pairIndices(i2, exp, "expiration")!.regions[0]!.expLowPercent).toBeCloseTo(20, 9);
  });

  it("肺葉は、両方の記録にある葉だけ出す", () => {
    const i = record(INSP_R, INSP_L, "inspiration", "i", { lobes: true });
    const e = record(EXP_R, EXP_L, "expiration", "e", { lobes: true });
    expect(pairIndices(i, e, "inspiration")!.regions.map((x) => x.id)).toEqual(["all", "right", "left", "RUL", "LLL"]);
    expect(pairIndices(i, exp, "inspiration")!.regions.map((x) => x.id)).toEqual(["all", "right", "left"]);
  });

  it("吸気だけ・呼気だけ・同じ相の 2 つ・指定なしでは、値を出さない", () => {
    const none = record(EXP_R, EXP_L, undefined, "n");
    expect(pairIndices(insp, insp, "inspiration")).toBeNull();
    expect(pairIndices(exp, exp, "expiration")).toBeNull();
    expect(pairIndices(exp, insp, "expiration")).toBeNull(); // 引数の順が逆
    expect(pairIndices(insp, none, "inspiration")).toBeNull();
    expect(pairProblems(insp, none)).toEqual(["phase"]);
    expect(respiratoryReport(none, exp)).toBeNull();
    expect(partnerCandidates([insp, exp], none)).toEqual([]);
    expect(partnerCandidates([insp], insp)).toEqual([]);
    expect(defaultPartner([insp], insp)).toBeNull();
  });

  it("条件が違う・不明な 2 つでは、値を出さず、違う条件を返す", () => {
    const sharp = record(EXP_R, EXP_L, "expiration", "e", { over: { conditions: { ...conditions, kernel: "SHARP" } } });
    expect(pairIndices(insp, sharp, "expiration")).toBeNull();
    expect(pairProblems(insp, sharp)).toEqual(["kernel"]);
    const unknown = { conditions: { ...conditions, kvp: null } };
    expect(pairProblems(record(INSP_R, INSP_L, "inspiration", "i", { over: unknown }), record(EXP_R, EXP_L, "expiration", "e", { over: unknown }))).toEqual(["kVp (unknown)"]);
  });

  it("平均 CT 値の無い古い記録は読めるが、組にはしない", () => {
    const old = parseRecords(JSON.stringify({ records: [{ ...exp, regions: exp.regions.map(({ id, laaPercent, perc15, volumeMl }) => ({ id, laaPercent, perc15, volumeMl })), expOperator: undefined }] }))[0]!;
    expect(old.regions[0]!.volumeMl).toBeCloseTo(1100 * VOXEL_ML, 9);
    expect(pairProblems(insp, old)).toEqual(["no-mean"]);
    expect(pairIndices(insp, old, "inspiration")).toBeNull();
    // 値はあるが「未満・以下」の別が無い記録（しきい値の定義が分からない）も組にしない
    const noOperator = { ...exp, expOperator: undefined };
    expect(pairProblems(insp, noOperator)).toEqual(["no-mean"]);
    expect(pairIndices(insp, noOperator, "inspiration")).toBeNull();
  });

  it("記録を書き出して読み戻しても、組の指標が同じ", () => {
    const [i, e] = parseRecords(JSON.stringify({ records: [insp, exp] }));
    expect(pairIndices(i!, e!, "expiration")).toEqual(pairIndices(insp, exp, "expiration"));
  });

  it("既定の相手: 反対の相で、検査日が同じで、組にできる記録がちょうど 1 つのときだけ選ぶ", () => {
    const e2 = record(EXP_R, EXP_L, "expiration", "e2");
    const other = record(EXP_R, EXP_L, "expiration", "e3", { date: "2025-01-01" });
    const sharp = record(EXP_R, EXP_L, "expiration", "e4", { over: { conditions: { ...conditions, kernel: "SHARP" } } });
    expect(defaultPartner([insp, exp], insp)).toBe(exp);
    expect(defaultPartner([insp, exp], exp)).toBe(insp);
    expect(defaultPartner([insp, exp, e2], insp)).toBeNull(); // 2 つある
    expect(defaultPartner([insp, other], insp)).toBeNull(); // 検査日が違う
    expect(defaultPartner([insp, sharp], insp)).toBeNull(); // 条件が違う
    expect(defaultPartner([insp, exp, other, sharp], insp)).toBe(exp);
    expect(defaultPartner([insp, record(EXP_R, EXP_L, "expiration", "e5", { date: null })], record(INSP_R, INSP_L, "inspiration", "i", { date: null }))).toBeNull();
    expect(partnerCandidates([insp, exp, other, sharp], insp).map((r) => r.seriesUid)).toEqual(["e", "e3", "e4"]);
  });

  it("今回が吸気でも呼気でも、同じ値になる（相手の選び方に依らない）", () => {
    const a = respiratoryReport(insp, exp)!;
    const b = respiratoryReport(exp, insp)!;
    expect(a.regions).toEqual(b.regions);
    expect([a.currentPhase, b.currentPhase]).toEqual(["inspiration", "expiration"]);
  });

  it("呼気の肺容積が吸気以上・検査日が違うときは、印を立てる（値は出す。入れ替えない）", () => {
    const swapped = pairIndices(record(EXP_R, EXP_L, "inspiration", "i"), record(INSP_R, INSP_L, "expiration", "e"), "expiration")!;
    expect(swapped.expVolumeNotSmaller).toBe(true);
    expect(swapped.regions[0]!.expVolumeMl).toBeCloseTo(1800 * VOXEL_ML, 9);
    expect(pairIndices(insp, record(EXP_R, EXP_L, "expiration", "e", { date: "2026-11-02" }), "expiration")!.sameStudyDate).toBe(false);
  });

  it("経時比較: 呼気の記録と、呼気でない記録は、経時変化として比べない。指定なしと吸気は違いとしない", () => {
    const none = record(INSP_R, INSP_L, undefined, "n");
    expect(mismatches(insp, exp)).toEqual(["respiratory phase"]);
    expect(mismatches(none, exp)).toEqual(["respiratory phase"]);
    expect(mismatches(none, insp)).toEqual([]);
    expect(mismatches(exp, record(EXP_R, EXP_L, "expiration", "e2"))).toEqual([]);
  });
});
