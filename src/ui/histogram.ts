/** CT 値の分布（3 本の重ね描き）。系列ごとに自分の最大で正規化する（左右の容積差に関係なく形を比べる）。 */
import { HIST_MIN } from "../core/indices";
import { COLORS } from "./dom";

export type HistId = "all" | "right" | "left";
export const HIST_COLORS: Record<HistId, string> = { all: "#d9e2ec", right: "#4ea1ff", left: "#ffa94d" };
export const HIST_LO = -1050;
export const HIST_HI = -500;

export interface HistSeries {
  id: HistId;
  /** 1 HU ごとの度数（index 0 = HIST_MIN）。 */
  hist: ArrayLike<number>;
}

/** 描く系列の折れ線（0〜1 に正規化した高さ）。テストと描画で共有する。 */
export function seriesBins(hist: ArrayLike<number>): number[] {
  const bins = Array.from(hist).slice(HIST_LO - HIST_MIN, HIST_HI - HIST_MIN + 1);
  const max = Math.max(1, ...bins);
  return bins.map((n) => n / max);
}

export function drawHistogram(ctx: CanvasRenderingContext2D, w: number, h: number, series: HistSeries[], thresholdHu: number, emptyText: string): void {
  const pad = { l: 6, r: 6, t: 16, b: 20 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;
  const x = (hu: number) => pad.l + ((hu - HIST_LO) / (HIST_HI - HIST_LO)) * pw;
  ctx.clearRect(0, 0, w, h);
  ctx.font = "11px sans-serif";
  ctx.fillStyle = COLORS.muted;
  for (let v = -1000; v <= HIST_HI; v += 100) ctx.fillText(String(v), x(v) - 12, h - 5);
  ctx.strokeStyle = COLORS.line;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad.l, pad.t + ph + 0.5);
  ctx.lineTo(pad.l + pw, pad.t + ph + 0.5);
  ctx.stroke();
  if (!series.length) {
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(emptyText, pad.l + 8, pad.t + ph / 2);
  }
  for (const s of series) {
    const bins = seriesBins(s.hist);
    const path = () => {
      ctx.beginPath();
      bins.forEach((v, i) => {
        const px = pad.l + ((i + 0.5) / bins.length) * pw;
        const py = pad.t + ph * (1 - v);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
    };
    path();
    ctx.strokeStyle = HIST_COLORS[s.id];
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  const tx = x(thresholdHu);
  ctx.strokeStyle = COLORS.warn;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(tx, pad.t);
  ctx.lineTo(tx, pad.t + ph);
  ctx.stroke();
  ctx.fillStyle = COLORS.warn;
  ctx.fillText(`${thresholdHu} HU`, tx + 3, 11);
}
