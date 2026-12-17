/** レポートに載せる患者・検査の情報。DICOM に無い項目は null のままにする（値を作らない）。 */
import type { Tr } from "../ui/text";
import type { TagRow } from "./conditions";

export interface PatientInfo {
  name: string | null;
  id: string | null;
  birthDate: string | null;
  sex: string | null;
  studyDate: string | null;
  studyDescription: string | null;
  accessionNumber: string | null;
  institution: string | null;
  seriesDescription: string | null;
}

const SEX: Record<string, [string, string]> = { M: ["男性", "Male"], F: ["女性", "Female"], O: ["その他", "Other"] };

/** 性別（DICOM の M / F / O）を文言にする。それ以外の値はそのまま。 */
export const sexLabel = (t: Tr, v: string): string => (SEX[v] ? t(...SEX[v]!) : v);

/** 氏名（PN）を読める形にする。表記（ローマ字・漢字・かな）は「/」で並べる。 */
export function personName(pn: string): string {
  return pn.split("=").map((g) => g.split("^").map((x) => x.trim()).filter(Boolean).join(" ")).filter(Boolean).join(" / ");
}

export const dicomDate = (v: string): string => v.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");

export function parsePatient(rows: unknown): PatientInfo {
  const top = new Map<string, string>();
  for (const r of (Array.isArray(rows) ? rows : []) as TagRow[]) {
    if (r && r.depth === 0 && r.name && !top.has(r.name)) top.set(r.name, String(r.value ?? "").trim());
  }
  const text = (name: string, format: (v: string) => string = (v) => v) => {
    const v = top.get(name);
    return v ? format(v) || null : null;
  };
  return {
    name: text("PatientName", personName),
    id: text("PatientID"),
    birthDate: text("PatientBirthDate", dicomDate),
    sex: text("PatientSex"),
    studyDate: text("StudyDate", dicomDate),
    studyDescription: text("StudyDescription"),
    accessionNumber: text("AccessionNumber"),
    institution: text("InstitutionName"),
    seriesDescription: text("SeriesDescription"),
  };
}
