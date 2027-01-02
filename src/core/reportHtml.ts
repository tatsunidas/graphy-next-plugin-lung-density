/**
 * 印刷用のレポート（A4）の HTML。本体の `renderPdf` は JavaScript を動かさず外部を読まないので、
 * 図は `data:` と埋め込みの SVG だけで作る。患者の情報はここで初めて他の結果と合わせる。
 */
import { flagText, type Tr, warningText } from "../ui/text";
import { type PatientInfo, sexLabel } from "./patient";
import { REFERENCES, REFERENCE_THRESHOLD_HU, position } from "./references";
import { followupText, normText, pairText, REGION_NAMES, type Report, thresholdText } from "./report";
import { GAS_STOPS } from "./render";
import type { Plane } from "./planes";

export interface ReportDocument {
  report: Report;
  patient: PatientInfo;
  /** 抽出の注意（`touches-fov-edge` など）。 */
  flags: string[];
  /** MPR のフュージョン（PNG の data URL）。LAA と Gas Fraction の、横断・冠状断・矢状断（図は同じ位置の断面）。 */
  planeImages?: Partial<Record<"laa" | "gas", Partial<Record<Plane, string>>>>;
  findings: string;
  author: string;
  createdAt: string;
}

export const esc = (s: string): string =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const num = (v: number | null | undefined, d = 1): string =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(d).replace(/^-(?=[0.]+$)/, "");

function table(head: string[], rows: string[][], cls = "num"): string {
  const tr = (cells: string[], tag: string) => `<tr>${cells.map((c) => `<${tag}>${esc(c)}</${tag}>`).join("")}</tr>`;
  return `<table class="${cls}"><thead>${tr(head, "th")}</thead><tbody>${rows.map((r) => tr(r, "td")).join("")}</tbody></table>`;
}

function histogramSvg(hist: ArrayLike<number>, thresholdHu: number): string {
  const lo = -1050;
  const hi = -500;
  const bins = Array.from(hist).slice(lo + 1100, hi + 1100);
  const max = Math.max(1, ...bins);
  const w = 660;
  const x = (hu: number) => ((hu - lo) / (hi - lo)) * w;
  const bars = bins.map((n, i) => `<rect x="${(i / bins.length) * w}" y="${110 - (n / max) * 100}" width="${w / bins.length + 0.3}" height="${(n / max) * 100}"/>`).join("");
  let ticks = "";
  for (let v = -1000; v <= hi; v += 100) ticks += `<text x="${x(v)}" y="124" text-anchor="middle">${v}</text>`;
  const th = x(thresholdHu);
  return `<svg viewBox="-16 0 ${w + 32} 128" width="100%"><g fill="#44546a">${bars}</g>` +
    `<line x1="${th}" y1="0" x2="${th}" y2="110" stroke="#c00000" stroke-width="1.5"/>` +
    `<text x="${th + 4}" y="10" fill="#c00000">${thresholdHu} HU</text><line x1="0" y1="110" x2="${w}" y2="110" stroke="#000"/>${ticks}</svg>`;
}

/** Gas Fraction の色の凡例（0.70〜1.00）。 */
function gasLegendSvg(): string {
  const stops = GAS_STOPS.map(([v, c]) => `<stop offset="${((v - 0.7) / 0.3) * 100}%" stop-color="rgb(${c.join(",")})"/>`).join("");
  const ticks = [0.7, 0.8, 0.9, 1.0].map((v) => `<text x="${((v - 0.7) / 0.3) * 200}" y="22" text-anchor="middle">${v.toFixed(2)}</text>`).join("");
  return `<svg viewBox="-12 0 224 26" width="45mm"><defs><linearGradient id="gl">${stops}</linearGradient></defs><rect x="0" y="0" width="200" height="9" fill="url(#gl)" stroke="#999"/>${ticks}</svg>`;
}


function planeSection(t: Tr, d: ReportDocument): string {
  const m = d.planeImages;
  if (!m) return "";
  const names: Record<Plane, string> = { ax: t("横断（Ax）", "Axial"), cor: t("冠状断（Cor）", "Coronal"), sag: t("矢状断（Sag）", "Sagittal") };
  const row = (kind: "laa" | "gas") => `<div class="mips">${(["ax", "cor", "sag"] as const).map((k) => {
    const url = m[kind]?.[k];
    return url ? `<figure><img src="${esc(url)}" alt=""><figcaption>${esc(names[k])}</figcaption></figure>` : "";
  }).join("")}</div>`;
  return `<h2>${esc(t("フュージョン画像（MPR）", "Fusion images (MPR)"))}</h2>
<p class="note">${esc(t("3 つの面は同じ位置を通る断面で、肺のマスクの内側だけに色を付けた。肺野（上・中・下）の境界は点線。",
    "The three planes pass through the same point; colour is applied only inside the lung mask. Dotted lines are the zone (upper / middle / lower) boundaries."))}</p>
<h3>${esc(t(`低吸収域（${thresholdText(d.report.density.threshold)} を黄色）`, `Low-attenuation (${thresholdText(d.report.density.threshold)} in yellow)`))}</h3>${row("laa")}
<h3>Gas Fraction</h3>${gasLegendSvg()}${row("gas")}`;
}

function referenceSection(t: Tr, r: Report): string {
  const th = r.density.threshold;
  const regions = (["all", "right", "left"] as const).map((id) => r.density.regions.find((x) => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x);
  const head = `<h2>${esc(t("参照値との位置づけ（判定ではない）", "Position against reference values (not a judgement)"))}</h2>`;
  const notes = `<p class="note">${esc(t(
    "正常・異常の判定はしない。日本人の健常者の基準値は見つかっていない（日本呼吸器学会のガイドラインは LAA% に正常値は存在しないとしている）。参照集団の撮影条件（全吸気・非造影・人種・不等号の向き）は本検査と違いうる。Gas Fraction と Perc15 には使える参照値が見つかっていない。値は抄録・全文要約からの転記。",
    "No normal/abnormal judgement is made. No reference values for healthy Japanese people were found (the Japanese Respiratory Society guideline states LAA% has no normal value). Acquisition conditions of the reference groups (full inspiration, non-contrast, ethnicity, inequality direction) may differ from this study. No usable reference was found for Gas Fraction or Perc15. Values transcribed from abstracts / summaries."))}</p>`;
  if (th.hu !== REFERENCE_THRESHOLD_HU) {
    return head + `<p>${esc(t(`しきい値が ${thresholdText(th)} のため、参照値（−950 HU）とは比べない。`, `The threshold is ${thresholdText(th)}, so no comparison is made with the references (−950 HU).`))}</p>` + notes;
  }
  const word = { above: t("より上", "above"), below: t("より下", "below"), equal: t("と同じ", "equal to") };
  const rows = regions.flatMap((x) => REFERENCES.map((ref) => {
    const p = position(x.laaPercent, ref, th.hu)!;
    return [t(REGION_NAMES[x.id]?.ja ?? x.id, REGION_NAMES[x.id]?.en ?? x.id), `${num(x.laaPercent)} %`, `${ref.value.toFixed(1)} %（${ref.citation.split(" (")[0]}）`, word[p]];
  }));
  const basis = `<ul>${REFERENCES.map((ref) => `<li>${esc(ref.citation)}: ${esc(t(...ref.basis))}</li>`).join("")}</ul>`;
  return head + table([t("領域", "Region"), t("本検査の LAA-950 %", "This study LAA-950 %"), t("参照値", "Reference"), t("位置づけ", "Position")], rows, "plain") + basis + notes;
}

function zonesJa(t: Tr, z: Report["density"]["zones"]): string {
  if (!z) return t("定義なし（肺が無い）", "not defined (no lung)");
  const how = z.source === "manual"
    ? t("利用者が指定", "set manually")
    : t("両肺の上端〜下端の高さの 3 等分（既定。容積の 3 等分ではない。文献の上・中・下肺野＝気管分岐部・下肺静脈とは別の定義）", "equal thirds of the craniocaudal extent of both lungs (default; not volume thirds; different from the literature zones defined by the carina and inferior pulmonary veins)");
  return `${how}。${t("上/中の境", "upper/middle")} z=${z.upperMidMm.toFixed(1)} mm、${t("中/下の境", "middle/lower")} z=${z.midLowerMm.toFixed(1)} mm`;
}

export function reportHtml(t: Tr, d: ReportDocument): string {
  const r = d.report;
  const p = d.patient;
  const none = t("記載なし", "not recorded");
  const lang = t("ja", "en");
  const pairs = (items: [string, string | null][]) =>
    `<table class="kv">${items.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v ?? none)}</td></tr>`).join("")}</table>`;
  const sex = p.sex ? sexLabel(t, p.sex) : null;
  const c = r.conditions;
  const unit = (v: number | null, u: string) => (v === null ? null : `${v} ${u}`);
  const warnings = [...r.warnings.map((w) => warningText(t, w)), ...d.flags.map((f) => flagText(t, f))];
  const n = r.normalized;
  const normById = new Map(n?.regions.map((x) => [x.id, x]));
  const regions = r.density.regions.map((x) => [
    t(REGION_NAMES[x.id]?.ja ?? x.id, REGION_NAMES[x.id]?.en ?? x.id),
    num(x.volumeMl, 0), num(x.laaVolumeMl, 0), num(x.laaPercent), String(x.perc15), String(x.perc1), num(x.meanHu, 0), num(x.gasFraction, 3),
    ...(n ? [num(normById.get(x.id)?.laaPercent), normById.has(x.id) ? String(normById.get(x.id)!.perc15) : "—"] : []),
  ]);
  const normNote = n
    ? `<p class="note">${esc(t(
        `「正規化後」は、再構成関数の違いを小さくするために、肺の中の模様の強さを基準の記録「${n.reference.name}」に合わせてから数え直した参考値（原値は置き換えていない）。基準の系列と同じ装置・スライス厚でだけ意味がある。`,
        `"Normalized" values are reference values recomputed after matching the strength of the lung texture to the reference record "${n.reference.name}", to reduce the effect of the reconstruction kernel (original values are not replaced). They are meaningful only for the same scanner and slice thickness as the reference series.`,
      ))}</p>`
    : "";
  const prov = r.provenance;
  const method = {
    "lobes-ai": t("AI による肺葉の分割", "AI lobe segmentation"),
    "lobes-orch": t("AI による肺葉の分割（AI オーケストレータ経由）", "AI lobe segmentation (via AI Orchestrator)"),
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
.plain td:nth-child(2) { text-align: right; }
.plain th:nth-child(1), .plain td:nth-child(1), .plain th:nth-child(4), .plain td:nth-child(4), .plain td:nth-child(2) { white-space: nowrap; }
.figures { display: flex; gap: 3mm; break-inside: avoid; } figure { margin: 0 0 2mm; flex: 1; } figure img { width: 100%; max-width: 60mm; display: block; }
.text { white-space: pre-wrap; }
ul { margin: 1mm 0; padding-left: 5mm; }
svg text { font-size: 10px; }
h3 { font-size: 10pt; margin: 2mm 0 0.5mm; break-after: avoid; }
.note { font-size: 8.5pt; margin: 1mm 0; }
.mips { display: flex; gap: 3mm; break-inside: avoid; } .mips figure img { max-width: 52mm; }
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
${table([t("領域", "Region"), t("容積 mL", "Volume mL"), t("低吸収域 mL", "LAA mL"), t("低吸収域 %", "LAA %"), "Perc15 HU", "Perc1 HU", t("平均 HU", "Mean HU"), t("Gas Fraction 平均", "Mean Gas Fraction"), ...(n ? [t("低吸収域 % 正規化後", "LAA % normalized"), t("Perc15 HU 正規化後", "Perc15 HU normalized")] : [])], regions)}
${normNote}
<h2>${esc(t("CT 値の分布", "HU histograms"))}</h2>
${(() => {
    const hs = r.density.sideHistograms;
    const one = (name: string, h: ArrayLike<number> | undefined) => (h ? `<h3>${esc(name)}</h3>${histogramSvg(h, r.density.threshold.hu)}` : "");
    return one(t("全肺", "Both lungs"), r.density.histogram) + one(t("右肺", "Right lung"), hs?.right) + one(t("左肺", "Left lung"), hs?.left) +
      `<p class="note">${esc(t("縦軸は各グラフの最大で揃えた相対値（グラフどうしの高さは比べられない）。横軸は共通。赤線はしきい値。", "Vertical axis is relative to each plot's own maximum (heights are not comparable between plots). Horizontal axis is shared. Red line: threshold."))}</p>`;
  })()}
${planeSection(t, d)}
${referenceSection(t, r)}
${d.findings.trim() ? `<h2>${esc(t("所見", "Findings"))}</h2><div class="text">${esc(d.findings.trim())}</div>` : ""}
<h2>${esc(t("方法", "Method"))}</h2>
${pairs([
    [t("肺野の抽出", "Segmentation"), `${method}（${prov.methodDetail}）`],
    [t("目視確認", "Visually confirmed"), prov.visuallyConfirmed ? t("済み", "yes") : t("していない", "no")],
    [t("低吸収域のしきい値", "LAA threshold"), thresholdText(r.density.threshold)],
    [t("肺野（上・中・下）", "Zones (upper / middle / lower)"), zonesJa(t, r.density.zones)],
    [t("パーセンタイル", "Percentile"), t("整数の CT 値に対する最近順位法", "nearest rank on integer HU")],
    ["Gas Fraction", t("肺のボクセルの CT 値 ÷ (−1000) の平均（単位なし）", "mean of voxel HU ÷ (−1000) over the lung (unitless)")],
    ...(n ? ([[t("再構成関数の正規化", "Kernel normalization"), normText(n)]] as [string, string][]) : []),
    ...(r.followup
      ? ([[t("容量補正（基準の時点の肺容積へ換算）", "Volume adjustment (to the baseline lung volume)"),
          `${r.followup.regions.map((x) => `${t(REGION_NAMES[x.id]!.ja, REGION_NAMES[x.id]!.en)}: Perc15 ${x.perc15Hu.toFixed(1)} HU`).join(" / ")} — ${followupText(r.followup)}`]] as [string, string][])
      : []),
    ...(r.respiratory
      ? ([[t("吸気・呼気の組", "Inspiration–expiration pair"),
          `${r.respiratory.regions.map((x) => `${t(REGION_NAMES[x.id]!.ja, REGION_NAMES[x.id]!.en)}: ${t("呼気の低吸収域", "expiratory low attenuation")} ${x.expLowPercent.toFixed(1)} %, ${t("呼気/吸気の平均肺密度比", "exp/insp mean lung density ratio")} ${x.meanRatio.toFixed(3)}`).join(" / ")} — ${pairText(r.respiratory)}`]] as [string, string][])
      : []),
    [t("ボクセル", "Voxel"), `${prov.voxelMm.map((v) => v.toFixed(3)).join(" × ")} mm`],
    [t("気管内の空気", "Tracheal air"), r.tracheaAir ? `${num(r.tracheaAir.meanHu)} HU（SD ${num(r.tracheaAir.sdHu)}）` : t("測定していない", "not measured")],
    [t("プラグイン", "Plugin"), `vis-lung-density ${prov.pluginVersion}`],
    [t("作成日時", "Created"), d.createdAt],
    ...(d.author.trim() ? ([[t("作成者", "Author"), d.author.trim()]] as [string, string][]) : []),
  ])}
</body></html>`;
}
