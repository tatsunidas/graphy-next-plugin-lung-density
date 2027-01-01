/**
 * 再構成関数の正規化の「基準の記録」。軟らかい再構成関数の系列で測った帯の強さと、その系列の撮影条件。
 * 患者の情報は含めない。本体の「プラグイン全体の設定」に置く（患者に紐づかない）。
 */
import { type Conditions, warnings } from "./conditions";
import { BAND_COUNT, NORM_METHOD, validReference } from "./kernelNorm";

export interface NormReference {
  id: string;
  name: string;
  /** 帯の強さ [HU]（細かい帯から 5 個）。 */
  energies: number[];
  method: string;
  manufacturer: string | null;
  model: string | null;
  kernel: string | null;
  sliceThicknessMm: number | null;
  /** 断面内の画素の大きさ [mm]。 */
  pixelMm: number;
  createdAt: string;
}

export const MAX_REFERENCES = 20;
export const SETTINGS_KEY = "normReferences";
export const NAME_MAX = 60;
/** スライス厚の差の許容 [mm]。属性の丸めの違い（1.25 と 1.3 など）より小さく、隣の設定（1.0 と 1.25）を分けられる値。 */
export const THICKNESS_TOLERANCE_MM = 0.1;
/** 画素の大きさの比の許容。σ はボクセル単位なので、画素が違うと帯が別の細かさを指す。 */
export const PIXEL_RATIO_TOLERANCE = 0.2;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, 64) : null);
const positive = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** 設定から読む。形の合わない記録は捨てる（補正しない）。 */
export function parseReferences(settings: unknown): NormReference[] {
  const list = settings && typeof settings === "object" ? (settings as Record<string, unknown>)[SETTINGS_KEY] : null;
  if (!Array.isArray(list)) return [];
  const out: NormReference[] = [];
  const seen = new Set<string>();
  for (const x of list as Record<string, unknown>[]) {
    if (!x || typeof x !== "object") continue;
    const id = text(x.id);
    const name = typeof x.name === "string" ? x.name.trim().slice(0, NAME_MAX) : "";
    const pixelMm = positive(x.pixelMm);
    const energies = x.energies;
    if (!id || seen.has(id) || !name || pixelMm === null || x.method !== NORM_METHOD) continue;
    if (!Array.isArray(energies) || energies.length !== BAND_COUNT || !energies.every((e) => typeof e === "number") || !validReference(energies as number[])) continue;
    seen.add(id);
    out.push({
      id, name, energies: (energies as number[]).slice(), method: NORM_METHOD,
      manufacturer: text(x.manufacturer), model: text(x.model), kernel: text(x.kernel),
      sliceThicknessMm: positive(x.sliceThicknessMm), pixelMm, createdAt: text(x.createdAt) ?? "",
    });
    if (out.length === MAX_REFERENCES) break;
  }
  return out;
}

export function defaultName(c: Conditions): string {
  const parts = [c.model, c.kernel, c.sliceThicknessMm === null ? null : `${c.sliceThicknessMm} mm`].filter(Boolean);
  return parts.join(" / ").slice(0, NAME_MAX);
}

export function makeReference(name: string, energies: number[], c: Conditions, pixelMm: number, now: Date): NormReference {
  return {
    id: `${now.getTime().toString(36)}-${Math.round(energies[0]! * 1000).toString(36)}`,
    name: name.trim().slice(0, NAME_MAX), energies: energies.slice(), method: NORM_METHOD,
    manufacturer: c.manufacturer, model: c.model, kernel: c.kernel, sliceThicknessMm: c.sliceThicknessMm, pixelMm, createdAt: now.toISOString(),
  };
}

export type NormMismatch = "manufacturer" | "model" | "thickness" | "pixel";

/** 基準の記録と、対象の系列の条件の食い違い。不明な項目は「合っている」とみなさない。再構成関数の名前は比べない（違って当然）。 */
export function referenceMismatches(ref: NormReference, c: Conditions, pixelMm: number): NormMismatch[] {
  const out: NormMismatch[] = [];
  const same = (a: string | null, b: string | null) => a !== null && b !== null && a.trim().toUpperCase() === b.trim().toUpperCase();
  if (!same(ref.manufacturer, c.manufacturer)) out.push("manufacturer");
  if (!same(ref.model, c.model)) out.push("model");
  if (ref.sliceThicknessMm === null || c.sliceThicknessMm === null || Math.abs(ref.sliceThicknessMm - c.sliceThicknessMm) > THICKNESS_TOLERANCE_MM + 1e-9) out.push("thickness");
  if (!(pixelMm > 0) || Math.abs(pixelMm / ref.pixelMm - 1) > PIXEL_RATIO_TOLERANCE) out.push("pixel");
  return out;
}

/** 基準として登録する前に確かめてもらう点（止めはしない）。 */
export type RegisterCaution = "kernel-not-known-smooth" | "thick-slice";
export const REGISTER_THICK_MM = 2.5;

export function registerCautions(c: Conditions): RegisterCaution[] {
  const out: RegisterCaution[] = [];
  const w = warnings(c);
  if (w.includes("kernel-unverified") || w.includes("kernel-unknown")) out.push("kernel-not-known-smooth");
  if (c.sliceThicknessMm !== null && c.sliceThicknessMm > REGISTER_THICK_MM) out.push("thick-slice");
  return out;
}
