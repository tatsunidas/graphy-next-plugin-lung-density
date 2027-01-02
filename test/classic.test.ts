import { describe, expect, it } from "vitest";
import { extractLungs } from "../src/core/classic";
import { L } from "../src/core/labels";
import { world } from "../src/core/grid";
import { phantom, type PhantomOptions } from "./phantom";

function run(o: PhantomOptions = {}, opts: { minRatio?: number } = {}) {
  const p = phantom(o);
  const r = extractLungs(p.data, p.grid, opts);
  if (!r.ok) throw new Error(r.reason);
  const n = new Array(10).fill(0) as number[];
  for (const v of r.labels) n[v]!++;
  return { ...p, r, n };
}

describe("extractLungs", () => {
  it("左右の肺と気管を取り出し、左右を取り違えない", () => {
    const { r, n, truth, grid } = run();
    expect(Math.abs(n[L.RIGHT]! - truth.right) / truth.right).toBeLessThan(0.01);
    expect(Math.abs(n[L.LEFT]! - truth.left) / truth.left).toBeLessThan(0.01);
    expect(n[L.TRACHEA]!).toBeGreaterThan(0);
    expect(n[L.AIRWAY]!).toBeGreaterThan(0);
    expect(r.flags).toEqual([]);
    const i = r.labels.indexOf(L.RIGHT);
    expect(world(grid, 0, i % 160, Math.floor(i / 160) % 128, Math.floor(i / (160 * 128)))).toBeLessThan(0);
  });

  it("列の向きが逆でも左右は患者座標で決まる", () => {
    const { n, truth } = run({ flipX: true });
    expect(Math.abs(n[L.RIGHT]! - truth.right) / truth.right).toBeLessThan(0.01);
    expect(Math.abs(n[L.LEFT]! - truth.left) / truth.left).toBeLessThan(0.01);
  });

  it("前方でつながった両肺を分ける", () => {
    const { r, n, truth } = run({ bridge: true });
    expect(r.flags).toContain("lungs-were-connected");
    expect(Math.abs(n[L.RIGHT]! - truth.right) / truth.right).toBeLessThan(0.03);
    expect(Math.abs(n[L.LEFT]! - truth.left) / truth.left).toBeLessThan(0.03);
  });

  it("胃と食道の空気を肺に入れない", () => {
    const base = run();
    const gas = run({ gas: true });
    expect(gas.n[L.RIGHT]! + gas.n[L.LEFT]!).toBe(base.n[L.RIGHT]! + base.n[L.LEFT]!);
  });

  it("肺とみなす体積比を 1〜20% で振っても結果が変わらない", () => {
    const sizes = [0.01, 0.05, 0.1, 0.2].map((minRatio) => {
      const { n } = run({ gas: true }, { minRatio });
      return n[L.RIGHT]! + n[L.LEFT]!;
    });
    expect(new Set(sizes).size).toBe(1);
  });

  it("肺尖より上で気管の隣の空気と分かれても、そこを分岐部とせずに肺を取り出す", () => {
    const base = run();
    const { r, n, truth } = run({ apexGas: true });
    expect(r.flags).toContain("carina-retried");
    expect(Math.abs(n[L.RIGHT]! - truth.right) / truth.right).toBeLessThan(0.01);
    expect(Math.abs(n[L.LEFT]! - truth.left) / truth.left).toBeLessThan(0.01);
    expect(n[L.RIGHT]! + n[L.LEFT]!).toBe(base.n[L.RIGHT]! + base.n[L.LEFT]!);
    expect(n[L.AIRWAY]!).toBe(base.n[L.AIRWAY]!);
  });

  it("肺が無ければ、肺尖より上の空気があっても失敗のまま", () => {
    const p = phantom({ noLung: true, apexGas: true });
    expect(extractLungs(p.data, p.grid)).toEqual({ ok: false, reason: "no-lung" });
  });

  it("肺が無ければ 0% ではなく失敗にする", () => {
    const p = phantom({ noLung: true });
    expect(extractLungs(p.data, p.grid)).toEqual({ ok: false, reason: "no-lung" });
  });

  it("空気と組織の二峰にならない値（全体が低くずれている）は受け付けない", () => {
    const p = phantom();
    const shifted = p.data.map((v) => v - 1024);
    expect(extractLungs(shifted, p.grid)).toEqual({ ok: false, reason: "air-tissue-not-separable" });
  });
});
