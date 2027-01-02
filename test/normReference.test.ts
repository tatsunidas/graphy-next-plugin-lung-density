// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EMPTY_CONDITIONS, type Conditions } from "../src/core/conditions";
import { NORM_METHOD } from "../src/core/kernelNorm";
import { defaultName, makeReference, MAX_REFERENCES, parseReferences, referenceMismatches, registerCautions, SETTINGS_KEY } from "../src/core/normReference";
import { mismatches, type NormReport, parseRecords, type Report, sameNormalization, srFindings, srGroups, toCsv, toRecord } from "../src/core/report";
import { reportHtml } from "../src/core/reportHtml";
import { parsePatient } from "../src/core/patient";
import { translator } from "../src/ui/text";

const soft: Conditions = { ...EMPTY_CONDITIONS, manufacturer: "GE MEDICAL SYSTEMS", model: "LightSpeed16", kernel: "STANDARD", sliceThicknessMm: 1.25 };
const energies = [50.4, 36.4, 31.9, 23.1, 16.8];
const ref = makeReference("  基準 A  ", energies, soft, 0.7, new Date("2027-01-02T03:04:05Z"));

describe("基準の記録", () => {
  it("作った記録は設定に書いて読み戻せる（患者の情報を持たない）", () => {
    const back = parseReferences(JSON.parse(JSON.stringify({ other: 1, [SETTINGS_KEY]: [ref] })));
    expect(back).toEqual([ref]);
    expect(ref.name).toBe("基準 A");
    expect(Object.keys(ref).sort()).toEqual(["createdAt", "energies", "id", "kernel", "manufacturer", "method", "model", "name", "pixelMm", "sliceThicknessMm"]);
    expect(defaultName(soft)).toBe("LightSpeed16 / STANDARD / 1.25 mm");
  });

  it("形の合わない記録は捨てる（補正しない）", () => {
    const bad = [
      null, 5, { ...ref, id: "" }, { ...ref, name: " " }, { ...ref, energies: [1, 2, 3, 4] }, { ...ref, energies: [1, 2, 3, 4, 0] },
      { ...ref, energies: [1, 2, 3, 4, "5"] }, { ...ref, energies: [1, 2, 3, 4, null] }, { ...ref, pixelMm: 0 }, { ...ref, method: "other" }, { ...ref, energies: "x" },
    ];
    expect(parseReferences({ [SETTINGS_KEY]: [...bad, ref, { ...ref }] })).toEqual([ref]); // 同じ id の 2 件目も捨てる
    for (const x of [null, undefined, 3, {}, { [SETTINGS_KEY]: "x" }]) expect(parseReferences(x)).toEqual([]);
    const many = Array.from({ length: MAX_REFERENCES + 5 }, (_, i) => ({ ...ref, id: `r${i}` }));
    expect(parseReferences({ [SETTINGS_KEY]: many })).toHaveLength(MAX_REFERENCES);
  });

  it("条件の照合: 同じ装置・スライス厚・近い画素だけ通す。再構成関数の名前は比べない。不明は通さない", () => {
    const sharp = { ...soft, kernel: "LUNG" };
    expect(referenceMismatches(ref, sharp, 0.7)).toEqual([]);
    expect(referenceMismatches(ref, { ...sharp, manufacturer: "ge medical systems " }, 0.8)).toEqual([]);
    expect(referenceMismatches(ref, { ...sharp, sliceThicknessMm: 1.3 }, 0.7)).toEqual([]);
    expect(referenceMismatches(ref, { ...sharp, manufacturer: "SIEMENS" }, 0.7)).toEqual(["manufacturer"]);
    expect(referenceMismatches(ref, { ...sharp, model: "Other" }, 0.7)).toEqual(["model"]);
    expect(referenceMismatches(ref, { ...sharp, sliceThicknessMm: 1.0 }, 0.7)).toEqual(["thickness"]);
    expect(referenceMismatches(ref, { ...sharp, sliceThicknessMm: 1.36 }, 0.7)).toEqual(["thickness"]);
    expect(referenceMismatches(ref, sharp, 0.85)).toEqual(["pixel"]);
    expect(referenceMismatches(ref, sharp, 0.55)).toEqual(["pixel"]);
    expect(referenceMismatches(ref, sharp, NaN)).toEqual(["pixel"]);
    expect(referenceMismatches(ref, EMPTY_CONDITIONS, 0.7)).toEqual(["manufacturer", "model", "thickness"]);
    expect(referenceMismatches({ ...ref, manufacturer: null, model: null, sliceThicknessMm: null }, sharp, 0.7)).toEqual(["manufacturer", "model", "thickness"]);
  });

  it("登録の前の確認: 軟らかい関数と確かめられない・スライスが厚い", () => {
    expect(registerCautions(soft)).toEqual([]);
    expect(registerCautions({ ...soft, kernel: "LUNG" })).toEqual(["kernel-not-known-smooth"]);
    expect(registerCautions({ ...soft, kernel: null })).toEqual(["kernel-not-known-smooth"]);
    expect(registerCautions({ ...soft, sliceThicknessMm: 5 })).toEqual(["thick-slice"]);
    expect(registerCautions({ ...soft, sliceThicknessMm: 2.5 })).toEqual([]);
  });
});

const report: Report = {
  density: {
    threshold: { hu: -950, operator: "<" },
    histogram: new Array(4000).fill(1),
    regions: [
      { id: "all", voxels: 10, volumeMl: 5000.4, laaVolumeMl: 617, laaPercent: 12.34, perc15: -941, perc1: -980, meanHu: -852.2, gasFraction: 0.8522 },
      { id: "right", voxels: 6, volumeMl: 3000, laaVolumeMl: 60, laaPercent: 2.0, perc15: -930, perc1: -970, meanHu: -850, gasFraction: 0.85 },
    ],
    zones: { upperMidMm: 123.4, midLowerMm: 56.7, source: "thirds" },
  } as never,
  provenance: { pluginVersion: "9.9.9", method: "classic", methodDetail: "threshold", visuallyConfirmed: false, voxelMm: [0.7, 0.7, 1.25] },
  conditions: { ...soft, kernel: "LUNG" },
  warnings: [],
  tracheaAir: null,
};
const normalized: NormReport = {
  method: NORM_METHOD,
  reference: { name: "基準 A", energies, manufacturer: soft.manufacturer, model: soft.model, kernel: soft.kernel, sliceThicknessMm: 1.25, pixelMm: 0.7 },
  iterations: 4,
  regions: [{ id: "all", laaPercent: 1.27, perc15: -903 }, { id: "right", laaPercent: 0.55, perc15: -899 }],
};
const withNorm: Report = { ...report, normalized };

describe("出力（正規化していないときは今までと同じ。したときだけ足す）", () => {
  it("CSV: 書き出して読み戻す", () => {
    const plain = new TextDecoder().decode(new TextEncoder().encode(toCsv(report)));
    expect(plain).not.toMatch(/normaliz/i);
    expect(plain.split("\r\n")[0]!.split(",")).toHaveLength(9);

    const lines = new TextDecoder().decode(new TextEncoder().encode(toCsv(withNorm))).replace(/^\uFEFF/, "").split("\r\n");
    const head = lines[0]!.split(",");
    expect(head.slice(9)).toEqual(["laa_percent_kernel_normalized", "perc15_HU_kernel_normalized"]);
    const all = lines[1]!.split(",");
    // 原値はそのまま、正規化後は右の列
    expect(all[head.indexOf("laa_percent")]).toBe("12.34");
    expect(all[head.indexOf("laa_percent_kernel_normalized")]).toBe("1.27");
    expect(all[head.indexOf("perc15_HU_kernel_normalized")]).toBe("-903");
    const note = lines.find((l) => l.startsWith("# kernel_normalization:"))!;
    expect(note).toContain(NORM_METHOD);
    expect(note).toContain("[50.40, 36.40, 31.90, 23.10, 16.80]");
    expect(note).toContain("基準 A");
    expect(note).toContain("iterations=4");
    // 正規化の行を除けば、今までの出力と同じ
    const strip = (csv: string) => csv.split("\r\n").filter((l) => !l.startsWith("# kernel_normalization")).map((l) => (l.startsWith("#") || !l ? l : l.split(",").slice(0, 9).join(","))).join("\r\n");
    expect(strip(toCsv(withNorm))).toBe(toCsv(report));
  });

  it("SR: 計測と所見に足す", () => {
    expect(JSON.stringify([srGroups(report, "1.2"), srFindings(report)])).not.toMatch(/normaliz/i);
    const g = srGroups(withNorm, "1.2")[0]!;
    expect(g.measurements).toHaveLength(4);
    expect(g.measurements[0]).toMatchObject({ value: 12.34 });
    expect(g.measurements[3]).toMatchObject({ type: "percent", value: 1.27 });
    expect(g.measurements[3]!.name).toContain("kernel-normalized");
    const f = srFindings(withNorm).find((x) => x.label === "Kernel normalization")!;
    expect(f.text).toContain("both lungs: LAA% 1.27, Perc15 -903 HU");
    expect(f.text).toContain("基準 A");
  });

  it("印刷用のレポート: 列と方法が増える（日本語が読める）", () => {
    const doc = { report, patient: parsePatient([]), flags: [], findings: "", author: "", createdAt: "2027-01-02" };
    const text = (html: string) => new DOMParser().parseFromString(html, "text/html").body.textContent!;
    const t = translator("ja");
    expect(text(reportHtml(t, doc))).not.toContain("正規化");
    const body = text(reportHtml(t, { ...doc, report: withNorm }));
    expect(body).toContain("低吸収域 % 正規化後");
    expect(body).toContain("基準の記録「基準 A」");
    expect(body).toContain("1.3"); // 1.27 を小数 1 位で
    expect(text(reportHtml(translator("en"), { ...doc, report: withNorm }))).toContain("LAA % normalized");
  });

  it("記録: 正規化後の値を保存して読み戻す。比べられるのは同じ方法・同じ基準の値だけ", () => {
    const a = toRecord(report, "20270101", "1.2", "now");
    expect("normalized" in a).toBe(false);
    const b = parseRecords(JSON.stringify({ records: [toRecord(withNorm, "20270101", "1.2", "now")] }))[0]!;
    expect(b.normalized).toEqual(normalized);
    expect(sameNormalization(b.normalized, normalized)).toBe(true);
    expect(sameNormalization(b.normalized, { ...normalized, reference: { ...normalized.reference, name: "別の名前" } })).toBe(true);
    expect(sameNormalization(b.normalized, { ...normalized, reference: { ...normalized.reference, energies: [50.4, 36.4, 31.9, 23.1, 16.9] } })).toBe(false);
    expect(sameNormalization(b.normalized, { ...normalized, method: "v2" })).toBe(false);
    expect(sameNormalization(undefined, normalized)).toBe(false);
    expect(sameNormalization(undefined, undefined)).toBe(false);
    expect(mismatches(a, b)).toEqual(mismatches(a, a)); // 原値の比較の前提は変えない
  });
});

describe("出力（容量補正。基準の記録が無ければ今までと同じ）", () => {
  const followup = {
    method: "volume-adjust-baseline-v1",
    baseline: { studyDate: "20250601", volumeMl: 4000.3, perc15: -920 },
    daysFromBaseline: 548,
    regions: [{ id: "all", densityGl: 73.75, perc15Hu: -926.25 }, { id: "right", densityGl: 80, perc15Hu: -920 }],
    comparable: true,
  };
  const withFollowup: Report = { ...report, followup };

  it("CSV・SR・印刷用のレポート: 書き出して読み戻す（日本語が読める）。記録の形は変わらない", () => {
    const lines = new TextDecoder().decode(new TextEncoder().encode(toCsv(withFollowup))).replace(/^\uFEFF/, "").split("\r\n");
    const head = lines[0]!.split(",");
    expect(head.slice(9)).toEqual(["perc15_HU_volume_adjusted"]);
    expect(lines[1]!.split(",")[9]).toBe("-926.3");
    expect(lines[1]!.split(",")[head.indexOf("perc15_HU")]).toBe("-941"); // 原値はそのまま
    const note = lines.find((l) => l.startsWith("# volume_adjustment:"))!;
    expect(note).toContain("volume-adjust-baseline-v1");
    expect(note).toContain("baseline: 548 days before this study, lung volume 4000 mL, Perc15 -920 HU");
    expect(lines.join("\n")).not.toContain("20250601"); // CSV に検査日は書かない
    expect(srFindings(withFollowup).find((x) => x.label === "Volume adjustment")!.text).toContain("study date 20250601");
    expect(note).toContain("same acquisition and analysis settings");
    expect(toCsv({ ...report, followup: { ...followup, comparable: false } })).toContain("not comparable as change over time");
    const strip = (csv: string) => csv.split("\r\n").filter((l) => !l.startsWith("# volume_adjustment")).map((l) => (l.startsWith("#") || !l ? l : l.split(",").slice(0, 9).join(","))).join("\r\n");
    expect(strip(toCsv(withFollowup))).toBe(toCsv(report));

    expect(JSON.stringify(srFindings(report))).not.toContain("Volume adjustment");
    expect(srFindings(withFollowup).find((x) => x.label === "Volume adjustment")!.text).toContain("both lungs: volume-adjusted Perc15 -926.3 HU; right lung: volume-adjusted Perc15 -920.0 HU");

    const doc = { report, patient: parsePatient([]), flags: [], findings: "", author: "", createdAt: "2027-01-02" };
    const text = (html: string) => new DOMParser().parseFromString(html, "text/html").body.textContent!;
    expect(text(reportHtml(translator("ja"), doc))).not.toContain("容量補正");
    const body = text(reportHtml(translator("ja"), { ...doc, report: withFollowup }));
    expect(body).toContain("容量補正（基準の時点の肺容積へ換算）");
    expect(body).toContain("全肺: Perc15 -926.3 HU");
    expect(text(reportHtml(translator("en"), { ...doc, report: withFollowup }))).toContain("Volume adjustment (to the baseline lung volume)");

    expect(toRecord(withFollowup, "20270101", "1.2", "now")).toEqual(toRecord(report, "20270101", "1.2", "now"));
  });
});
