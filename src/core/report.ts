/** 結果の記録と、CSV・SR・前回比較。患者の名前・ID は含めない（印刷用のレポートは reportHtml.ts）。 */
import type { SrMeasurementGroup } from "../../graphy-plugin";
import type { Conditions, Warning } from "./conditions";
import type { DensityResult, RegionStats, SliceSide, Threshold } from "./indices";
import { SCORE_SITES, type Scores, totalScore } from "./visualScore";
import type { TracheaAir } from "./tracheaAir";

export type Method = "lobes-ai" | "classic" | "imported";

export interface Provenance {
  pluginVersion: string;
  method: Method;
  /** 例: "TotalSegmentator 2.18.0 (total + lung_vessels), cpu" */
  methodDetail: string;
  visuallyConfirmed: boolean;
  voxelMm: [number, number, number];
}

export interface LevelRow {
  level: "upper" | "middle" | "lower";
  sliceNumber: number;
  right: SliceSide;
  left: SliceSide;
  total: SliceSide;
}

export interface Report {
  density: DensityResult;
  provenance: Provenance;
  conditions: Conditions;
  warnings: Warning[];
  tracheaAir: TracheaAir | null;
  levels: LevelRow[];
  scores: Scores;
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

export function toCsv(r: Report): string {
  const lines = [["region", "voxels", "volume_mL", "laa_volume_mL", "laa_percent", "perc15_HU", "perc1_HU", "mean_HU"].join(",")];
  for (const x of r.density.regions) {
    lines.push([q(REGION_NAMES[x.id]?.en ?? x.id), x.voxels, f(x.volumeMl, 1), f(x.laaVolumeMl, 1), f(x.laaPercent), x.perc15, x.perc1, f(x.meanHu, 1)].join(","));
  }
  if (r.levels.length) {
    lines.push("", ["level", "slice", "side", "lung_area_cm2", "laa_area_cm2", "laa_percent"].join(","));
    for (const l of r.levels) {
      for (const side of ["right", "left", "total"] as const) {
        lines.push([l.level, l.sliceNumber, side, f(l[side].lungAreaCm2), f(l[side].laaAreaCm2), f(l[side].laaPercent)].join(","));
      }
    }
  }
  const total = totalScore(r.scores);
  if (total !== null) {
    lines.push("", "visual_score_site,score", ...SCORE_SITES.map((s) => `${s},${r.scores[s]}`), `total,${total}`);
  }
  const p = r.provenance;
  lines.push(
    "",
    `# research use only - not for diagnosis`,
    `# threshold: ${thresholdText(r.density.threshold)}`,
    `# percentile: nearest-rank on integer HU`,
    `# segmentation: ${p.method} (${p.methodDetail}); visually confirmed: ${p.visuallyConfirmed ? "yes" : "no"}`,
    `# voxel_mm: ${p.voxelMm.map((v) => v.toFixed(3)).join(" x ")}`,
    `# acquisition: ${conditionsText(r.conditions)}`,
    `# warnings: ${r.warnings.join(" ") || "none"}`,
    `# trachea_air_HU: ${r.tracheaAir ? `${f(r.tracheaAir.meanHu, 1)} (SD ${f(r.tracheaAir.sdHu, 1)}, n=${r.tracheaAir.voxels})` : "not measured"}`,
    `# plugin: vis-lung-density ${p.pluginVersion}`,
  );
  return "﻿" + lines.join("\r\n") + "\r\n";
}

const HU_UCUM = "[hnsf'U]";

export function srGroups(r: Report, seriesUid: string): SrMeasurementGroup[] {
  const name = `LAA% (${thresholdText(r.density.threshold)})`;
  const groups: SrMeasurementGroup[] = r.density.regions.map((x) => ({
    trackingId: `lung ${x.id}`,
    findingText: REGION_NAMES[x.id]?.en ?? x.id,
    seriesInstanceUid: seriesUid,
    measurements: [
      { type: "percent", name, value: x.laaPercent },
      { type: "volume", value: x.volumeMl, unit: "mL" },
      { type: "meanValue", value: x.meanHu, unit: HU_UCUM },
    ],
  }));
  const total = totalScore(r.scores);
  if (total !== null) {
    groups.push({
      trackingId: "visual emphysema score",
      findingText: "visual emphysema score, 6 zones (entered by the reader)",
      seriesInstanceUid: seriesUid,
      measurements: [{ type: "score", name: "visual emphysema score (0-24)", value: total }],
    });
  }
  for (const l of r.levels) {
    const measurements = (["total", "right", "left"] as const).flatMap((side) => {
      const v = l[side].laaPercent;
      return v === null ? [] : [{ type: "percent" as const, name: `${name} ${side}`, value: v }];
    });
    if (measurements.length) {
      groups.push({ trackingId: `level ${l.level}`, findingText: `${l.level} level, slice ${l.sliceNumber}`, seriesInstanceUid: seriesUid, measurements });
    }
  }
  return groups;
}

export function srFindings(r: Report, reader = ""): { label: string; text: string }[] {
  const perc = r.density.regions.filter((x) => ["all", "right", "left"].includes(x.id))
    .map((x) => `${REGION_NAMES[x.id]!.en}: Perc15 ${x.perc15} HU, Perc1 ${x.perc1} HU`).join("; ");
  const p = r.provenance;
  return [
    { label: "Percentile density", text: perc },
    { label: "Segmentation", text: `${p.method} (${p.methodDetail}); visually confirmed: ${p.visuallyConfirmed ? "yes" : "no"}` },
    { label: "Acquisition", text: conditionsText(r.conditions) },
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
  regions: Pick<RegionStats, "id" | "laaPercent" | "perc15" | "volumeMl">[];
}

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
    regions: r.density.regions.map(({ id, laaPercent, perc15, volumeMl }) => ({ id, laaPercent, perc15, volumeMl })),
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

/** 2 つの記録の前提の違い。空でなければ、差を経時変化として読めない。 */
export function mismatches(a: SavedRecord, b: SavedRecord): string[] {
  const out: string[] = [];
  const pairs: Array<[string, unknown, unknown]> = [
    ["threshold", thresholdText(a.threshold), thresholdText(b.threshold)],
    ["segmentation", a.method, b.method],
    ["plugin version", a.pluginVersion, b.pluginVersion],
    ["manufacturer", a.conditions.manufacturer, b.conditions.manufacturer],
    ["model", a.conditions.model, b.conditions.model],
    ["kernel", a.conditions.kernel, b.conditions.kernel],
    ["slice thickness", a.conditions.sliceThicknessMm, b.conditions.sliceThicknessMm],
    ["kVp", a.conditions.kvp, b.conditions.kvp],
  ];
  for (const [name, x, y] of pairs) if (x !== y || x === null) out.push(x === y ? `${name} (unknown)` : name);
  return out;
}
