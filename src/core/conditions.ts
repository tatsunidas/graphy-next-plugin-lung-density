/**
 * 撮影・再構成の条件と、密度の定量に向かない条件の注意。属性が無いことは「該当しない」を意味しないので「不明」にする。
 * 注意の目安は QIBA CT Lung Densitometry Profile（2020-09-04 版）: スライス厚 1.0 mm 以下、造影なし、CTDIvol 3 mGy 以下、
 * 平滑な再構成関数（例: GE Standard、Siemens B31f / B34f、Philips B、Canon FC17）。
 */
export interface Conditions {
  manufacturer: string | null;
  model: string | null;
  kernel: string | null;
  sliceThicknessMm: number | null;
  kvp: number | null;
  ctdiVolMgy: number | null;
  contrastAgent: string | null;
}

export type Warning = "thick-slice" | "thickness-unknown" | "contrast-recorded" | "dose-above-profile" | "kernel-unverified" | "kernel-unknown";

export interface TagRow {
  depth: number;
  name: string;
  value: string;
}

export const EMPTY_CONDITIONS: Conditions = {
  manufacturer: null, model: null, kernel: null, sliceThicknessMm: null, kvp: null, ctdiVolMgy: null, contrastAgent: null,
};

export function parseConditions(rows: unknown): Conditions {
  const top = new Map<string, string>();
  for (const r of (Array.isArray(rows) ? rows : []) as TagRow[]) {
    if (r && r.depth === 0 && r.name && !top.has(r.name)) top.set(r.name, String(r.value ?? "").trim());
  }
  const text = (name: string) => top.get(name) || null;
  const num = (name: string) => {
    const v = Number((top.get(name) ?? "").split("\\")[0] || NaN);
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  return {
    manufacturer: text("Manufacturer"),
    model: text("ManufacturerModelName"),
    kernel: text("ConvolutionKernel"),
    sliceThicknessMm: num("SliceThickness"),
    kvp: num("KVP"),
    ctdiVolMgy: num("CTDIvol"),
    contrastAgent: text("ContrastBolusAgent"),
  };
}

const PROFILE_KERNELS: Array<[RegExp, RegExp]> = [
  [/\bGE\b|GENERAL ELECTRIC/i, /^STANDARD$/i],
  [/SIEMENS/i, /^B3[14]f$/i],
  [/PHILIPS/i, /^B$/i],
  [/CANON|TOSHIBA/i, /^FC17$/i],
];

export function warnings(c: Conditions): Warning[] {
  const out: Warning[] = [];
  if (c.sliceThicknessMm === null) out.push("thickness-unknown");
  else if (c.sliceThicknessMm > 1.0 + 1e-6) out.push("thick-slice");
  if (c.contrastAgent) out.push("contrast-recorded");
  if (c.ctdiVolMgy !== null && c.ctdiVolMgy > 3) out.push("dose-above-profile");
  if (!c.kernel) out.push("kernel-unknown");
  else {
    const first = c.kernel.split("\\")[0]!.trim();
    const ok = PROFILE_KERNELS.some(([maker, kernel]) => maker.test(c.manufacturer ?? "") && kernel.test(first));
    if (!ok) out.push("kernel-unverified");
  }
  return out;
}
