import { describe, expect, it } from "vitest";
import { HIST_MIN } from "../src/core/indices";
import { drawHistogram, HIST_COLORS, seriesBins } from "../src/ui/histogram";

const hist = (peakHu: number, peak: number) => {
  const h = new Array(1401).fill(0);
  h[peakHu - HIST_MIN] = peak;
  h[peakHu - HIST_MIN + 1] = peak / 2;
  return h;
};

/** 描いた線の色と文字を記録する。 */
function recorder() {
  const strokes: string[] = [];
  const texts: string[] = [];
  const ctx = {
    strokeStyle: "", fillStyle: "", lineWidth: 1, font: "",
    clearRect: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {},
    stroke() { strokes.push(this.strokeStyle); },
    fillText: (t: string) => texts.push(t),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes, texts };
}

describe("ヒストグラム", () => {
  it("系列ごとに自分の最大で 1 に揃える（容積の違う左右の形を比べられる）", () => {
    const big = seriesBins(hist(-900, 1_000_000));
    const small = seriesBins(hist(-900, 1_000));
    expect(Math.max(...big)).toBe(1);
    expect(Math.max(...small)).toBe(1);
    expect(big).toEqual(small);
  });

  it("表示する系列だけを、系列の色で描く。しきい値の線も描く", () => {
    const r = recorder();
    drawHistogram(r.ctx, 600, 170, [{ id: "all", hist: hist(-900, 5) }, { id: "left", hist: hist(-850, 5) }], -950, "empty");
    expect(r.strokes).toContain(HIST_COLORS.all);
    expect(r.strokes).toContain(HIST_COLORS.left);
    expect(r.strokes).not.toContain(HIST_COLORS.right);
    expect(r.texts).toContain("-950 HU");
    expect(r.texts).not.toContain("empty");
  });

  it("全部外したら、理由を出す（空の絵だけにしない）", () => {
    const r = recorder();
    drawHistogram(r.ctx, 600, 170, [], -950, "表示する分布がありません");
    expect(r.texts).toContain("表示する分布がありません");
    for (const c of Object.values(HIST_COLORS)) expect(r.strokes).not.toContain(c);
  });
});
