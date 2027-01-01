/**
 * AI アシスタント・外部 AI クライアント向けのツール。すべて読み取り（保存・表示・外部への送信はしない）。
 * 患者の名前・ID・検査日・シリーズの説明は返さない。戻り値は深さ 3・4 KB 以内。
 */
import type { PluginHost, Viewer2DPluginHost } from "../../graphy-plugin";
import { warnings } from "../core/conditions";
import { DEFAULT_THRESHOLD, HIST_MIN, type DensityResult, type Threshold } from "../core/indices";
import { Refusal, sessionFor, type Session } from "../host/session";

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
