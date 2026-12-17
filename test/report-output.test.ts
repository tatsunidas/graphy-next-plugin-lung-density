// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EMPTY_CONDITIONS } from "../src/core/conditions";
import { parsePatient, personName } from "../src/core/patient";
import { type Report, srFindings, srGroups } from "../src/core/report";
import { reportHtml, type ReportDocument } from "../src/core/reportHtml";
import { translator } from "../src/ui/text";

const tags = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ depth: 0, name, value }));
const side = (laaPercent: number | null) => ({ lungAreaCm2: 100, laaAreaCm2: 12, laaPercent });

const report: Report = {
  density: {
    threshold: { hu: -950, operator: "<" },
    histogram: new Array(4000).fill(1),
    regions: [{ id: "all", voxels: 10, volumeMl: 5000.4, laaVolumeMl: 617, laaPercent: 12.34, perc15: -941, perc1: -980, meanHu: -852.2, gasFraction: 0.8522 }],
  } as never,
  provenance: { pluginVersion: "9.9.9", method: "classic", methodDetail: "threshold", visuallyConfirmed: false, voxelMm: [0.7, 0.7, 1] },
  conditions: { ...EMPTY_CONDITIONS, kernel: "B31f" },
  warnings: ["thickness-unknown"],
  tracheaAir: null,
  levels: [{ level: "middle", sliceNumber: 42, right: side(10), left: side(null), total: side(11.5) }],
};

const doc = (patch: Partial<ReportDocument> = {}): ReportDocument => ({
  report,
  patient: parsePatient(tags({ PatientName: "YAMADA^TAROU=山田^太郎", PatientID: "ID-7", StudyDate: "20260315", PatientSex: "M" })),
  flags: ["touches-fov-edge"],
  levelImages: { middle: "data:image/png;base64,AAAA" },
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
    for (const s of ["山田 太郎", "ID-7", "2026-03-15", "男性", "12.3", "-941", "0.852", "Gas Fraction", "目視未確認", "診断には使わない", "42 枚目", "vis-lung-density 9.9.9"]) {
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

describe("SR", () => {
  it("3 断面の値（無い側は省く）と、読影者の所見を足す。患者の情報は入れない", () => {
    const level = srGroups(report, "1.2").find((g) => g.trackingId === "level middle")!;
    expect(level.measurements.map((m) => m.value)).toEqual([11.5, 10]);
    expect(srFindings(report, "  ").some((f) => f.label === "Reader findings")).toBe(false);
    expect(srFindings(report, "上葉優位").at(-1)).toEqual({ label: "Reader findings", text: "上葉優位" });
  });
});
