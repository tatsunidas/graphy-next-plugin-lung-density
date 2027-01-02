/**
 * 経時比較: 肺容積の違いを換算した Perc15（容量補正値）と、測定誤差の目安。
 * - 肺の密度 [g/L] = Perc15 [HU] + 1000。
 * - 容量補正値 = その時点の密度 × (その時点の肺容積 ÷ 基準の時点の肺容積)。肺の質量が変わらないと仮定した換算
 *   （QIBA CT Lung Densitometry Profile の容量補正の考え方。仮定は厳密には成り立たない）。
 * - 目安は同じ文書の主張値。同じ装置・同じ条件の 2 時点にだけ当てはまり、文書自身が「まだ実証されていない」と書いている。
 * 進行・有意などの判定はしない。LAA% には容量補正をしない（決まった換算の式が無い）。
 */
import { type FollowupReport, mismatches, type SavedRecord } from "./report";

export const VOLUME_ADJUST_METHOD = "volume-adjust-baseline-v1";
export const GUIDE_CITATION = "QIBA CT Lung Densitometry Profile (2020-09-04)";
/** 目安の値（これを超える変化があれば真の変化とみなせる、と文書が主張する値）。 */
export const GUIDE = { perc15AdjustedHu: 11, perc15RawHu: 18, laaPercentPoints: 3.7, laaThresholdHu: -950 } as const;
export const ADJUST_REGIONS = ["all", "right", "left"] as const;

export interface AdjustedValue {
  /** 容量補正後の密度 [g/L]。 */
  densityGl: number;
  /** HU に戻した値（densityGl − 1000）。 */
  perc15Hu: number;
}

const region = (r: SavedRecord, id: string) => r.regions.find((x) => x.id === id);
const usable = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 基準の時点の肺容積へ換算した Perc15。肺容積か Perc15 が無い・肺容積が 0 以下なら null。 */
export function volumeAdjust(record: SavedRecord, baseline: SavedRecord, id: string = "all"): AdjustedValue | null {
  const a = region(record, id);
  const b = region(baseline, id);
  if (!a || !b || !usable(a.perc15) || !usable(a.volumeMl) || !usable(b.volumeMl) || a.volumeMl <= 0 || b.volumeMl <= 0) return null;
  const densityGl = ((a.perc15 + 1000) * a.volumeMl) / b.volumeMl;
  return { densityGl, perc15Hu: densityGl - 1000 };
}

/** 2 つの記録の差を経時変化として読めるか（条件の違いが 1 つも無い）。 */
export const comparable = (a: SavedRecord, b: SavedRecord): boolean => mismatches(a, b).length === 0;

/** 今回と条件が同じ記録のうち、検査日が最も古いもの。検査日の無い記録は選ばない。無ければ null。 */
export function defaultBaseline(records: SavedRecord[], current: SavedRecord): SavedRecord | null {
  const ok = records.filter((r) => r.seriesUid !== current.seriesUid && r.studyDate && comparable(r, current) && volumeAdjust(r, r) !== null);
  ok.sort((a, b) => String(a.studyDate).localeCompare(String(b.studyDate)));
  return ok[0] ?? null;
}

export interface ChangeGuide {
  /** 記録 − 基準。 */
  perc15RawDiffHu: number;
  perc15AdjustedDiffHu: number;
  /** LAA% の差。しきい値が目安の前提（−950 HU）でなければ guide.laa は null。 */
  laaDiffPoints: number | null;
  volumeRatio: number;
  guide: { perc15RawHu: number; perc15AdjustedHu: number; laaPercentPoints: number | null };
}

/** 基準と比べられる記録の、全肺の差と目安。比べられない・計算できないときは null。 */
export function changeGuide(baseline: SavedRecord, record: SavedRecord): ChangeGuide | null {
  if (!comparable(baseline, record)) return null;
  const adjusted = volumeAdjust(record, baseline);
  const a = region(record, "all");
  const b = region(baseline, "all");
  if (!adjusted || !a || !b || !usable(b.perc15)) return null;
  const laa = usable(a.laaPercent) && usable(b.laaPercent) ? a.laaPercent - b.laaPercent : null;
  return {
    perc15RawDiffHu: a.perc15 - b.perc15,
    perc15AdjustedDiffHu: adjusted.perc15Hu - b.perc15,
    laaDiffPoints: laa,
    volumeRatio: a.volumeMl / b.volumeMl,
    guide: {
      perc15RawHu: GUIDE.perc15RawHu,
      perc15AdjustedHu: GUIDE.perc15AdjustedHu,
      laaPercentPoints: record.threshold.hu === GUIDE.laaThresholdHu ? GUIDE.laaPercentPoints : null,
    },
  };
}

/** レポートに載せる容量補正の値。基準で計算できなければ null。 */
export function followupReport(current: SavedRecord, baseline: SavedRecord): FollowupReport | null {
  const b = region(baseline, "all");
  const regions = ADJUST_REGIONS.flatMap((id) => {
    const v = volumeAdjust(current, baseline, id);
    return v ? [{ id, ...v }] : [];
  });
  if (!b || !regions.some((r) => r.id === "all")) return null;
  return {
    method: VOLUME_ADJUST_METHOD, baseline: { studyDate: baseline.studyDate, volumeMl: b.volumeMl, perc15: b.perc15 },
    daysFromBaseline: daysBetween(baseline.studyDate, current.studyDate), regions, comparable: comparable(baseline, current),
  };
}

/** 検査日の差 [日]。日付は YYYYMMDD か YYYY-MM-DD（本体は後者で渡す）。どちらかが読めなければ null。 */
export function daysBetween(from: string | null, to: string | null): number | null {
  const parse = (d: string | null) => {
    const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(d ?? "");
    return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  };
  const a = parse(from);
  const b = parse(to);
  return a === null || b === null ? null : Math.round((b - a) / 86400000);
}
