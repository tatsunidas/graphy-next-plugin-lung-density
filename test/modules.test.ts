import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { aiTools } from "../src/ai/tools";
import { buildProbeScript, buildRunScript, installCommand, missingPackages, parseNpyU8, toVolumeOrder } from "../src/compute/lobes";
import { EMPTY_CONDITIONS, parseConditions, warnings } from "../src/core/conditions";
import { computeDensity } from "../src/core/indices";
import { L, LABEL_NAMES } from "../src/core/labels";
import { renderSlice } from "../src/core/render";
import { mismatches, srGroups, toCsv, toRecord, upsertRecord, type Report } from "../src/core/report";
import { carinaSlice, tracheaAir } from "../src/core/tracheaAir";
import { guessRole } from "../src/host/session";
import { extractLungs } from "../src/core/classic";
import { phantom, TRACHEA_AIR } from "./phantom";

const compiles = (code: string) => spawnSync("python3", ["-I", "-c", "import ast,sys; ast.parse(sys.stdin.read())"], { input: code, encoding: "utf-8" });

describe("計算機で走る Python", () => {
  it("構文が正しい（RUNNER の中身も）", () => {
    for (const code of [buildProbeScript(), buildRunScript({ airways: true })]) expect(compiles(code).stderr).toBe("");
    const runner = /RUNNER = '''([\s\S]*?)'''/.exec(buildRunScript({ airways: false }))![1]!;
    expect(compiles(runner).stderr).toBe("");
    expect(runner).toContain("api.send_usage_stats = lambda *a, **k: None");
  });

  it("事前チェックは何も入れない", () => {
    expect(buildProbeScript()).not.toMatch(/pip|subprocess\./);
  });

  it("導入コマンドは計算機の Python を名指しする", () => {
    expect(installCommand("/opt/my env/python", ["torch"])).toBe('"/opt/my env/python" -m pip install torch');
    expect(missingPackages("missing-packages: TotalSegmentator==2.18.0|/usr/bin/python3")).toEqual({
      names: ["TotalSegmentator==2.18.0"],
      python: "/usr/bin/python3",
    });
  });

  it("numpy の npy を読み、患者座標で本体の並びに写す。ずれていれば止まる", () => {
    const made = spawnSync("python3", ["-c", "import numpy as np,io,sys; b=io.BytesIO(); np.save(b, np.arange(12,dtype=np.uint8).reshape(3,2,2)); sys.stdout.buffer.write(b.getvalue())"]);
    if (made.status !== 0) return; // numpy の無い環境
    const npy = parseNpyU8(new Uint8Array(made.stdout));
    expect(npy.shape).toEqual([3, 2, 2]);
    // npz は z が減る順、本体は増える順
    const geometry = { spacing: [2, 1, 1], origin: [0, 0, 4], direction: [[1, 0, 0], [0, 1, 0], [0, 0, -1]] };
    const worldToIndex = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 1];
    const out = toVolumeOrder(npy.data, npy.shape, geometry, { dims: [2, 2, 3], worldToIndex });
    expect(Array.from(out)).toEqual([8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3]);
    expect(() => toVolumeOrder(npy.data, npy.shape, { ...geometry, origin: [0.6, 0, 4] }, { dims: [2, 2, 3], worldToIndex })).toThrow(/grid-mismatch/);
  });
});

describe("撮影条件", () => {
  const rows = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ depth: 0, tag: "", name, vr: "", value }));

  it("無い属性は不明のままにし、注意を出す", () => {
    expect(parseConditions([])).toEqual(EMPTY_CONDITIONS);
    expect(warnings(EMPTY_CONDITIONS)).toEqual(["thickness-unknown", "kernel-unknown"]);
  });

  it("指針の条件に合うものは注意なし、外れるものは注意", () => {
    const good = parseConditions(rows({ Manufacturer: "SIEMENS", ConvolutionKernel: "B31f", SliceThickness: "1.0", CTDIvol: "2.5" }));
    expect(warnings(good)).toEqual([]);
    const bad = parseConditions(rows({ Manufacturer: "SIEMENS", ConvolutionKernel: "B70f", SliceThickness: "5", CTDIvol: "12", ContrastBolusAgent: "iohexol" }));
    expect(warnings(bad)).toEqual(["thick-slice", "contrast-recorded", "dose-above-profile", "kernel-unverified"]);
  });

  it("入れ子の中の同名の属性は使わない", () => {
    expect(parseConditions([{ depth: 1, name: "KVP", value: "80" }]).kvp).toBeNull();
  });
});

function sample(): Report & { data: Float32Array; labels: Uint8Array } {
  const p = phantom();
  const r = extractLungs(p.data, p.grid);
  if (!r.ok) throw new Error(r.reason);
  return {
    data: p.data,
    labels: r.labels,
    density: computeDensity(p.data, r.labels, p.grid),
    provenance: { pluginVersion: "0.1.0", method: "classic", methodDetail: "threshold", visuallyConfirmed: false, voxelMm: [2, 2, 2.5] },
    conditions: { ...EMPTY_CONDITIONS, kernel: "B31f" },
    warnings: [],
    tracheaAir: tracheaAir(p.data, r.labels, p.grid),
    levels: [],
  };
}

describe("気管内空気と分岐部", () => {
  it("分岐部の直上の球で、置いた値を測る", () => {
    const p = phantom();
    const r = extractLungs(p.data, p.grid);
    if (!r.ok) throw new Error(r.reason);
    const air = tracheaAir(p.data, r.labels, p.grid)!;
    expect(air.meanHu).toBe(TRACHEA_AIR);
    expect(air.centerLps[2]).toBeGreaterThan(40);
    expect(air.centerLps[2]).toBeLessThan(60);
    const k = carinaSlice(r.labels, p.grid)!;
    // 半径 7 mm の 2 本の枝（中心は ±22·(40−z)/20 mm）が分かれるのは z = 40 − 7·20/22 ≈ 33.6 mm
    expect(Math.abs(-148.75 + 2.5 * k - (40 - (7 * 20) / 22))).toBeLessThanOrEqual(2.5);
  });

  it("気管のラベルが主気管支まで含んでいても、分かれる高さを分岐部にする", () => {
    const p = phantom();
    const labels = new Uint8Array(p.data.length);
    for (let i = 0; i < p.data.length; i++) if (p.data[i] === TRACHEA_AIR) labels[i] = L.TRACHEA;
    const z = -148.75 + 2.5 * carinaSlice(labels, p.grid)!;
    expect(Math.abs(z - (40 - (7 * 20) / 22))).toBeLessThanOrEqual(2.5);
    expect(tracheaAir(p.data, labels, p.grid)!.meanHu).toBe(TRACHEA_AIR);
  });

  it("気管が無ければ測らない", () => {
    expect(tracheaAir(new Float32Array(8), new Uint8Array(8), { dims: [2, 2, 2], indexToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })).toBeNull();
  });
});

describe("出力", () => {
  it("CSV に条件と前提が入り、患者の欄が無い", () => {
    const csv = toCsv(sample());
    expect(csv).toContain("# threshold: < -950 HU");
    expect(csv).toContain("visually confirmed: no");
    expect(csv).not.toMatch(/patient/i);
  });

  it("視覚スコアは出さず、Gas Fraction の平均（= 平均 HU ÷ −1000）を CSV に出す", () => {
    const r = sample();
    const csv = toCsv(r);
    expect(csv).not.toMatch(/visual (emphysema|score)|visual_score/i);
    expect(csv).toContain("gas_fraction");
    expect(JSON.stringify(srGroups(r, "1.2"))).not.toMatch(/visual/i);
    const all = r.density.regions[0]!;
    expect(all.gasFraction).toBeCloseTo(-all.meanHu / 1000, 12);
    expect(csv.split("\r\n")[1]!.split(",").at(-1)).toBe(all.gasFraction.toFixed(4));
  });

  it("条件の違う記録は比べられないと示す", () => {
    const a = toRecord(sample(), "20250101", "s1", "x");
    const b = toRecord({ ...sample(), conditions: { ...EMPTY_CONDITIONS, kernel: "B70f" } }, "20260101", "s2", "y");
    expect(mismatches(a, b)).toContain("kernel");
    expect(mismatches(a, a)).toContain("manufacturer (unknown)");
    expect(upsertRecord([a, b], { ...a, savedAt: "z" })).toHaveLength(2);
  });

  it("説明用の画像は患者の右を左側に描く", () => {
    for (const flipX of [false, true]) {
      const p = phantom({ flipX });
      const labels = new Uint8Array(p.data.length).fill(0);
      const nx = p.grid.dims[0];
      // 右肺（x<0）の側だけ低吸収にして塗る
      for (let i = 0; i < p.data.length; i++) {
        if ((p.grid.indexToWorld[0]! * (i % nx) + p.grid.indexToWorld[3]!) < 0 && p.data[i] === -850) {
          p.data[i] = -980;
          labels[i] = L.RIGHT;
        }
      }
      const img = renderSlice(p.data, labels, p.grid, 60, { hu: -950, operator: "<" });
      let left = 0;
      let right = 0;
      for (let i = 0; i < img.length; i += 4) {
        if (img[i] === 255 && img[i + 2] === 0) (((i / 4) % nx) < nx / 2 ? left++ : right++);
      }
      expect(left).toBeGreaterThan(0);
      expect(right).toBe(0);
    }
  });
});

describe("マスクの役の推定", () => {
  it("このプラグインが出す名前は元の番号に戻る", () => {
    for (const [value, name] of Object.entries(LABEL_NAMES)) expect(guessRole(name)).toBe(Number(value));
    expect(guessRole("low attenuation")).toBe(0);
  });
  it("他の分割の名前も読む", () => {
    expect(guessRole("lung_upper_lobe_left")).toBe(L.LUL);
    expect(guessRole("lung_middle_lobe_right")).toBe(L.RML);
    expect(guessRole("右下葉")).toBe(L.RLL);
    expect(guessRole("trachea")).toBe(L.TRACHEA);
    expect(guessRole("liver")).toBe(0);
    expect(guessRole("kidney_left")).toBe(0);
  });
});

describe("AI ツールの宣言", () => {
  it("plugin.json の宣言と実装が一致し、すべて read", () => {
    const manifest = JSON.parse(readFileSync("plugin.json", "utf-8"));
    expect(manifest.aiTools.map((x: { name: string }) => x.name).sort()).toEqual(Object.keys(aiTools).sort());
    expect(manifest.aiTools.every((x: { effect: string }) => x.effect === "read")).toBe(true);
    // 本体はこの形に合わない宣言を黙って落とす（説明は 300 字まで、数値は上下限が必須）
    for (const tool of manifest.aiTools) {
      expect(tool.description.length, tool.name).toBeLessThanOrEqual(300);
      for (const p of Object.values(tool.parameters.properties) as { type: string; minimum?: number; maximum?: number }[]) {
        if (p.type !== "string") expect([typeof p.minimum, typeof p.maximum], tool.name).toEqual(["number", "number"]);
      }
    }
  });
});
