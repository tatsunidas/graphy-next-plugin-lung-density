/**
 * 参照値（LAA-950 %）。診断の基準ではなく、報告された値との位置づけを事実として並べるためだけに持つ。
 * 値は文献の抄録・全文要約から転記した（原典の表と照合していない）。日本人の健常者の基準値は見つかっていない
 * （日本呼吸器学会のガイドラインは「LAA% に正常値は存在しない」としている）。
 * 参照集団の撮影条件（全吸気・非造影・白人など）は、本検査と違いうる。
 */
export interface Reference {
  id: "fleischner" | "zach" | "hoffman";
  /** LAA% の参照値。 */
  value: number;
  /** 参照集団の説明（ja, en）。 */
  basis: [string, string];
  citation: string;
  /** 参照値が前提にした不等号の向き（文献間で割れている）。 */
  operator: "<" | "<=";
}

export const REFERENCE_THRESHOLD_HU = -950;

export const REFERENCES: Reference[] = [
  {
    id: "fleischner", value: 6, operator: "<",
    basis: ["区切りに使われた値（診断のカットオフではない）", "a cut used to split groups (not a diagnostic cutoff)"],
    citation: "Fleischner Society 2015 (Lynch DA et al., Radiology 2015)",
  },
  {
    id: "zach", value: 2.0, operator: "<=",
    basis: ["健常な非喫煙者 92 例（米国・白人）の平均 2.0%（SD 2.7。男 3.6・女 1.3）", "mean of 92 healthy never-smokers (US, white), 2.0% (SD 2.7; men 3.6, women 1.3)"],
    citation: "Zach JA et al., Invest Radiol 2012;47:596-602, doi:10.1097/RLI.0b013e318262292e",
  },
  {
    id: "hoffman", value: 1.1, operator: "<",
    basis: ["健常な非喫煙者 854 例（54〜93 歳・MESA）の中央値 1.1%（四分位 0.5〜2.5。アジア系は白人より 1.2 ポイント低い）", "median of 854 healthy never-smokers aged 54-93 (MESA), 1.1% (IQR 0.5-2.5; Asian participants 1.2 points lower than white)"],
    citation: "Hoffman EA et al., Ann Am Thorac Soc 2014;11:898-907, doi:10.1513/AnnalsATS.201310-364OC",
  },
];

export type Position = "above" | "below" | "equal";

/** 表示する桁（小数 1 位）で比べ、同じなら equal。しきい値が −950 HU でなければ null（比べない）。 */
export function position(laaPercent: number, ref: Reference, thresholdHu: number): Position | null {
  if (thresholdHu !== REFERENCE_THRESHOLD_HU) return null;
  const a = Math.round(laaPercent * 10);
  const b = Math.round(ref.value * 10);
  return a > b ? "above" : a < b ? "below" : "equal";
}
