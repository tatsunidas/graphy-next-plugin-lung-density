/**
 * 肺のラベル volume の番号（z-major・1 ボクセル 1 値、0 は肺の外）。
 * 分割の方式（肺葉 AI・簡易抽出・読み込んだマスク）が違っても、指標の計算はこの番号だけを見る。
 */
export const L = {
  RUL: 1,
  RML: 2,
  RLL: 3,
  LUL: 4,
  LLL: 5,
  /** 気管より先の気道の内腔（肺の計測から除く）。 */
  AIRWAY: 6,
  /** 肺葉が分からない右肺・左肺。 */
  RIGHT: 7,
  LEFT: 8,
  /** 気管の内腔（肺の計測から除く。気管内空気の CT 値と分岐部の高さに使う）。 */
  TRACHEA: 9,
} as const;

export const LABEL_COUNT = 10;
export const RIGHT_LABELS: readonly number[] = [L.RUL, L.RML, L.RLL, L.RIGHT];
export const LEFT_LABELS: readonly number[] = [L.LUL, L.LLL, L.LEFT];
export const LOBE_LABELS: readonly number[] = [L.RUL, L.RML, L.RLL, L.LUL, L.LLL];

export const isLung = (v: number): boolean => (v >= 1 && v <= 5) || v === L.RIGHT || v === L.LEFT;

export const LABEL_NAMES: Record<number, string> = {
  [L.RUL]: "right upper lobe",
  [L.RML]: "right middle lobe",
  [L.RLL]: "right lower lobe",
  [L.LUL]: "left upper lobe",
  [L.LLL]: "left lower lobe",
  [L.AIRWAY]: "bronchi (excluded)",
  [L.RIGHT]: "right lung",
  [L.LEFT]: "left lung",
  [L.TRACHEA]: "trachea (excluded)",
};

export const LABEL_COLORS: Record<number, [number, number, number]> = {
  [L.RUL]: [66, 135, 245],
  [L.RML]: [60, 190, 120],
  [L.RLL]: [170, 110, 220],
  [L.LUL]: [60, 180, 200],
  [L.LLL]: [120, 130, 230],
  [L.AIRWAY]: [240, 220, 70],
  [L.RIGHT]: [66, 135, 245],
  [L.LEFT]: [60, 180, 200],
  [L.TRACHEA]: [230, 160, 40],
};
