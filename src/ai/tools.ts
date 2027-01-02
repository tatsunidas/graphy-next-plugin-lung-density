/**
 * AI アシスタント・外部 AI クライアント向けのツール。すべて読み取り（保存・表示・外部への送信はしない）。
 * 患者の名前・ID・検査日・シリーズの説明は返さない。戻り値は深さ 3・4 KB 以内。
 */
import type { PluginHost, Viewer2DPluginHost } from "../../graphy-plugin";
import { warnings } from "../core/conditions";
import { DEFAULT_THRESHOLD, HIST_MIN, type DensityResult, type Threshold } from "../core/indices";
import { changeGuide, comparable, daysBetween, GUIDE, GUIDE_CITATION, VOLUME_ADJUST_METHOD, volumeAdjust } from "../core/longitudinal";
import { mismatches, type SavedRecord } from "../core/report";
import { PAIR_METHOD, partnerProblems } from "../core/respiratory";
import { Refusal, sessionFor, type Session } from "../host/session";

/** 経時比較で返す記録の数の上限（結果を 4 KB に収める。新しい方から）。 */
const HISTORY_MAX = 12;

function open(host: PluginHost): Session {
  const h = host as Viewer2DPluginHost;
  const target = h.getTargets().find((x) => x.kind === "image");
  if (!target) throw new Refusal("tile-closed");
  return sessionFor(h, target);
}

const round = (v: number, d = 2) => Number(v.toFixed(d));

function summary(session: Session, d: DensityResult, withNorm = false) {
  const s = session.s;
  const n = withNorm ? s.norm?.report : undefined;
  return {
    ok: true,
    researchUseOnly: true,
    threshold: `${d.threshold.operator} ${d.threshold.hu} HU`,
    segmentation: s.method,
    visuallyConfirmed: s.confirmed,
    warnings: s.conditionsRead ? warnings(s.conditions) : ["conditions-not-read"],
    flags: s.flags,
    zones: d.zones ? { source: d.zones.source, upperMiddleZmm: round(d.zones.upperMidMm, 1), middleLowerZmm: round(d.zones.midLowerMm, 1) } : null,
    columns: ["region", "laaPercent", "perc15HU", "volumeMl", "meanHU", "gasFraction"],
    rows: d.regions.map((r) => [r.id, round(r.laaPercent), r.perc15, Math.round(r.volumeMl), Math.round(r.meanHu), round(r.gasFraction, 3)]),
    // 再構成関数の正規化をした値（画面で計算したときだけ。原値は上の rows のまま）。本体は深さ 3 までしか返さないので、行は最上位に置く
    ...(n
      ? {
          kernelNormalized: {
            referenceValuesOnly: true,
            method: n.method,
            referenceName: n.reference.name,
            referenceBandEnergiesHU: n.reference.energies.map((e) => round(e)),
            iterations: n.iterations,
            columns: ["region", "laaPercent", "perc15HU"],
          },
          kernelNormalizedRows: n.regions.map((r) => [r.id, round(r.laaPercent), r.perc15]),
        }
      : {}),
  };
}

async function guarded(job: () => Promise<unknown>): Promise<unknown> {
  try {
    return await job();
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.code };
    throw e;
  }
}

export const aiTools: Record<string, (args: Record<string, unknown>, host: PluginHost) => Promise<unknown>> = {
  get_conditions: (_args, host) =>
    guarded(async () => {
      const session = open(host);
      if (!session.s.conditionsRead) await session.loadConditions();
      const c = session.s.conditions;
      return { ok: true, conditions: c, warnings: warnings(c), tracheaAirHU: session.s.tracheaAir ? round(session.s.tracheaAir.meanHu, 1) : null };
    }),

  compute_density: (args, host) =>
    guarded(async () => {
      const session = open(host);
      const hu = typeof args.threshold_hu === "number" ? Math.round(args.threshold_hu) : DEFAULT_THRESHOLD.hu;
      if (hu < -1024 || hu > -500) return { ok: false, reason: "threshold-out-of-range" };
      const threshold: Threshold = { hu, operator: args.operator === "<=" ? "<=" : "<" };
      if (!session.s.conditionsRead) await session.loadConditions().catch(() => {});
      // 抽出済みならそれを使う。無ければ、この PC の中で完結する簡易抽出（画像は外へ送らない）
      if (!session.s.labels) await session.segmentClassic(() => {});
      // 画面の結果があるときは置き換えない
      const d = session.s.density ? await session.preview(threshold, () => {}) : await session.measure(threshold, () => {});
      return summary(session, d);
    }),

  get_results: (_args, host) =>
    guarded(async () => {
      const session = open(host);
      if (!session.s.density) return { ok: false, reason: "not-measured" };
      return summary(session, session.s.density, true);
    }),

  // 保存した記録と今回の値の経時比較。検査日は返さず、基準の時点からの日数を返す
  get_history: (_args, host) =>
    guarded(async () => {
      const session = open(host);
      const { records, current, baseline } = await session.history();
      const others = records.filter((r) => r.seriesUid !== session.target.seriesUid);
      const all = [...others.map((r) => ({ r, isCurrent: false })), ...(current ? [{ r: current, isCurrent: true }] : [])];
      const shown = all.slice(-HISTORY_MAX);
      const of = (r: SavedRecord, key: "laaPercent" | "perc15" | "volumeMl") => r.regions.find((x) => x.id === "all")?.[key];
      const num = (v: number | null | undefined, d: number) => (typeof v === "number" && Number.isFinite(v) ? round(v, d) : null);
      const g = current && baseline ? changeGuide(baseline, current) : null;
      return {
        ok: true,
        researchUseOnly: true,
        records: all.length,
        returned: shown.length,
        hasBaseline: !!baseline,
        method: VOLUME_ADJUST_METHOD,
        note: "perc15VolumeAdjustedHU = (Perc15 + 1000) x (lung volume / baseline lung volume) - 1000, assuming constant lung mass; null when settings differ from the baseline or the record lacks lung volume. No judgment of progression is made.",
        columns: ["daysFromBaseline", "isBaseline", "isCurrent", "threshold", "laaPercent", "perc15HU", "volumeMl", "perc15VolumeAdjustedHU", "differsFromBaseline"],
        rows: shown.map(({ r, isCurrent }) => [
          baseline ? daysBetween(baseline.studyDate, r.studyDate) : null, r === baseline, isCurrent, `${r.threshold.operator} ${r.threshold.hu} HU`,
          num(of(r, "laaPercent"), 2), num(of(r, "perc15"), 0), num(of(r, "volumeMl"), 0),
          baseline && comparable(baseline, r) ? num(volumeAdjust(r, baseline)?.perc15Hu, 1) : null,
          baseline ? mismatches(baseline, r).join(", ") : "",
        ]),
        // 今回 − 基準（条件が同じときだけ）。目安は文書の主張値で、文書自身がまだ実証されていないと書いている
        currentMinusBaseline: g
          ? { perc15RawHU: g.perc15RawDiffHu, perc15VolumeAdjustedHU: round(g.perc15AdjustedDiffHu, 1), laaPercentPoints: num(g.laaDiffPoints, 2), volumeRatio: round(g.volumeRatio, 3) }
          : null,
        guide: { source: `${GUIDE_CITATION}; claims not yet demonstrated`, perc15RawHU: GUIDE.perc15RawHu, perc15VolumeAdjustedHU: GUIDE.perc15AdjustedHu, laaPercentPointsAtMinus950HU: GUIDE.laaPercentPoints },
      };
    }),

  // 吸気・呼気の組の指標。検査日・UID は返さない
  get_respiratory_pair: (_args, host) =>
    guarded(async () => {
      const session = open(host);
      if (!session.s.density) return { ok: false, reason: "not-measured" };
      const { current, candidates, partner, report } = await session.pair();
      const base = { researchUseOnly: true, method: PAIR_METHOD, phase: current?.phase ?? null };
      if (!current?.phase) return { ok: false, reason: "phase-not-assigned", ...base, note: "The reader assigns inspiration or expiration to each series in the plugin window; it is not taken from image attributes." };
      if (!partner) return { ok: false, reason: candidates.length ? "partner-not-chosen" : "no-partner-record", ...base, candidateRecords: candidates.length, pairableRecords: candidates.filter((c) => !c.problems.length).length };
      if (!report) return { ok: false, reason: "not-pairable", ...base, problems: partnerProblems(current, partner).join(", ") };
      return {
        ok: true,
        ...base,
        threshold: `${report.threshold.operator} ${report.threshold.hu} HU`,
        note: "expLowPercent = percent of lung voxels below the threshold on the expiratory scan; expInspMeanRatio = mean lung HU (expiration) / mean lung HU (inspiration). No registration. No judgment of normal or abnormal is made.",
        sameStudyDate: report.sameStudyDate,
        expVolumeNotSmaller: report.expVolumeNotSmaller,
        columns: ["region", "inspVolumeMl", "inspMeanHU", "expVolumeMl", "expMeanHU", "expLowPercent", "expInspMeanRatio"],
        rows: report.regions.map((x) => [x.id, round(x.inspVolumeMl, 0), round(x.inspMeanHu, 1), round(x.expVolumeMl, 0), round(x.expMeanHu, 1), round(x.expLowPercent, 2), round(x.meanRatio, 3)]),
      };
    }),

  get_histogram: (_args, host) =>
    guarded(async () => {
      const session = open(host);
      const d = session.s.density;
      if (!d) return { ok: false, reason: "not-measured" };
      const lung = d.regions[0]!.voxels;
      const edges = Array.from({ length: 13 }, (_, i) => -1050 + i * 50);
      const percent = edges.map((lo, i) => {
        const from = i === 0 ? 0 : lo - HIST_MIN;
        const to = i === edges.length - 1 ? d.histogram.length : lo + 50 - HIST_MIN;
        let n = 0;
        for (let b = from; b < to; b++) n += d.histogram[b]!;
        return round((100 * n) / lung);
      });
      return { ok: true, binStartHU: edges, note: "first and last bins include all values below / above", percent };
    }),
};
