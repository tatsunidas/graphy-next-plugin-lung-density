import { describe, expect, it } from "vitest";
import type { Grid } from "../src/core/grid";
import { L } from "../src/core/labels";
import { buildVr3d, renderVr3d, VIEW_PRESETS, viewBasis } from "../src/core/volume3d";

const NX = 40, NY = 30, NZ = 50;
const grid = (flip = false): Grid => ({ dims: [NX, NY, NZ], indexToWorld: flip ? [-1.5, 0, 0, 0, 0, -1.5, 0, 0, 0, 0, -2, 0, 0, 0, 0, 1] : [1.5, 0, 0, 0, 0, 1.5, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] });
const th = { hu: -950, operator: "<" as const };
const at = (i: number, j: number, k: number) => (k * NY + j) * NX + i;

/** 右肺（患者の右 = x 小）と左肺の箱。右肺の頭側・前に低吸収域の塊。 */
function phantom() {
  const data = new Float32Array(NX * NY * NZ).fill(-300);
  const labels = new Uint8Array(data.length);
  const lump = { i: [4, 9], j: [4, 9], k: [38, 43] };
  let lungs = 0;
  let low = 0;
  for (let k = 8; k < 44; k++) for (let j = 3; j < 27; j++) {
    for (let i = 3; i < 17; i++) (labels[at(i, j, k)] = L.RIGHT), lungs++; // 右肺: x が小さい側
    for (let i = 23; i < 37; i++) (labels[at(i, j, k)] = L.LEFT), lungs++;
  }
  for (let k = lump.k[0]!; k <= lump.k[1]!; k++) for (let j = lump.j[0]!; j <= lump.j[1]!; j++) for (let i = lump.i[0]!; i <= lump.i[1]!; i++) {
    data[at(i, j, k)] = -980;
    low++;
  }
  return { data, labels, lungs, low };
}

const isYellow = (img: Uint8ClampedArray, q: number) => img[q]! > 100 && img[q]! > img[q + 2]! + 50 && img[q + 1]! > 50;
function yellowCentroid(img: Uint8ClampedArray, w: number, h: number): { x: number; y: number; n: number } {
  let sx = 0, sy = 0, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (isYellow(img, (y * w + x) * 4)) (sx += x), (sy += y), n++;
  return { x: n ? sx / n : NaN, y: n ? sy / n : NaN, n };
}
const W = 96;

describe("VR 用の粗い格子", () => {
  it("肺と低吸収域のボクセル数が保たれる（セルの占有率 × 1 セルのボクセル数の合計）", () => {
    const p = phantom();
    const v = buildVr3d(p.data, p.labels, grid(), th)!;
    const sum = (a: Float32Array) => a.reduce((x, y) => x + y, 0) * v.blockVoxels;
    expect(sum(v.occ)).toBeCloseTo(p.lungs, 3);
    expect(sum(v.laa)).toBeCloseTo(p.low, 3);
  });

  it("肺が無ければ null。大きさが合わなければ断る", () => {
    expect(buildVr3d(new Float32Array(NX * NY * NZ), new Uint8Array(NX * NY * NZ), grid(), th)).toBeNull();
    expect(() => buildVr3d(new Float32Array(5), new Uint8Array(5), grid(), th)).toThrow("size-mismatch");
  });

  it("縮めた格子の index → LPS が、肺の外接箱の中心を通る", () => {
    const p = phantom();
    const v = buildVr3d(p.data, p.labels, grid(), th)!;
    // 外接箱は i 3..36, j 3..26, k 8..43（f = 1）→ 中心の index = (19.5, 14.5, 25.5) → mm = (29.25, 21.75, 51)
    expect(v.center[0]).toBeCloseTo(29.25, 6);
    expect(v.center[1]).toBeCloseTo(21.75, 6);
    expect(v.center[2]).toBeCloseTo(51, 6);
  });
});

describe("視線と向き（頭が上、画面の左が患者の右）", () => {
  it("基底は右手系で、前から見ると 右 = +x（患者の左）・上 = +z・奥 = +y（後ろ）", () => {
    const f = viewBasis(VIEW_PRESETS.front);
    [f.r, f.u, f.d].forEach((a, n) => expect(a.map((c) => Math.round(c * 1e9) / 1e9 || 0), String(n)).toEqual([[1, 0, 0], [0, 0, 1], [0, 1, 0]][n]!));
    for (const [name, v] of Object.entries(VIEW_PRESETS)) {
      const { r, u, d } = viewBasis(v);
      const cross = [r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]];
      cross.forEach((c, n) => expect(c, `${name} 右手系`).toBeCloseTo(-d[n]!, 9));
    }
    const right = viewBasis(VIEW_PRESETS.right);
    expect(right.d.map((c) => Math.round(c) || 0)).toEqual([1, 0, 0]); // 患者の右側から、左向きに見る
    expect(right.r.map((c) => Math.round(c) || 0)).toEqual([0, -1, 0]); // 画面の右 = 前
  });

  it("右肺の頭側の低吸収域は、前から見ると画面の左上、後ろからは右上、頭側から見ると画面の左・下（前）", () => {
    const p = phantom();
    const v = buildVr3d(p.data, p.labels, grid(), th)!;
    const front = yellowCentroid(renderVr3d(v, VIEW_PRESETS.front, W, W), W, W);
    const back = yellowCentroid(renderVr3d(v, VIEW_PRESETS.back, W, W), W, W);
    const top = yellowCentroid(renderVr3d(v, VIEW_PRESETS.top, W, W), W, W);
    expect(front.n).toBeGreaterThan(30);
    expect(front.x).toBeLessThan(W / 2);
    expect(front.y).toBeLessThan(W / 2);
    expect(back.x).toBeGreaterThan(W / 2);
    expect(back.y).toBeLessThan(W / 2);
    expect(top.x).toBeLessThan(W / 2); // 頭側から見ても右は左
    expect(top.y).toBeGreaterThan(W / 2); // 前（j が小さい側）は画面の下
    // 患者の右側から見ると、前は画面の右
    const right = yellowCentroid(renderVr3d(v, VIEW_PRESETS.right, W, W), W, W);
    expect(right.x).toBeGreaterThan(W / 2);
  });

  it("負例: 左右を取り違える（x を反転した格子で同じデータを読む）と、位置が反対側に出る", () => {
    const p = phantom();
    const flipX: Grid = { dims: [NX, NY, NZ], indexToWorld: [-1.5, 0, 0, 0, 0, 1.5, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] };
    const v = buildVr3d(p.data, p.labels, flipX, th)!;
    expect(yellowCentroid(renderVr3d(v, VIEW_PRESETS.front, W, W), W, W).x).toBeGreaterThan(W / 2);
  });

  it("格子の向きが逆（x・y・z を反転）でも、患者の同じ場所は同じ画像になる", () => {
    const p = phantom();
    const a = buildVr3d(p.data, p.labels, grid(), th)!;
    const data = new Float32Array(p.data.length);
    const labels = new Uint8Array(p.data.length);
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      data[at(NX - 1 - i, NY - 1 - j, NZ - 1 - k)] = p.data[at(i, j, k)]!;
      labels[at(NX - 1 - i, NY - 1 - j, NZ - 1 - k)] = p.labels[at(i, j, k)]!;
    }
    // 反転した格子の患者座標は元の符号が逆。原点を直して同じ場所にそろえる
    const g = grid(true);
    g.indexToWorld[3] = 1.5 * (NX - 1);
    g.indexToWorld[7] = 1.5 * (NY - 1);
    g.indexToWorld[11] = 2 * (NZ - 1);
    const b = buildVr3d(data, labels, g, th)!;
    for (const view of [VIEW_PRESETS.front, VIEW_PRESETS.right, VIEW_PRESETS.top]) {
      const x = renderVr3d(a, view, 48, 48);
      const y = renderVr3d(b, view, 48, 48);
      let worst = 0;
      for (let q = 0; q < x.length; q++) worst = Math.max(worst, Math.abs(x[q]! - y[q]!));
      expect(worst).toBeLessThanOrEqual(3);
    }
  });
});

describe("描画の中身", () => {
  it("低吸収域が無ければ黄は 0。殻を消して低吸収域も無ければ全部黒", () => {
    const p = phantom();
    p.data.fill(-300);
    const v = buildVr3d(p.data, p.labels, grid(), th)!;
    const img = renderVr3d(v, VIEW_PRESETS.front, W, W);
    expect(yellowCentroid(img, W, W).n).toBe(0);
    expect(img.some((c, q) => q % 4 !== 3 && c > 20)).toBe(true); // 殻は見える
    const bare = renderVr3d(v, VIEW_PRESETS.front, W, W, { shell: false });
    expect(bare.every((c, q) => q % 4 === 3 || c === 0)).toBe(true);
  });

  it("殻を消しても低吸収域は出る（肺の形は出ない）", () => {
    const p = phantom();
    const v = buildVr3d(p.data, p.labels, grid(), th)!;
    const img = renderVr3d(v, VIEW_PRESETS.front, W, W, { shell: false });
    expect(yellowCentroid(img, W, W).n).toBeGreaterThan(30);
    let gray = 0;
    for (let q = 0; q < img.length; q += 4) if (img[q + 2]! >= img[q]! && img[q + 2]! > 20) gray++;
    expect(gray).toBe(0);
  });

  it("低吸収域が肺に占める割合が大きいほど黄が濃い（しきい値を上げると濃くなる）", () => {
    const p = phantom();
    const sum = (hu: number) => {
      const v = buildVr3d(p.data, p.labels, grid(), { hu, operator: "<" })!;
      const img = renderVr3d(v, VIEW_PRESETS.front, W, W, { shell: false });
      let s = 0;
      for (let q = 0; q < img.length; q += 4) s += img[q]!;
      return s;
    };
    p.data.fill(-960);
    for (let k = 38; k <= 43; k++) for (let j = 4; j <= 9; j++) for (let i = 4; i <= 9; i++) p.data[at(i, j, k)] = -980;
    expect(sum(-950)).toBeGreaterThan(0);
    expect(sum(-970)).toBeLessThan(sum(-950)); // 塊（−980）だけが対象 < 肺全体（−960 以下）が対象
  });
});
