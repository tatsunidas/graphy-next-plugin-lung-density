import { describe, expect, it } from "vitest";
import type { Grid } from "../src/core/grid";
import { L } from "../src/core/labels";
import { displayPoint, lungRichestPosition, pickPosition, planeAspect, planeMap, planeSize, renderPlane, rowOfZ } from "../src/core/planes";
import { LAA_COLOR } from "../src/core/render";

// 4×3×5 の格子（列 +x＝患者の左、行 +y＝後ろ、k +z＝頭）。間隔 1・2・3 mm
const grid = (flipX = false, flipY = false, flipZ = false): Grid => ({
  dims: [4, 3, 5],
  indexToWorld: [flipX ? -1 : 1, 0, 0, 0, 0, flipY ? -2 : 2, 0, 0, 0, 0, flipZ ? -3 : 3, 0, 0, 0, 0, 1],
});
const at = (i: number, j: number, k: number) => (k * 3 + j) * 4 + i;
const th = { hu: -950, operator: "<" as const };

function volume() {
  const data = new Float32Array(60).fill(-300);
  const labels = new Uint8Array(60);
  // 右肺: i=0 の列（患者の右側）、k=1..3、j=0..2。左肺: i=3、k=2 だけ
  for (let k = 1; k <= 3; k++) for (let j = 0; j < 3; j++) labels[at(0, j, k)] = L.RIGHT;
  labels[at(3, 1, 2)] = L.LEFT;
  data[at(0, 0, 3)] = -980; // 右肺の前（j=0）・頭側の低吸収域
  data[at(0, 2, 3)] = -700;
  data[at(3, 1, 2)] = -980; // 左肺の低吸収域
  return { data, labels };
}

const px = (img: Uint8ClampedArray, width: number, u: number, row: number) => Array.from(img.slice((row * width + u) * 4, (row * width + u) * 4 + 3));
const laa = Array.from(LAA_COLOR);

describe("MPR の向き（頭が上、画面の左が患者の右・前）", () => {
  it("Cor: 列 = x の昇順（患者の右が左）、行 = 頭側が 0", () => {
    const { data, labels } = volume();
    const img = renderPlane(data, labels, grid(), "cor", 0, th, "laa");
    expect([img.width, img.height]).toEqual([4, 5]);
    expect(px(img.rgba, 4, 0, 1)).toEqual(laa); // 右肺（i=0）の k=3 → 行 1（k=4 が行 0）
    expect(px(img.rgba, 4, 3, 1)).not.toEqual(laa); // 反対側（左）は低吸収域でない（別の面にある）
    const mid = renderPlane(data, labels, grid(), "cor", 1, th, "laa"); // j=1 に左肺の低吸収域（i=3, k=2 → 行 2）
    expect(px(mid.rgba, 4, 3, 2)).toEqual(laa);
    expect(px(mid.rgba, 4, 0, 2)).not.toEqual(laa);
  });

  it("Sag: 列 = y の昇順（前が左）、行 = 頭側が 0", () => {
    const { data, labels } = volume();
    const img = renderPlane(data, labels, grid(), "sag", 0, th, "laa");
    expect([img.width, img.height]).toEqual([3, 5]);
    expect(px(img.rgba, 3, 0, 1)).toEqual(laa); // j=0（前）は左端、k=3 → 行 1
    expect(px(img.rgba, 3, 2, 1)).not.toEqual(laa); // j=2（後ろ）の -700 は低吸収域でない
  });

  it("縦横比は実寸（スライス厚 ÷ 画素の大きさ）。Ax は行間隔 ÷ 列間隔", () => {
    expect(planeAspect(grid(), "cor")).toBeCloseTo(3, 10);
    expect(planeAspect(grid(), "sag")).toBeCloseTo(1.5, 10);
    expect(planeAspect(grid(), "ax")).toBeCloseTo(2, 10);
  });

  it("格子の向きが逆でも、患者の同じ面は同じ画像になる（x・y・z を反転した格子）", () => {
    const a = volume();
    const flipped = grid(true, true, true);
    const data = new Float32Array(60);
    const labels = new Uint8Array(60);
    for (let k = 0; k < 5; k++) for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
      data[at(3 - i, 2 - j, 4 - k)] = a.data[at(i, j, k)]!;
      labels[at(3 - i, 2 - j, 4 - k)] = a.labels[at(i, j, k)]!;
    }
    for (const mode of ["laa", "fusion", "gas"] as const) {
      // 患者の y が同じ面: 正の格子の j=0 ↔ 反転した格子の j=2、x が同じ面: i=0 ↔ i=3
      expect(Array.from(renderPlane(data, labels, flipped, "cor", 2, th, mode).rgba)).toEqual(Array.from(renderPlane(a.data, a.labels, grid(), "cor", 0, th, mode).rgba));
      expect(Array.from(renderPlane(data, labels, flipped, "sag", 3, th, mode).rgba)).toEqual(Array.from(renderPlane(a.data, a.labels, grid(), "sag", 0, th, mode).rgba));
      expect(Array.from(renderPlane(data, labels, flipped, "ax", 4 - 3, th, mode).rgba)).toEqual(Array.from(renderPlane(a.data, a.labels, grid(), "ax", 3, th, mode).rgba));
    }
  });

  it("負例: 左右を取り違えた画像とは一致しない（検査が向きを見ている）", () => {
    const { data, labels } = volume();
    const cor = renderPlane(data, labels, grid(), "cor", 1, th, "laa");
    const mirrored = new Uint8ClampedArray(cor.rgba.length);
    for (let row = 0; row < cor.height; row++) for (let u = 0; u < cor.width; u++) {
      mirrored.set(cor.rgba.slice((row * 4 + (3 - u)) * 4, (row * 4 + (3 - u)) * 4 + 4), (row * 4 + u) * 4);
    }
    expect(Array.from(mirrored)).not.toEqual(Array.from(cor.rgba));
  });
});

describe("位置と表示座標", () => {
  it("displayPoint と pickPosition は互いの逆（反転した格子でも）", () => {
    for (const g of [grid(), grid(true, true, true), grid(true, false, true)]) {
      const m = planeMap(g);
      const pos = { i: 1, j: 2, k: 3 };
      for (const plane of ["ax", "cor", "sag"] as const) {
        const [x, y] = displayPoint(m, plane, pos);
        const size = planeSize(m, plane);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThan(size.width);
        expect(y).toBeLessThan(size.height);
        // 画素の中（小数）を指しても、その画素の位置になる。指さない座標は変えない
        const back = pickPosition(m, plane, x + 0.4, y + 0.4, { i: 0, j: 0, k: 0 });
        const want = plane === "ax" ? { i: 1, j: 2, k: 0 } : plane === "cor" ? { i: 1, j: 0, k: 3 } : { i: 0, j: 2, k: 3 };
        expect(back).toEqual(want);
      }
    }
  });

  it("画像の外を指しても端の画素に丸める", () => {
    const m = planeMap(grid());
    expect(pickPosition(m, "cor", -5, 99, { i: 2, j: 1, k: 0 })).toEqual({ i: 0, j: 1, k: 0 });
  });

  it("z [mm] が Cor・Sag の何行目か（頭側の面が 0）", () => {
    const m = planeMap(grid()); // z = 3k、k=4 が行 0（中心 12 mm、頭側の面 13.5 mm）
    expect(rowOfZ(m, 13.5)).toBe(0);
    expect(rowOfZ(m, 10.5)).toBe(1);
    expect(rowOfZ(m, 12)).toBe(0.5);
  });

  it("最初に出す位置は、肺のボクセルが最も多いスライス・行・列", () => {
    const { labels } = volume();
    expect(lungRichestPosition(labels, grid())).toEqual({ i: 0, j: 1, k: 2 });
  });
});
