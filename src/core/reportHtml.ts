/**
 * 印刷用のレポート（A4）の HTML。本体の `renderPdf` は JavaScript を動かさず外部を読まないので、
 * 図は `data:` と埋め込みの SVG だけで作る。患者の情報はここで初めて他の結果と合わせる。
 */
import { flagText, type Tr, warningText } from "../ui/text";
import type { PatientInfo } from "./patient";
import { REGION_NAMES, type Report, thresholdText } from "./report";
import { SCORE_SITES, totalScore } from "./visualScore";
import type { LevelName } from "../host/session";

export interface ReportDocument {
  report: Report;
  patient: PatientInfo;
  /** 抽出の注意（`touches-fov-edge` など）。 */
  flags: string[];
  /** 指定した断面の画像（PNG の data URL）。 */
  levelImages: Partial<Record<LevelName, string>>;
  findings: string;
  author: string;
  createdAt: string;
}

export const esc = (s: string): string =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const num = (v: number | null | undefined, d = 1): string =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(d).replace(/^-(?=[0.]+$)/, "");

const LEVEL_NAMES: Record<LevelName, [string, string]> = {
  upper: ["上肺野", "Upper"], middle: ["中肺野", "Middle"], lower: ["下肺野", "Lower"],
};

const SITE_NAMES: Record<string, [string, string]> = {
  "right-upper": ["右 上", "R upper"], "right-middle": ["右 中", "R middle"], "right-lower": ["右 下", "R lower"],
  "left-upper": ["左 上", "L upper"], "left-middle": ["左 中", "L middle"], "left-lower": ["左 下", "L lower"],
};

const SEX: Record<string, [string, string]> = { M: ["男性", "Male"], F: ["女性", "Female"], O: ["その他", "Other"] };

function table(head: string[], rows: string[][], cls = "num"): string {
  const tr = (cells: string[], tag: string) => `<tr>${cells.map((c) => `<${tag}>${esc(c)}</${tag}>`).join("")}</tr>`;
  return `<table class="${cls}"><thead>${tr(head, "th")}</thead><tbody>${rows.map((r) => tr(r, "td")).join("")}</tbody></table>`;
}

function histogramSvg(r: Report): string {
  const lo = -1050;
  const hi = -500;
  const bins = Array.from(r.density.histogram.slice(lo + 1100, hi + 1100));
  const max = Math.max(1, ...bins);
  const w = 660;
  const x = (hu: number) => ((hu - lo) / (hi - lo)) * w;
  const bars = bins.map((n, i) => `<rect x="${(i / bins.length) * w}" y="${110 - (n / max) * 100}" width="${w / bins.length + 0.3}" height="${(n / max) * 100}"/>`).join("");
  let ticks = "";
  for (let v = -1000; v <= hi; v += 100) ticks += `<text x="${x(v)}" y="124" text-anchor="middle">${v}</text>`;
  const th = x(r.density.threshold.hu);
  return `<svg viewBox="-16 0 ${w + 32} 128" width="100%"><g fill="#44546a">${bars}</g>` +
    `<line x1="${th}" y1="0" x2="${th}" y2="110" stroke="#c00000" stroke-width="1.5"/>` +
    `<text x="${th + 4}" y="10" fill="#c00000">${r.density.threshold.hu} HU</text><line x1="0" y1="110" x2="${w}" y2="110" stroke="#000"/>${ticks}</svg>`;
}

export function reportHtml(t: Tr, d: ReportDocument): string {
  const r = d.report;
  const p = d.patient;
  const none = t("記載なし", "not recorded");
  const lang = t("ja", "en");
  const pairs = (items: [string, string | null][]) =>
    `<table class="kv">${items.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v ?? none)}</td></tr>`).join("")}</table>`;
  const sex = p.sex ? (SEX[p.sex] ? t(...SEX[p.sex]!) : p.sex) : null;
  const c = r.conditions;
  const unit = (v: number | null, u: string) => (v === null ? null : `${v} ${u}`);
  const warnings = [...r.warnings.map((w) => warningText(t, w)), ...d.flags.map((f) => flagText(t, f))];
  const regions = r.density.regions.map((x) => [
    t(REGION_NAMES[x.id]?.ja ?? x.id, REGION_NAMES[x.id]?.en ?? x.id),
    num(x.volumeMl, 0), num(x.laaVolumeMl, 0), num(x.laaPercent), String(x.perc15), String(x.perc1), num(x.meanHu, 0),
  ]);
  const images = r.levels.map((l) => {
    const url = d.levelImages[l.level];
    const caption = `${t(...LEVEL_NAMES[l.level])}（${t(`${l.sliceNumber} 枚目`, `slice ${l.sliceNumber}`)}）`;
    return url ? `<figure><img src="${esc(url)}" alt=""><figcaption>${esc(caption)}</figcaption></figure>` : "";
  }).join("");
  const levelRows = r.levels.flatMap((l) => (["right", "left", "total"] as const).map((side) => [
    `${t(...LEVEL_NAMES[l.level])} ${{ right: t("右", "right"), left: t("左", "left"), total: t("計", "total") }[side]}`,
    num(l[side].lungAreaCm2), num(l[side].laaAreaCm2), num(l[side].laaPercent),
  ]));
  const total = totalScore(r.scores);
  const prov = r.provenance;
  const method = {
    "lobes-ai": t("AI による肺葉の分割", "AI lobe segmentation"),
    classic: t("しきい値による簡易抽出", "threshold-based extraction"),
    imported: t("取り込んだマスク", "imported masks"),
  }[prov.method];

  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><style>
@page { size: A4; margin: 14mm 13mm; }
body { font-family: "Noto Sans JP", "Noto Sans CJK JP", "Yu Gothic", "Meiryo", "Hiragino Sans", sans-serif; font-size: 9.5pt; color: #000; margin: 0; }
h1 { font-size: 15pt; margin: 0 0 2mm; }
h2 { font-size: 11pt; border-bottom: 1px solid #000; margin: 4mm 0 2mm; break-after: avoid; }
.research { border: 1.5px solid #c00000; color: #c00000; padding: 1.5mm 3mm; font-weight: bold; }
.unconfirmed { background: #c00000; color: #fff; padding: 1.5mm 3mm; margin-top: 2mm; font-size: 12pt; font-weight: bold; }
.cols { display: flex; gap: 6mm; } .cols > * { flex: 1; }
table { border-collapse: collapse; width: 100%; break-inside: avoid; }
th, td { border: 1px solid #999; padding: 0.7mm 2mm; text-align: left; vertical-align: top; }
th { background: #eee; font-weight: bold; }
.num td + td { text-align: right; }
.kv th { width: 34%; }
.figures { display: flex; gap: 3mm; break-inside: avoid; } figure { margin: 0 0 2mm; flex: 1; } figure img { width: 100%; max-width: 60mm; display: block; }
.text { white-space: pre-wrap; }
ul { margin: 1mm 0; padding-left: 5mm; }
svg text { font-size: 10px; }
</style></head><body>
<h1>${esc(t("CT 肺野の低吸収域解析レポート", "CT lung low-attenuation analysis report"))}</h1>
<div class="research">${esc(t("研究・教育用。診断には使わない。", "For research and education only. Not for diagnosis."))}</div>
${prov.visuallyConfirmed ? "" : `<div class="unconfirmed">${esc(t("目視未確認: 肺野の抽出は目で確かめられていません。", "NOT visually confirmed: the lung segmentation has not been checked."))}</div>`}
<div class="cols">
<div><h2>${esc(t("患者", "Patient"))}</h2>${pairs([
    [t("氏名", "Name"), p.name], [t("患者 ID", "Patient ID"), p.id], [t("生年月日", "Birth date"), p.birthDate], [t("性別", "Sex"), sex],
  ])}</div>
<div><h2>${esc(t("検査", "Study"))}</h2>${pairs([
    [t("検査日", "Study date"), p.studyDate], [t("検査の説明", "Description"), p.studyDescription], [t("受付番号", "Accession no."), p.accessionNumber],
    [t("施設名", "Institution"), p.institution], [t("シリーズ", "Series"), p.seriesDescription],
  ])}</div>
</div>
<h2>${esc(t("撮影条件", "Acquisition"))}</h2>
${pairs([
    [t("装置", "Scanner"), [c.manufacturer, c.model].filter(Boolean).join(" ") || null], [t("再構成関数", "Kernel"), c.kernel],
    [t("スライス厚", "Slice thickness"), unit(c.sliceThicknessMm, "mm")], [t("管電圧", "kVp"), unit(c.kvp, "kV")],
    ["CTDIvol", unit(c.ctdiVolMgy, "mGy")], [t("造影剤", "Contrast agent"), c.contrastAgent],
  ])}
${warnings.length ? `<ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
<h2>${esc(t("結果", "Results"))}（${esc(t("低吸収域", "LAA"))} ${esc(thresholdText(r.density.threshold))}）</h2>
${table([t("領域", "Region"), t("容積 mL", "Volume mL"), t("低吸収域 mL", "LAA mL"), t("低吸収域 %", "LAA %"), "Perc15 HU", "Perc1 HU", t("平均 HU", "Mean HU")], regions)}
<h2>${esc(t("CT 値の分布（全肺）", "HU histogram (both lungs)"))}</h2>
${histogramSvg(r)}
<h2>${esc(t("3 断面", "Three levels"))}</h2>
${r.levels.length
    ? `<div class="figures">${images}</div>${table([t("断面・側", "Level / side"), t("肺の面積 cm²", "Lung cm²"), t("低吸収域 cm²", "LAA cm²"), t("低吸収域 %", "LAA %")], levelRows)}`
    : `<p>${esc(t("断面は指定されていません。", "No level was chosen."))}</p>`}
${total === null ? "" : `<h2>${esc(t("視覚スコア（読影者の入力）", "Visual score (reader input)"))}</h2>
${table([...SCORE_SITES.map((s) => t(...SITE_NAMES[s]!)), t("合計 / 24", "Total / 24")], [[...SCORE_SITES.map((s) => String(r.scores[s])), String(total)]], "")}`}
${d.findings.trim() ? `<h2>${esc(t("所見", "Findings"))}</h2><div class="text">${esc(d.findings.trim())}</div>` : ""}
<h2>${esc(t("方法", "Method"))}</h2>
${pairs([
    [t("肺野の抽出", "Segmentation"), `${method}（${prov.methodDetail}）`],
    [t("目視確認", "Visually confirmed"), prov.visuallyConfirmed ? t("済み", "yes") : t("していない", "no")],
    [t("低吸収域のしきい値", "LAA threshold"), thresholdText(r.density.threshold)],
    [t("パーセンタイル", "Percentile"), t("整数の CT 値に対する最近順位法", "nearest rank on integer HU")],
    [t("ボクセル", "Voxel"), `${prov.voxelMm.map((v) => v.toFixed(3)).join(" × ")} mm`],
    [t("気管内の空気", "Tracheal air"), r.tracheaAir ? `${num(r.tracheaAir.meanHu)} HU（SD ${num(r.tracheaAir.sdHu)}）` : t("測定していない", "not measured")],
    [t("プラグイン", "Plugin"), `vis-lung-density ${prov.pluginVersion}`],
    [t("作成日時", "Created"), d.createdAt],
    ...(d.author.trim() ? ([[t("作成者", "Author"), d.author.trim()]] as [string, string][]) : []),
  ])}
</body></html>`;
}
