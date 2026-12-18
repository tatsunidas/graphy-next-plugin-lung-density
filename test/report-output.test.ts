// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EMPTY_CONDITIONS } from "../src/core/conditions";
import { parsePatient, personName } from "../src/core/patient";
import { mismatches, parseRecords, type Report, srFindings, srGroups, toCsv, toRecord } from "../src/core/report";
import { reportHtml, type ReportDocument } from "../src/core/reportHtml";
import { translator } from "../src/ui/text";

const tags = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ depth: 0, name, value }));

const report: Report = {
  density: {
    threshold: { hu: -950, operator: "<" },
    histogram: new Array(4000).fill(1),
    sideHistograms: { right: new Array(4000).fill(1), left: new Array(4000).fill(2) },
    regions: [
      { id: "all", voxels: 10, volumeMl: 5000.4, laaVolumeMl: 617, laaPercent: 12.34, perc15: -941, perc1: -980, meanHu: -852.2, gasFraction: 0.8522 },
      { id: "right", voxels: 6, volumeMl: 3000, laaVolumeMl: 60, laaPercent: 2.0, perc15: -930, perc1: -970, meanHu: -850, gasFraction: 0.85 },
      { id: "left", voxels: 4, volumeMl: 2000, laaVolumeMl: 20, laaPercent: 1.1, perc15: -930, perc1: -970, meanHu: -850, gasFraction: 0.85 },
    ],
    zones: { upperMidMm: 123.4, midLowerMm: 56.7, source: "thirds" },
  } as never,
  provenance: { pluginVersion: "9.9.9", method: "classic", methodDetail: "threshold", visuallyConfirmed: false, voxelMm: [0.7, 0.7, 1] },
  conditions: { ...EMPTY_CONDITIONS, kernel: "B31f" },
  warnings: ["thickness-unknown"],
  tracheaAir: null,
};

const doc = (patch: Partial<ReportDocument> = {}): ReportDocument => ({
  report,
  patient: parsePatient(tags({ PatientName: "YAMADA^TAROU=山田^太郎", PatientID: "ID-7", StudyDate: "20260315", PatientSex: "M" })),
  flags: ["touches-fov-edge"],
  findings: "",
  author: "",
  createdAt: "2026-12-10 09:00:00",
  ...patch,
});

const text = (html: string) => new DOMParser().parseFromString(html, "text/html").body.textContent!;

describe("患者・検査の情報", () => {
  it("氏名と日付を読める形にし、無い項目は null のまま", () => {
    expect(personName("YAMADA^TAROU=山田^太郎=やまだ^たろう")).toBe("YAMADA TAROU / 山田 太郎 / やまだ たろう");
    expect(personName("^^")).toBe("");
    const p = parsePatient(tags({ PatientName: "^", StudyDate: "20260315", PatientID: " " }));
    expect(p).toMatchObject({ name: null, id: null, studyDate: "2026-03-15", institution: null });
  });
});

describe("印刷用のレポート", () => {
  it("患者・検査・数値を載せ、無い項目は「記載なし」、未確認を表示する", () => {
    const body = text(reportHtml(translator("ja"), doc()));
    for (const s of ["山田 太郎", "ID-7", "2026-03-15", "男性", "12.3", "-941", "0.852", "Gas Fraction", "目視未確認", "診断には使わない", "vis-lung-density 9.9.9"]) {
      expect(body).toContain(s);
    }
    expect(body).toMatch(/施設名\s*記載なし/);
    expect(body).toMatch(/生年月日\s*記載なし/);
    expect(body).not.toContain("所見");
    expect(body).not.toContain("作成者");
  });

  it("目視確認済みなら未確認の表示を出さない。所見と作成者は書いたときだけ", () => {
    const confirmed = { ...report, provenance: { ...report.provenance, visuallyConfirmed: true } };
    const body = text(reportHtml(translator("ja"), doc({ report: confirmed, findings: "上葉優位", author: "読影者A" })));
    expect(body).not.toContain("目視未確認");
    expect(body).toContain("上葉優位");
    expect(body).toContain("読影者A");
  });

  it("DICOM や入力の文字列はタグとして解釈されない", () => {
    const evil = '<img src=x onerror=1>';
    const html = reportHtml(translator("en"), doc({ findings: evil, patient: parsePatient(tags({ PatientID: evil })) }));
    expect(html).not.toContain(evil);
    expect(text(html)).toContain(evil);
  });
});

describe("ヒストグラム・MPR・参照値", () => {
  const png = "data:image/png;base64,AAAA";
  const planeImages = { laa: { ax: png, cor: png, sag: png }, gas: { ax: png, cor: png, sag: png } };
  const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

  it("ヒストグラムは全肺・右肺・左肺の 3 つ、MPR は 6 枚。MIP と 3 断面は出ない", () => {
    const d = parse(reportHtml(translator("ja"), doc({ planeImages })));
    expect(d.querySelectorAll("svg g[fill='#44546a']").length).toBe(3);
    const b = text(reportHtml(translator("ja"), doc({ planeImages })));
    for (const s of ["全肺", "右肺", "左肺", "横断（Ax）", "冠状断（Cor）", "矢状断（Sag）", "Gas Fraction"]) expect(b).toContain(s);
    expect(d.querySelectorAll(".mips img").length).toBe(6);
    for (const s of ["MIP", "3 断面", "Three levels"]) expect(b).not.toContain(s);
  });

  it("肺野の定義（3 等分・境界の z）を方法に書く。手で指定したときはそう書く", () => {
    expect(text(reportHtml(translator("ja"), doc()))).toContain("両肺の上端〜下端の高さの 3 等分");
    expect(text(reportHtml(translator("ja"), doc()))).toContain("z=123.4 mm");
    const manual = { ...report, density: { ...report.density, zones: { upperMidMm: 100, midLowerMm: 50, source: "manual" as const } } };
    expect(text(reportHtml(translator("ja"), doc({ report: manual })))).toContain("利用者が指定");
  });

  it("LAA-950 の値を 3 つの参照値と並べ、上・下・同じだけを書く（判定語は出さない）", () => {
    const rows = Array.from(parse(reportHtml(translator("ja"), doc())).querySelectorAll("h2")).find((h) => h.textContent!.includes("参照値"))!.nextElementSibling!.querySelectorAll("tbody tr");
    const cells = Array.from(rows).map((r) => Array.from(r.querySelectorAll("td")).map((c) => c.textContent!));
    expect(cells.length).toBe(9);
    // 全肺 12.3 %: 6.0 / 2.0 / 1.1 のどれより上
    expect(cells.slice(0, 3).map((c) => c[3])).toEqual(["より上", "より上", "より上"]);
    // 右肺 2.0 %: 6% より下、Zach 2.0 と同じ、MESA 1.1 より上
    expect(cells.slice(3, 6).map((c) => c[3])).toEqual(["より下", "と同じ", "より上"]);
    // 左肺 1.1 %: MESA 1.1 と同じ
    expect(cells[8]![3]).toBe("と同じ");
    const all = text(reportHtml(translator("ja"), doc()));
    // 注記は「正常・異常の判定はしない」と書くので、判定を示す語だけを探す
    for (const w of ["高リスク", "正常です", "異常です", "異常あり", "リスクが高"]) expect(all).not.toContain(w);
    expect(new Set(cells.map((c) => c[3]))).toEqual(new Set(["より上", "より下", "と同じ"]));
    expect(all).toContain("判定ではない");
    expect(all).toContain("10.1513/AnnalsATS.201310-364OC");
  });

  it("しきい値が −950 HU でないときは比べない", () => {
    const other = { ...report, density: { ...report.density, threshold: { hu: -910, operator: "<" as const } } };
    const html = reportHtml(translator("ja"), doc({ report: other }));
    expect(text(html)).toContain("比べない");
    const h = Array.from(parse(html).querySelectorAll("h2")).find((x) => x.textContent!.includes("参照値"))!;
    expect(h.nextElementSibling!.tagName).toBe("P"); // 表ではなく説明だけ
    expect(text(html)).not.toContain("より上");
  });
});

describe("SR・CSV・記録", () => {
  it("SR に 3 断面は無く、肺野の定義を書く。読影者の所見を足す。患者の情報は入れない", () => {
    expect(srGroups(report, "1.2").some((g) => g.trackingId.startsWith("level"))).toBe(false);
    expect(srFindings(report).find((f) => f.label === "Zones")!.text).toContain("equal thirds");
    expect(srFindings(report, "  ").some((f) => f.label === "Reader findings")).toBe(false);
    expect(srFindings(report, "上葉優位").at(-1)).toEqual({ label: "Reader findings", text: "上葉優位" });
  });

  it("CSV に 3 断面は無く、肺野の境界を書く", () => {
    const csv = toCsv(report);
    expect(csv).not.toContain("level");
    expect(csv).toContain("# zones: equal thirds");
    expect(csv).toContain("z=123.4 mm");
  });

  it("古い記録（levels あり・肺野の定義なし）を読め、比較では定義不明として前提の違いに出る", () => {
    const old = JSON.stringify({ records: [{ studyDate: "20250101", seriesUid: "9", savedAt: "x", threshold: { hu: -950, operator: "<" }, method: "classic", methodDetail: "t", pluginVersion: "0.1.0", conditions: EMPTY_CONDITIONS, regions: [], levels: [{ level: "upper" }] }] });
    const [r] = parseRecords(old);
    expect(r).toBeDefined();
    const now = toRecord(report, "20260101", "10", "y");
    expect(now.zoneSource).toBe("thirds");
    expect(JSON.stringify(now)).not.toContain("levels");
    expect(mismatches(r!, now)).toContain("zone definition");
    expect(mismatches({ ...now, zoneSource: "manual" }, now)).toContain("zone definition");
    expect(mismatches(now, now)).not.toContain("zone definition");
  });
});
