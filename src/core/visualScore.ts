/**
 * 肺気腫の視覚スコア（Goddard 法として使われる形）の手入力。左右 × 上中下の 6 部位を 0〜4 で採点し合計する（0〜24）。
 * 0: なし / 1: 肺野面積の 25% 以下 / 2: 50% 以下 / 3: 75% 以下 / 4: 75% 超。
 * 区切りの境界（25・50・75 ちょうど）の扱いはこのプラグインの解釈。重症度の区分は出さない。
 */
export const SCORE_SITES = ["right-upper", "right-middle", "right-lower", "left-upper", "left-middle", "left-lower"] as const;
export type ScoreSite = (typeof SCORE_SITES)[number];
export type Scores = Partial<Record<ScoreSite, number>>;

/** 6 部位すべてが 0〜4 の整数のときだけ合計を返す（欠けを 0 にしない）。 */
export function totalScore(s: Scores): number | null {
  let sum = 0;
  for (const site of SCORE_SITES) {
    const v = s[site];
    if (v === undefined || !Number.isInteger(v) || v < 0 || v > 4) return null;
    sum += v;
  }
  return sum;
}
