/** 結果の記録と、CSV・SR・前回比較。患者の名前・ID は含めない（印刷用のレポートは reportHtml.ts）。 */
import type { SrMeasurementGroup } from "../../graphy-plugin";
import type { Conditions, Warning } from "./conditions";
import type { DensityResult, Operator, RegionStats, Threshold } from "./indices";
import { NORM_CITATION } from "./kernelNorm";
import type { NormReference } from "./normReference";
import type { TracheaAir } from "./tracheaAir";
import type { ZoneBoundaries } from "./zones";

export type Method = "lobes-ai" | "lobes-orch" | "classic" | "imported";

export interface Provenance {
  pluginVersion: string;
  method: Method;
  /** 例: "TotalSegmentator 2.18.0 (total + lung_vessels), cpu" */
  methodDetail: string;
  visuallyConfirmed: boolean;
  voxelMm: [number, number, number];
}

/** 再構成関数の正規化をした値（参考値）。原値は置き換えない。 */
export interface NormReport {
  /** 方法の名前（計算の中身を変えたら変わる）。 */
  method: string;
  reference: Pick<NormReference, "name" | "energies" | "manufacturer" | "model" | "kernel" | "sliceThicknessMm" | "pixelMm">;
  iterations: number;
  regions: Pick<RegionStats, "id" | "laaPercent" | "perc15">[];
}

/** 経時比較の容量補正（基準の時点の肺容積へ換算した Perc15）。基準の記録があるときだけ。原値は置き換えない。 */
export interface FollowupReport {
  method: string;
  baseline: { studyDate: string | null; volumeMl: number; perc15: number };
  /** 基準の検査日から今回の検査日までの日数（どちらかの日付が無ければ null）。CSV には検査日を書かず、これを書く。 */
  daysFromBaseline: number | null;
  /** 全肺・右肺・左肺（計算できた領域だけ）。 */
  regions: { id: string; densityGl: number; perc15Hu: number }[];
  /** 基準と条件が同じか。違えば、値は換算しただけで、差を経時変化として読めない。 */
  comparable: boolean;
}

/** 呼吸の相。利用者がシリーズごとに選ぶ（画像の属性からは決めない）。 */
export type Phase = "inspiration" | "expiration";

/** 吸気・呼気の組の指標。組にできる相手の記録があるときだけ。判定の語は持たない。 */
export interface RespiratoryReport {
  method: string;
  /** 今回のシリーズの相（相手は反対の相）。 */
  currentPhase: Phase;
  /** 呼気の低吸収域のしきい値（HU と「未満・以下」）。 */
  threshold: Threshold;
  /** 全肺・右肺・左肺と、両方にある肺葉。 */
  regions: { id: string; inspVolumeMl: number; inspMeanHu: number; expVolumeMl: number; expMeanHu: number; expLowPercent: number; meanRatio: number }[];
  sameStudyDate: boolean;
  /** 全肺で、呼気の肺容積が吸気以上（相の指定が逆かもしれない）。 */
  expVolumeNotSmaller: boolean;
}

export interface Report {
  density: DensityResult;
  /** 呼吸の相（指定なしなら無い）と、呼気のしきい値の「未満・以下」（無ければ未満）。 */
  phase?: Phase;
  expOperator?: Operator;
  /** 組にできる相手の記録が無ければ無い。 */
  respiratory?: RespiratoryReport;
  /** 基準の記録が無ければ無い。 */
  followup?: FollowupReport;
  /** 正規化していなければ無い。 */
  normalized?: NormReport;
  provenance: Provenance;
  conditions: Conditions;
  warnings: Warning[];
  tracheaAir: TracheaAir | null;
}

export const REGION_NAMES: Record<string, { ja: string; en: string }> = {
  all: { ja: "全肺", en: "both lungs" },
  right: { ja: "右肺", en: "right lung" },
  left: { ja: "左肺", en: "left lung" },
  RUL: { ja: "右上葉", en: "right upper lobe" },
  RML: { ja: "右中葉", en: "right middle lobe" },
  RLL: { ja: "右下葉", en: "right lower lobe" },
  LUL: { ja: "左上葉", en: "left upper lobe" },
  LLL: { ja: "左下葉", en: "left lower lobe" },
  "right-upper": { ja: "右 上肺野", en: "right upper zone" },
  "right-middle": { ja: "右 中肺野", en: "right middle zone" },
  "right-lower": { ja: "右 下肺野", en: "right lower zone" },
  "left-upper": { ja: "左 上肺野", en: "left upper zone" },
  "left-middle": { ja: "左 中肺野", en: "left middle zone" },
  "left-lower": { ja: "左 下肺野", en: "left lower zone" },
};

export const thresholdText = (t: Threshold): string => `${t.operator} ${t.hu} HU`;

const f = (v: number | null | undefined, digits = 2): string => (v === null || v === undefined || !Number.isFinite(v) ? "" : v.toFixed(digits));
const q = (s: string): string => (/[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);

export function conditionsText(c: Conditions): string {
  const u = (v: string | number | null, unit = "") => (v === null ? "unknown" : `${v}${unit}`);
  return `manufacturer=${u(c.manufacturer)}; model=${u(c.model)}; kernel=${u(c.kernel)}; thickness=${u(c.sliceThicknessMm, " mm")}; ` +
    `kVp=${u(c.kvp)}; CTDIvol=${u(c.ctdiVolMgy, " mGy")}; contrast=${c.contrastAgent ?? "not recorded"}`;
}

/** 肺野の境界の説明（英語。CSV と SR に書く）。 */
export function zonesText(z: ZoneBoundaries | null): string {
  if (!z) return "not defined (no lung)";
  const how = z.source === "manual" ? "set manually" : "equal thirds of the craniocaudal extent of both lungs (default)";
  return `${how}; upper/middle boundary z=${z.upperMidMm.toFixed(1)} mm, middle/lower boundary z=${z.midLowerMm.toFixed(1)} mm (LPS z)`;
}

/** 正規化の方法の説明（英語。CSV と SR に書く）。 */
export function normText(n: NormReport): string {
  const ref = n.reference;
  const u = (v: string | number | null, unit = "") => (v === null ? "unknown" : `${v}${unit}`);
  return `${n.method}; band energies matched to reference "${ref.name}" [${ref.energies.map((e) => e.toFixed(2)).join(", ")}] HU ` +
    `(manufacturer=${u(ref.manufacturer)}; model=${u(ref.model)}; kernel=${u(ref.kernel)}; thickness=${u(ref.sliceThicknessMm, " mm")}; pixel=${ref.pixelMm.toFixed(3)} mm); ` +
    `iterations=${n.iterations}; band decomposition after ${NORM_CITATION} (its reference values are not used); reference values only, original values are reported alongside`;
}

/** 容量補正の方法の説明（英語。CSV と SR に書く）。 */
export function followupText(u: FollowupReport, withDate = true): string {
  const when = withDate ? `study date ${u.baseline.studyDate ?? "unknown"}` : u.daysFromBaseline === null ? "interval unknown" : `${u.daysFromBaseline} days before this study`;
  return `${u.method}; density (Perc15 + 1000 g/L) x (lung volume / baseline lung volume), assuming constant lung mass; ` +
    `baseline: ${when}, lung volume ${u.baseline.volumeMl.toFixed(0)} mL, Perc15 ${u.baseline.perc15} HU; ` +
    `${u.comparable ? "same acquisition and analysis settings as the baseline" : "settings differ from the baseline: not comparable as change over time"}; original values are reported alongside`;
}

/** 吸気・呼気の組の方法の説明（英語。CSV と SR に書く）。 */
export function pairText(p: RespiratoryReport): string {
  return `${p.method}; expiratory low attenuation = percent of lung voxels ${p.threshold.operator} ${p.threshold.hu} HU on the expiratory scan; ` +
    `ratio = mean lung HU (expiration) / mean lung HU (inspiration); this series: ${p.currentPhase} (assigned by the reader, not from image attributes); no registration; ` +
    `${p.sameStudyDate ? "same study date" : "study dates differ or are unknown"}` +
    `${p.expVolumeNotSmaller ? "; expiratory lung volume is not smaller than inspiratory: check the phase assignment" : ""}; no judgment of normal or abnormal is made`;
}

export function toCsv(r: Report): string {
  const n = r.normalized;
  const u = r.followup;
  const byId = new Map(n?.regions.map((x) => [x.id, x]));
  const adjusted = new Map(u?.regions.map((x) => [x.id, x]));
  const lines = [["region", "voxels", "volume_mL", "laa_volume_mL", "laa_percent", "perc15_HU", "perc1_HU", "mean_HU", "gas_fraction", ...(n ? ["laa_percent_kernel_normalized", "perc15_HU_kernel_normalized"] : []), ...(u ? ["perc15_HU_volume_adjusted"] : [])].join(",")];
  for (const x of r.density.regions) {
    const nx = byId.get(x.id);
    lines.push([q(REGION_NAMES[x.id]?.en ?? x.id), x.voxels, f(x.volumeMl, 1), f(x.laaVolumeMl, 1), f(x.laaPercent), x.perc15, x.perc1, f(x.meanHu, 1), f(x.gasFraction, 4),
      ...(n ? [f(nx?.laaPercent), nx ? String(nx.perc15) : ""] : []), ...(u ? [f(adjusted.get(x.id)?.perc15Hu, 1)] : [])].join(","));
  }
  const pair = r.respiratory;
  if (pair) {
    lines.push("", ["pair_region", "insp_volume_mL", "insp_mean_HU", "exp_volume_mL", "exp_mean_HU", `exp_percent_${pair.threshold.operator === "<" ? "below" : "at_or_below"}_minus${-pair.threshold.hu}HU`, "exp_insp_mean_HU_ratio"].join(","));
    for (const x of pair.regions) lines.push([q(REGION_NAMES[x.id]?.en ?? x.id), f(x.inspVolumeMl, 1), f(x.inspMeanHu, 1), f(x.expVolumeMl, 1), f(x.expMeanHu, 1), f(x.expLowPercent), f(x.meanRatio, 3)].join(","));
  }
  const p = r.provenance;
  lines.push(
    "",
    `# research use only - not for diagnosis`,
    `# threshold: ${thresholdText(r.density.threshold)}`,
    `# percentile: nearest-rank on integer HU`,
    `# gas_fraction: mean of voxel HU / -1000 over the lung (unitless)`,
    `# segmentation: ${p.method} (${p.methodDetail}); visually confirmed: ${p.visuallyConfirmed ? "yes" : "no"}`,
    `# zones: ${zonesText(r.density.zones)}`,
    `# voxel_mm: ${p.voxelMm.map((v) => v.toFixed(3)).join(" x ")}`,
    `# acquisition: ${conditionsText(r.conditions)}`,
    `# warnings: ${r.warnings.join(" ") || "none"}`,
    `# trachea_air_HU: ${r.tracheaAir ? `${f(r.tracheaAir.meanHu, 1)} (SD ${f(r.tracheaAir.sdHu, 1)}, n=${r.tracheaAir.voxels})` : "not measured"}`,
    ...(n ? [`# kernel_normalization: ${normText(n)}`] : []),
    // CSV には検査日を書かない（患者の情報を入れない決まり）。基準は今回の検査からの日数で示す
    ...(u ? [`# volume_adjustment: ${followupText(u, false)}`] : []),
    ...(r.phase ? [`# respiratory_phase: ${r.phase} (assigned by the reader)`] : []),
    ...(pair ? [`# respiratory_pair: ${pairText(pair)}`] : []),
    `# plugin: vis-lung-density ${p.pluginVersion}`,
  );
  return "﻿" + lines.join("\r\n") + "\r\n";
}

const HU_UCUM = "[hnsf'U]";

export function srGroups(r: Report, seriesUid: string): SrMeasurementGroup[] {
  const name = `LAA% (${thresholdText(r.density.threshold)})`;
  const byId = new Map(r.normalized?.regions.map((x) => [x.id, x]));
  const groups: SrMeasurementGroup[] = r.density.regions.map((x) => ({
    trackingId: `lung ${x.id}`,
    findingText: REGION_NAMES[x.id]?.en ?? x.id,
    seriesInstanceUid: seriesUid,
    measurements: [
      { type: "percent", name, value: x.laaPercent },
      { type: "volume", value: x.volumeMl, unit: "mL" },
      { type: "meanValue", value: x.meanHu, unit: HU_UCUM },
      ...(byId.has(x.id) ? [{ type: "percent" as const, name: `${name}, kernel-normalized (reference only)`, value: byId.get(x.id)!.laaPercent }] : []),
    ],
  }));
  return groups;
}

export function srFindings(r: Report, reader = ""): { label: string; text: string }[] {
  const perc = r.density.regions.filter((x) => ["all", "right", "left"].includes(x.id))
    .map((x) => `${REGION_NAMES[x.id]!.en}: Perc15 ${x.perc15} HU, Perc1 ${x.perc1} HU`).join("; ");
  const p = r.provenance;
  return [
    { label: "Percentile density", text: perc },
    { label: "Segmentation", text: `${p.method} (${p.methodDetail}); visually confirmed: ${p.visuallyConfirmed ? "yes" : "no"}` },
    { label: "Zones", text: zonesText(r.density.zones) },
    { label: "Acquisition", text: conditionsText(r.conditions) },
    ...(r.normalized
      ? [{
          label: "Kernel normalization",
          text: `${normText(r.normalized)}. ` + r.normalized.regions.filter((x) => ["all", "right", "left"].includes(x.id))
            .map((x) => `${REGION_NAMES[x.id]!.en}: LAA% ${x.laaPercent.toFixed(2)}, Perc15 ${x.perc15} HU`).join("; "),
        }]
      : []),
    ...(r.followup
      ? [{
          label: "Volume adjustment",
          text: `${followupText(r.followup)}. ` + r.followup.regions.map((x) => `${REGION_NAMES[x.id]!.en}: volume-adjusted Perc15 ${x.perc15Hu.toFixed(1)} HU`).join("; "),
        }]
      : []),
    ...(r.respiratory
      ? [{
          label: "Inspiration-expiration pair",
          text: `${pairText(r.respiratory)}. ` + r.respiratory.regions.map((x) =>
            `${REGION_NAMES[x.id]!.en}: expiratory low attenuation ${x.expLowPercent.toFixed(2)} %, expiratory/inspiratory mean lung density ratio ${x.meanRatio.toFixed(3)} ` +
            `(inspiration ${x.inspVolumeMl.toFixed(0)} mL, ${x.inspMeanHu.toFixed(1)} HU; expiration ${x.expVolumeMl.toFixed(0)} mL, ${x.expMeanHu.toFixed(1)} HU)`).join("; "),
        }]
      : []),
    { label: "Note", text: `vis-lung-density ${p.pluginVersion}. Research use only; not for diagnosis.` },
    ...(reader.trim() ? [{ label: "Reader findings", text: reader.trim() }] : []),
  ];
}

// ---- 前回との比較 ----------------------------------------------------------

export interface SavedRecord {
  studyDate: string | null;
  seriesUid: string;
  savedAt: string;
  threshold: Threshold;
  method: Method;
  methodDetail: string;
  pluginVersion: string;
  conditions: Conditions;
  /** meanHu・expLowPercent は古い記録には無い。expLowPercent は −856 HU 未満（expOperator が "<=" なら以下）の割合 [%]。 */
  regions: (Pick<RegionStats, "id" | "laaPercent" | "perc15" | "volumeMl"> & { meanHu?: number; expLowPercent?: number })[];
  /** 呼吸の相（指定なしなら無い）。 */
  phase?: Phase;
  expOperator?: Operator;
  /** 肺野の境界の決め方。古い記録には無い（定義が分からない）。 */
  zoneSource?: ZoneBoundaries["source"];
  /** 再構成関数の正規化をした値（していなければ無い）。 */
  normalized?: NormReport;
}

/** 2 つの記録の正規化後の値を比べられるか（同じ方法・同じ基準の値）。 */
export function sameNormalization(a: NormReport | undefined, b: NormReport | undefined): boolean {
  return !!a && !!b && a.method === b.method && a.reference.energies.length === b.reference.energies.length && a.reference.energies.every((e, i) => e === b.reference.energies[i]);
}

/** −856 HU 未満（operator が "<=" なら以下）の割合 [%]。 */
export const expLowPercent = (x: Pick<RegionStats, "voxels" | "below856Voxels" | "at856Voxels">, operator: Operator): number =>
  (100 * (x.below856Voxels + (operator === "<=" ? x.at856Voxels : 0))) / x.voxels;

export function toRecord(r: Report, studyDate: string | null, seriesUid: string, savedAt: string): SavedRecord {
  return {
    studyDate,
    seriesUid,
    savedAt,
    threshold: r.density.threshold,
    method: r.provenance.method,
    methodDetail: r.provenance.methodDetail,
    pluginVersion: r.provenance.pluginVersion,
    conditions: r.conditions,
    regions: r.density.regions.map((x) => ({ id: x.id, laaPercent: x.laaPercent, perc15: x.perc15, volumeMl: x.volumeMl, meanHu: x.meanHu, expLowPercent: expLowPercent(x, r.expOperator ?? "<") })),
    ...(r.phase ? { phase: r.phase } : {}),
    expOperator: r.expOperator ?? "<",
    ...(r.density.zones ? { zoneSource: r.density.zones.source } : {}),
    ...(r.normalized ? { normalized: r.normalized } : {}),
  };
}

export function parseRecords(json: string | null): SavedRecord[] {
  if (!json) return [];
  const o = JSON.parse(json) as { records?: SavedRecord[] };
  return Array.isArray(o.records) ? o.records : [];
}

/** 同じシリーズの記録は置き換える。 */
export function upsertRecord(records: SavedRecord[], next: SavedRecord): SavedRecord[] {
  return [...records.filter((r) => r.seriesUid !== next.seriesUid), next];
}

/** 2 つの記録の前提の違い。空でなければ、差を経時変化として読めない。片方だけが呼気の組も、経時変化としては読めない。 */
export function mismatches(a: SavedRecord, b: SavedRecord): string[] {
  const out = conditionMismatches(a, b);
  if ((a.phase === "expiration") !== (b.phase === "expiration")) out.push("respiratory phase");
  return out;
}

/** 解析と撮影の条件の違い（呼吸の相は見ない）。 */
export function conditionMismatches(a: SavedRecord, b: SavedRecord): string[] {
  const out: string[] = [];
  const pairs: Array<[string, unknown, unknown]> = [
    ["threshold", thresholdText(a.threshold), thresholdText(b.threshold)],
    ["segmentation", a.method, b.method],
    ["plugin version", a.pluginVersion, b.pluginVersion],
    ["zone definition", a.zoneSource ?? null, b.zoneSource ?? null],
    ["manufacturer", a.conditions.manufacturer, b.conditions.manufacturer],
    ["model", a.conditions.model, b.conditions.model],
    ["kernel", a.conditions.kernel, b.conditions.kernel],
    ["slice thickness", a.conditions.sliceThicknessMm, b.conditions.sliceThicknessMm],
    ["kVp", a.conditions.kvp, b.conditions.kvp],
  ];
  for (const [name, x, y] of pairs) if (x !== y || x === null) out.push(x === y ? `${name} (unknown)` : name);
  return out;
}
