/**
 * 吸気・呼気の組の指標。位置合わせはしない（領域ごとの値の比較）。
 * - 呼気の低吸収域の割合 = 呼気の肺のボクセルのうち −856 HU 未満（設定で「以下」）の割合 [%]。
 * - 呼気/吸気の平均肺密度比 = 呼気の肺の平均 CT 値 [HU] ÷ 吸気の肺の平均 CT 値 [HU]。
 * 吸気か呼気かは利用者が選ぶ。片方だけでは値を出さない。正常・異常の判定はしない。
 */
import { EXP_THRESHOLD_HU } from "./indices";
import { conditionMismatches, type Phase, type RespiratoryReport, type SavedRecord } from "./report";

export const PAIR_METHOD = "exp-insp-pair-v1";
export const PAIR_REGIONS = ["all", "right", "left", "RUL", "RML", "RLL", "LUL", "LLL"] as const;

const usable = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const opposite = (p: Phase): Phase => (p === "inspiration" ? "expiration" : "inspiration");

/** 組にできない理由。空なら組にできる。"phase" = 相が吸気と呼気でない、"no-mean" = 平均 CT 値などの無い古い記録、ほかは条件の違いの名前。 */
export function pairProblems(insp: SavedRecord, exp: SavedRecord): string[] {
  if (insp.phase !== "inspiration" || exp.phase !== "expiration") return ["phase"];
  const a = insp.regions.find((r) => r.id === "all");
  const b = exp.regions.find((r) => r.id === "all");
  if (!a || !b || !usable(a.meanHu) || !usable(b.meanHu) || !usable(b.expLowPercent) || !exp.expOperator || a.meanHu === 0) return ["no-mean"];
  return conditionMismatches(insp, exp);
}

/** 組の指標。組にできなければ null。current は、開いているシリーズの相。 */
export function pairIndices(insp: SavedRecord, exp: SavedRecord, currentPhase: Phase): RespiratoryReport | null {
  if (pairProblems(insp, exp).length) return null;
  const regions: RespiratoryReport["regions"] = [];
  for (const id of PAIR_REGIONS) {
    const a = insp.regions.find((r) => r.id === id);
    const b = exp.regions.find((r) => r.id === id);
    if (!a || !b || !usable(a.meanHu) || !usable(b.meanHu) || !usable(b.expLowPercent) || a.meanHu === 0) continue;
    regions.push({ id, inspVolumeMl: a.volumeMl, inspMeanHu: a.meanHu, expVolumeMl: b.volumeMl, expMeanHu: b.meanHu, expLowPercent: b.expLowPercent, meanRatio: b.meanHu / a.meanHu });
  }
  const all = regions.find((r) => r.id === "all")!;
  return {
    method: PAIR_METHOD,
    currentPhase,
    threshold: { hu: EXP_THRESHOLD_HU, operator: exp.expOperator! },
    regions,
    sameStudyDate: !!insp.studyDate && insp.studyDate === exp.studyDate,
    expVolumeNotSmaller: all.expVolumeMl >= all.inspVolumeMl,
  };
}

const ordered = (current: SavedRecord, other: SavedRecord): [SavedRecord, SavedRecord] => (current.phase === "inspiration" ? [current, other] : [other, current]);

/** 今回と反対の相の記録（自分の系列を除く）。組にできるかは問わない（できない理由を画面に出すため）。 */
export function partnerCandidates(records: SavedRecord[], current: SavedRecord): SavedRecord[] {
  if (!current.phase) return [];
  return records.filter((r) => r.seriesUid !== current.seriesUid && r.phase === opposite(current.phase!));
}

/** 相手の記録との、組にできない理由（空なら組にできる）。 */
export function partnerProblems(current: SavedRecord, other: SavedRecord): string[] {
  return pairProblems(...ordered(current, other));
}

/** 今回と反対の相で、検査日が同じで、組にできる記録がちょうど 1 つのときだけ、それを返す。 */
export function defaultPartner(records: SavedRecord[], current: SavedRecord): SavedRecord | null {
  const ok = partnerCandidates(records, current).filter((r) => !!r.studyDate && r.studyDate === current.studyDate && partnerProblems(current, r).length === 0);
  return ok.length === 1 ? ok[0]! : null;
}

/** 今回の記録と相手の記録から、組の指標を作る。組にできなければ null。 */
export function respiratoryReport(current: SavedRecord, other: SavedRecord): RespiratoryReport | null {
  if (!current.phase) return null;
  return pairIndices(...ordered(current, other), current.phase);
}
