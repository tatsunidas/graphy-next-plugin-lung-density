// @vitest-environment jsdom
/** 画面を実際に開き、既定のまま（分割の方式だけ簡易へ切り替えて）最後まで操作する。 */
import type { SavedRecord } from "../src/core/report";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiTools } from "../src/ai/tools";
import { forgetStates, sessionFor } from "../src/host/session";
import { activate } from "../src/ui";
import { phantom, type PhantomOptions } from "./phantom";

/** 描いた画素・線の色・文字を要素に残す（モードやスライスで画像が変わったか、ヒストグラムの系列が描かれたかを見る）。 */
type Rec = HTMLCanvasElement & { __pixels?: Uint8ClampedArray; __strokes?: string[]; __texts?: string[] };
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
  const canvas = this as Rec;
  const base: Record<string, unknown> = {
    canvas,
    strokeStyle: "",
    clearRect: () => {
      canvas.__strokes = [];
      canvas.__texts = [];
    },
    stroke() {
      (canvas.__strokes ??= []).push(String((this as { strokeStyle: string }).strokeStyle));
    },
    fillText: (t: string) => (canvas.__texts ??= []).push(t),
    putImageData: (img: { data: Uint8ClampedArray }) => void (canvas.__pixels = img.data.slice()),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
  };
  // 描画の細かい呼び出し（線・塗り・変換）は何もしない
  return new Proxy(base, { get: (target, prop) => (prop in target ? target[prop as string] : () => {}) });
} as never;
HTMLCanvasElement.prototype.toBlob = function (done: BlobCallback) {
  done({ arrayBuffer: async () => new ArrayBuffer(8) } as Blob);
};
HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,AAAA";

/** 再現できる正規乱数。 */
function gaussian(seed: number): () => number {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

type HostOptions = PhantomOptions & {
  modality?: string; env?: object; unit?: string; seriesUid?: string;
  /** 肺の中に足す雑音の標準偏差 [HU]（順に足す。軟らかい関数・鋭い関数に相当する系列を作る）。 */
  noise?: number[];
  /** 本体の「プラグイン全体の設定」（複数の窓で共有する）。 */
  settings?: { value: Record<string, unknown> };
  /** 患者の保存領域に、最初から入っている中身（前の検査の記録）。 */
  store?: string;
};

function fakeHost(o: HostOptions = {}) {
  const p = phantom(o);
  const inLung = p.data.map((v) => (v === -850 ? 1 : 0));
  (o.noise ?? []).forEach((sd, n) => {
    const g = gaussian(100 + n);
    for (let i = 0; i < p.data.length; i++) if (inLung[i]) p.data[i] = p.data[i]! + sd * g();
  });
  const settings = o.settings ?? { value: {} };
  const [nx, ny, nz] = p.grid.dims;
  const m = p.grid.indexToWorld;
  const worldToIndex = [1 / m[0]!, 0, 0, -m[3]! / m[0]!, 0, 1 / m[5]!, 0, -m[7]! / m[5]!, 0, 0, 1 / m[10]!, -m[11]! / m[10]!, 0, 0, 0, 1];
  const calls: Record<string, unknown[]> = {};
  const log = (name: string, x: unknown) => (calls[name] ??= []).push(x);
  let store: string | null = o.store ?? null;
  const target = {
    tileId: "t1", patientKey: "PK", studyUid: "1.1", studyDate: "20261201", seriesUid: o.seriesUid ?? "1.2", seriesLabel: "CHEST", imageId: "x",
    sopInstanceUid: "1.3", apiBase: "", kind: "image", sliceIndex: 76, sliceCount: nz, modality: o.modality ?? "CT",
  };
  const host = {
    locale: "ja",
    notify: (x: string) => log("notify", x),
    getTargets: () => [target],
    openWindow: () => {
      const container = document.createElement("div");
      document.body.append(container);
      return { container, close: () => {}, onClose: () => {}, closed: false };
    },
    loadVolume: async () => ({
      data: p.data.slice(), dims: p.grid.dims, spacing: [2, 2, 2.5], indexToWorld: m, worldToIndex,
      ipp: [m[3], m[7], m[11]], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 2.5], unit: o.unit ?? "HU", modality: "CT", sliceThickness: 1,
    }),
    getPixelData: async (_t: string, opts: { sliceIndex: number }) => ({ cols: nx, rows: ny, ipp: [m[3], m[7], m[11]! + 2.5 * opts.sliceIndex] }),
    listSegments: () => [],
    loadSegmentMask: async () => null,
    showLabelVolume: async (_t: string, req: unknown) => (log("show", req), { ok: true, segmentationId: `seg${calls.show!.length}` }),
    removeLabelVolume: () => {},
    saveSegmentation: async (req: unknown) => (log("seg", req), { ok: true }),
    saveStructuredReport: async (_t: string, req: unknown) => (log("sr", req), { ok: true }),
    file: { saveAs: async (x: unknown) => (log("saveAs", x), { ok: true, filePath: "/out" }) },
    loadStore: async () => ({ json: store, version: 1 }),
    saveStore: async (json: string) => ((store = json), { ok: true }),
    // 書いたものは文字列にして読み直す（保存できない値が混じっていないかを見る）
    loadSettings: async () => JSON.parse(JSON.stringify(settings.value)),
    saveSettings: async (value: Record<string, unknown>) => ((settings.value = JSON.parse(JSON.stringify(value))), log("saveSettings", value), { ok: true }),
    compute: {
      runJob: async (job: { inputs: unknown[] }) => {
        log("runJob", job);
        return { ok: true, status: "ok", readFile: async () => new TextEncoder().encode(JSON.stringify(o.env)) };
      },
      status: async () => [],
    },
  };
  return { host: host as never, calls, target, store: () => store, settings };
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => $<HTMLButtonElement>(id)!.click();
const status = () => $("ld-status")!.textContent!;
const pixels = (id: string) => ($(id) as Rec).__pixels!;
const strokes = (id: string) => ($(id) as Rec).__strokes ?? [];
const texts = (id: string) => ($(id) as Rec).__texts ?? [];
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.length === b.length && a.every((v, i) => v === b[i]);
const done = () => vi.waitFor(() => expect($("ld-progress")!.style.display).toBe("none"), { timeout: 20000, interval: 20 });

beforeEach(() => {
  forgetStates();
  document.body.innerHTML = "";
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => [{ depth: 0, name: "SliceThickness", value: "5" }, { depth: 0, name: "PatientName", value: "SECRET^NAME" }] }));
});
afterEach(() => vi.unstubAllGlobals());

describe("画面", () => {
  it("簡易抽出 → 結果 → 3 断面 → 出力 → 記録まで通る", { timeout: 60000 }, async () => {
    const { host, calls, store } = fakeHost();
    activate(host);
    await vi.waitFor(() => expect($("ld-warnings")!.textContent).toContain("1.0 mm"));
    $<HTMLInputElement>("ld-mode-classic")!.click();
    click("ld-run");
    await done();
    expect($("ld-results")!.textContent).toContain("全肺");
    expect($("ld-results")!.textContent).toContain("Gas Fraction");
    expect($("ld-confirm-state")!.textContent).toContain("目視未確認");

    expect($("ld-levels")).toBeNull(); // 3 断面は無い
    expect($("ld-out-png")).toBeNull();
    expect($("ld-tab-results")!.textContent).toBe("② 結果");

    for (const [id, key] of [["ld-out-show", "show"], ["ld-out-seg-lung", "seg"], ["ld-out-sr", "sr"], ["ld-out-csv", "saveAs"]] as const) {
      click(id);
      await done();
      expect(calls[key]?.length).toBeGreaterThan(0);
    }
    expect(calls.saveAs).toHaveLength(1);
    expect(new TextDecoder().decode((calls.saveAs![0] as { bytes: Uint8Array }).bytes)).not.toContain("level");
    click("ld-out-fusion-png");
    await done();
    expect(calls.saveAs).toHaveLength(2);
    expect(calls.saveAs!.at(-1)).toMatchObject({ defaultName: "lung-density-fusion.png" });

    click("ld-tab-compare");
    click("ld-save-record");
    await done();
    expect(JSON.parse(store()!).records).toHaveLength(1);
    expect(store()).not.toContain("SECRET");
    expect(status()).toContain("記録しました");
  });

  it("既定のまま開くと 3 列と患者情報のバーが出る（患者情報は画面だけで、記録には残さない）", async () => {
    const { host } = fakeHost();
    activate(host);
    await vi.waitFor(() => expect($("ld-patient")!.textContent).toContain("SECRET NAME"));
    expect($("ld-patient")!.textContent).toContain("記載なし"); // ID などはタグに無い
    expect($("ld-conditions")!.textContent).toContain("2026-12-01"); // 撮影条件に検査日
    expect($("ld-run")).not.toBeNull(); // ① 抽出（中央）
    expect($("ld-threshold")).not.toBeNull(); // 設定（左）
    expect($("ld-tab-results")).not.toBeNull();
    expect($("ld-out-csv")).toBeNull(); // 解析前は出力が出ない
    expect($("ld-status")!.textContent).not.toContain("SECRET");
  });

  /** ファントムの肺は −850 HU なので、しきい値を −800 にして低吸収域に色が付くようにする。 */
  async function analyzeWithColor(f: ReturnType<typeof fakeHost>) {
    activate(f.host);
    $<HTMLInputElement>("ld-mode-classic")!.click();
    const hu = $<HTMLInputElement>("ld-threshold")!;
    hu.value = "-800";
    hu.dispatchEvent(new Event("change"));
    click("ld-run");
    await done();
  }
  const rowOf = (name: string) => Array.from($("ld-results")!.querySelectorAll("tr")).find((r) => r.children[0]!.textContent === name)!;
  const volumeOf = (name: string) => Number(rowOf(name).children[1]!.textContent);

  it("結果: 2×2（Ax・Cor・Sag・VR）。4 つの表示モードで 3 面の画像が変わり、MIP は無い。スライダーとクリックで 3 面共通の位置が動く", { timeout: 60000 }, async () => {
    await analyzeWithColor(fakeHost());
    expect($("ld-mpr")!.children).toHaveLength(4);
    for (const id of ["ld-ax", "ld-cor", "ld-sag", "ld-vr"]) expect($(id), id).not.toBeNull();
    for (const id of ["ld-mip-cor", "ld-mip-sag-r", "ld-mip-sag-l", "ld-levels"]) expect($(id), id).toBeNull();
    const byMode: Record<string, Record<string, Uint8ClampedArray>> = {};
    for (const m of ["plain", "laa", "fusion", "gas"]) {
      click(`ld-view-mode-${m}`);
      expect($(`ld-view-mode-${m}`)!.getAttribute("aria-pressed")).toBe("true");
      byMode[m] = { ax: pixels("ld-ax"), cor: pixels("ld-cor"), sag: pixels("ld-sag") };
      for (const id of ["ld-cor", "ld-sag"]) expect(pixels(id).some((v, i) => i % 4 !== 3 && v > 0), `${m} ${id}`).toBe(true);
    }
    const ms = Object.keys(byMode);
    for (const plane of ["ax", "cor", "sag"]) {
      for (let a = 0; a < ms.length; a++) for (let b = a + 1; b < ms.length; b++) {
        expect(same(byMode[ms[a]!]![plane]!, byMode[ms[b]!]![plane]!), `${plane}: ${ms[a]} vs ${ms[b]}`).toBe(false);
      }
    }
    expect($("ld-legend")!.textContent).toContain("0.70");

    // Ax のスライダー: 位置が動き、Ax だけでなく Cor・Sag の十字線の位置（描き直し）も追従する
    const slider = $<HTMLInputElement>("ld-ax-slice")!;
    const before = pixels("ld-ax");
    const initial = slider.value;
    slider.value = String(Number(initial) + 6);
    slider.dispatchEvent(new Event("input"));
    expect($("ld-ax-label")!.textContent).toBe(`${Number(initial) + 6} / 120`);
    expect(same(before, pixels("ld-ax"))).toBe(false);

    // Cor の左上の画素をクリック → i=0（右端の列）・最も頭側のスライス。Sag と Ax の位置が追従する
    const cor = $("ld-cor")!;
    cor.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    cor.dispatchEvent(new MouseEvent("click", { clientX: 0, clientY: 0 }));
    expect($("ld-ax-label")!.textContent).toBe("120 / 120");
    expect($<HTMLInputElement>("ld-sag-slice")!.value).toBe("1");
    expect($("ld-sag-label")!.textContent).toBe("1 / 160");
  });

  it("ヒストグラム: 両肺・右肺・左肺を重ね、チェックで表示を切り替える。全部外すと理由を出す。幅は表と同じ 100%", { timeout: 60000 }, async () => {
    await analyzeWithColor(fakeHost());
    expect($("ld-histogram")!.style.width).toBe("100%");
    expect($("ld-results")!.style.width).toBe("100%");
    for (const id of ["all", "right", "left"]) expect($<HTMLInputElement>(`ld-hist-${id}`)!.checked, id).toBe(true);
    const color = { all: "#d9e2ec", right: "#4ea1ff", left: "#ffa94d" };
    expect(Object.values(color).every((c) => strokes("ld-histogram").includes(c))).toBe(true);
    const off = (id: "all" | "right" | "left") => {
      const box = $<HTMLInputElement>(`ld-hist-${id}`)!;
      box.checked = false;
      box.dispatchEvent(new Event("change"));
    };
    off("right");
    expect(strokes("ld-histogram")).not.toContain(color.right);
    expect(strokes("ld-histogram")).toContain(color.all);
    expect(strokes("ld-histogram")).toContain(color.left);
    off("all");
    off("left");
    expect(texts("ld-histogram").join()).toContain("表示する分布がありません");
    for (const c of Object.values(color)) expect(strokes("ld-histogram")).not.toContain(c);
    // 別の描画（モードの切り替え）のあとも、外したチェックは保たれる
    click("ld-view-mode-gas");
    expect($<HTMLInputElement>("ld-hist-right")!.checked).toBe(false);
  });

  it("肺野: 既定は 3 等分。中の上端・下端を Ax の位置で指定すると表が変わり、逆の指定は理由を出して断る。3 等分に戻せる", { timeout: 60000 }, async () => {
    const f = fakeHost();
    await analyzeWithColor(f);
    expect($("ld-zones")!.textContent).toContain("3 等分（既定）");
    expect($<HTMLButtonElement>("ld-zone-reset")!.disabled).toBe(true);
    const names = ["右 上肺野", "右 中肺野", "右 下肺野"];
    const def = names.map(volumeOf);
    expect(def.every((v) => v > 0)).toBe(true);
    // ファントムの肺は 3 つの肺野にほぼ 3 等分で入る（容積は円体で端が細いので上下は小さく中が大きい）
    expect(def[1]).toBeGreaterThan(def[0]!);

    click("ld-zone-top-ax");
    await done();
    expect($("ld-zones")!.textContent).toContain("利用者が指定");
    const top = names.map(volumeOf);
    expect(top[1]).not.toBe(def[1]);
    expect(top.reduce((a, b) => a + b, 0)).toBeCloseTo(def.reduce((a, b) => a + b, 0), 6); // 足すと右肺全体のまま
    expect($<HTMLButtonElement>("ld-zone-reset")!.disabled).toBe(false);

    // 中の下端を、いまの中の上端より頭側へ（逆）→ 断る。直前の境界のまま
    const slider = $<HTMLInputElement>("ld-ax-slice")!;
    slider.value = "120";
    slider.dispatchEvent(new Event("input"));
    click("ld-zone-bottom-ax");
    await done();
    expect(status()).toContain("境界が逆");
    expect(names.map(volumeOf)).toEqual(top);

    click("ld-zone-reset");
    await done();
    expect($("ld-zones")!.textContent).toContain("3 等分（既定）");
    expect(names.map(volumeOf)).toEqual(def);
  });

  it("VR（自前の 3D）: 既定のまま低吸収域と肺の殻が描かれ、向きのボタン・ドラッグ・殻のチェックで画像が変わる。本体の 3D 表示は使わない", { timeout: 60000 }, async () => {
    const f = fakeHost();
    await analyzeWithColor(f);
    expect((f.host as unknown as Record<string, unknown>).mountVolumeView).toBeUndefined();
    await vi.waitFor(() => expect(pixels("ld-vr")?.some((v, i) => i % 4 !== 3 && v > 20)).toBe(true));
    const front = pixels("ld-vr");
    expect(front.length).toBe(320 * 320 * 4);
    expect($("ld-vr-message")!.textContent).toBe("");
    const wait = () => new Promise((r) => setTimeout(r, 60));
    click("ld-vr-view-top");
    await wait();
    expect(same(front, pixels("ld-vr"))).toBe(false);
    click("ld-vr-view-front");
    await wait();
    expect(same(front, pixels("ld-vr"))).toBe(true); // 戻すと同じ画像
    // 殻を消すと、肺の形（灰青）の画素が消え、低吸収域（黄）だけが残る
    const shell = $<HTMLInputElement>("ld-vr-shell")!;
    shell.checked = false;
    shell.dispatchEvent(new Event("change"));
    await wait();
    const bare = pixels("ld-vr");
    expect(same(front, bare)).toBe(false);
    let bluish = 0;
    for (let q = 0; q < bare.length; q += 4) if (bare[q + 2]! > bare[q]! && bare[q + 2]! > 20) bluish++;
    expect(bluish).toBe(0);
    shell.checked = true;
    shell.dispatchEvent(new Event("change"));
    // ドラッグ（左右）で向きが変わり、離すと全解像度で描き直される
    const cv = $("ld-vr")!;
    cv.dispatchEvent(new MouseEvent("pointerdown", { clientX: 10, clientY: 10, bubbles: true }));
    cv.dispatchEvent(new MouseEvent("pointermove", { clientX: 90, clientY: 10, bubbles: true }));
    await wait();
    expect(pixels("ld-vr").length).toBe(160 * 160 * 4);
    cv.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    await wait();
    expect(pixels("ld-vr").length).toBe(320 * 320 * 4);
    expect(same(front, pixels("ld-vr"))).toBe(false);
    // 画面を作り直しても向きは保たれる（モード切り替えで消えない）
    const rotated = pixels("ld-vr");
    click("ld-view-mode-gas");
    await wait();
    expect(same(rotated, pixels("ld-vr"))).toBe(true);
  });

  it("CT の RescaleType が空（LIDC など）でも HU として解析できる。校正が無い（raw）ものは断る", async () => {
    for (const [unit, ok] of [["raw", false], ["", true]] as const) { // 状態はシリーズごとに残るので、断る方を先に
      document.body.replaceChildren();
      const { host } = fakeHost({ unit });
      activate(host);
      $<HTMLInputElement>("ld-mode-classic")!.click();
      click("ld-run");
      await done();
      if (ok) expect($("ld-results")!.textContent).toContain("全肺");
      else expect(status()).toContain("HU に校正されていません");
    }
  });

  it("CT でなければ理由を出して止める", async () => {
    const { host, calls } = fakeHost({ modality: "MR" });
    activate(host);
    $<HTMLInputElement>("ld-mode-classic")!.click();
    click("ld-run");
    await done();
    expect(status()).toContain("CT のシリーズだけ");
    expect(calls.runJob).toBeUndefined();
  });

  it("肺葉の AI は、環境が足りなければ画像を送らず導入コマンドを出す（既定の方式）", async () => {
    const { host, calls } = fakeHost({ env: { python: "/usr/bin/python3", missing: ["TotalSegmentator==2.18.0"], problem: null } });
    activate(host);
    click("ld-run");
    await done();
    expect($("ld-install-command")!.textContent).toBe("/usr/bin/python3 -m pip install TotalSegmentator==2.18.0");
    expect((calls.runJob as { inputs: unknown[] }[]).map((j) => j.inputs.length)).toEqual([0]);
  });
});

describe("AI オーケストレータ経由の肺葉", () => {
  const ORCH = [{ pluginId: "vis-ai-orchestrator", compatible: true }];
  const provenance = { pluginId: "vis-monai", pluginVersion: "0.3.0", contract: "1.0", model: "wholeBody_ct_segmentation", modelVersion: "0.2.9", source: "MONAI Model Zoo" };
  const okResult = { ok: true, capability: "segmentation.lung-lobes", lobesPresent: ["lung_lower_lobe_right", "lung_lower_lobe_left"], lobesMissing: ["lung_upper_lobe_left", "lung_upper_lobe_right", "lung_middle_lobe_right"], provenance };

  /** ファントムの肺を、左右の下葉のマスクとして ROI マネージャに出す（提供側がやることの代わり）。 */
  function withOrchestrator(call: (shown: () => void) => Promise<unknown>, list: unknown[] = ORCH) {
    const f = fakeHost();
    const p = phantom();
    const [nx, ny, nz] = p.grid.dims;
    const half = nx / 2;
    const maskOf = (side: "right" | "left") => ({
      cols: nx, rows: ny, voxelCount: 1,
      slices: Array.from({ length: nz }, (_, k) => {
        const data = new Uint8Array(nx * ny);
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (p.data[(k * ny + y) * nx + x] === -850 && (side === "right") === (x >= half)) data[y * nx + x] = 1;
        return { sliceIndex: k, sopInstanceUid: null, data };
      }),
    });
    let shownNow = false;
    const old = { tileId: "t1", segmentationId: "old", segmentIndex: 1, label: "old", segmentLabel: "lung_upper_lobe_left" };
    const fresh = [
      { tileId: "t1", segmentationId: "new1", segmentIndex: 1, label: "MONAI wholeBody", segmentLabel: "lung_lower_lobe_right" },
      { tileId: "t1", segmentationId: "new1", segmentIndex: 2, label: "MONAI wholeBody", segmentLabel: "lung_lower_lobe_left" },
    ];
    const loaded: string[] = [];
    const h = f.host as unknown as Record<string, unknown>;
    h.listSegments = () => (shownNow ? [old, ...fresh] : [old]);
    h.loadSegmentMask = async (_t: string, id: string, idx: number) => (loaded.push(id), id === "old" ? maskOf("right") : maskOf(idx === 1 ? "right" : "left"));
    const callService = vi.fn(async (...args: unknown[]) => call(() => { shownNow = true; }).then((d) => d ?? args));
    h.plugins = { listServices: async () => list, callService };
    return { ...f, callService, loaded };
  }

  it("既定のまま開くと AI オーケストレータの方式が選ばれ、実行すると出所つきで解析できる（今回出た分割だけを使う）", { timeout: 60000 }, async () => {
    const { host, calls, callService, loaded } = withOrchestrator(async (shown) => (shown(), { ok: true, data: okResult }));
    activate(host);
    await vi.waitFor(() => expect($<HTMLInputElement>("ld-mode-lobes-orch")!.checked).toBe(true));
    click("ld-run");
    await done();
    expect(callService).toHaveBeenCalledTimes(1);
    expect(callService.mock.calls[0]).toEqual(["vis-ai-orchestrator", "run_capability", { capability: "segmentation.lung-lobes" }]);
    expect(calls.runJob).toBeUndefined(); // 肺プラグイン自身は計算機へ何も送らない
    expect(loaded).not.toContain("old"); // 呼び出しの前からあったマスクは混ぜない
    expect(new Set(loaded)).toEqual(new Set(["new1"]));
    click("ld-tab-lungs");
    const text = $("ld-body")!.textContent!;
    expect(text).toContain("vis-monai 0.3.0 via vis-ai-orchestrator");
    expect(text).toContain("wholeBody_ct_segmentation 0.2.9");
    expect(text).toContain("lung_upper_lobe_left"); // 欠けた葉の注記
  });

  it("負例: 提供側が無い・契約違反・取り消し・本体が非対応は理由を出して止まり、別の方法へ切り替えない", async () => {
    for (const [result, expected] of [
      [{ ok: true, data: { ok: false, error: "no-provider" } }, "MONAI Bundle 0.3.0"],
      [{ ok: true, data: { ok: false, error: "contract-violation:organs.voxels" } }, "契約に合わない"],
      [{ ok: true, data: { ok: false, error: "environment-missing" } }, "画像は送っていません"],
      [{ ok: true, data: { ok: false, error: "no-endpoint" } }, "計算機を登録してください"],
      [{ ok: true, data: { ok: false, error: "colab-not-configured" } }, "Colab の設定を確かめてください"],
      [{ ok: true, data: { ok: false, error: "some-new-error" } }, "some-new-error"],
      [{ ok: false, error: "cancelled", message: "" }, "取り消しました"],
      [{ ok: false, error: "permission-denied", message: "" }, "呼べませんでした"],
      [{ ok: true, data: "garbage" }, "結果を読めません"],
    ] as const) {
      forgetStates();
      document.body.innerHTML = "";
      const { host, calls } = withOrchestrator(async () => result);
      activate(host);
      await vi.waitFor(() => expect($<HTMLInputElement>("ld-mode-lobes-orch")!.checked).toBe(true));
      click("ld-run");
      await done();
      expect(status(), JSON.stringify(result)).toContain(expected);
      expect(calls.runJob).toBeUndefined();
      expect($("ld-results") ?? $("ld-chips")!.textContent).toBeTruthy();
      expect(document.querySelector('[data-testid="ld-mode-lobes-orch"]')).not.toBeNull();
    }
  });

  it("オーケストレータが無い本体では既定は従来の方式のまま。選んで実行すると理由を出す", async () => {
    const { host } = fakeHost();
    activate(host);
    await new Promise((r) => setTimeout(r, 20));
    expect($<HTMLInputElement>("ld-mode-lobes-ai")!.checked).toBe(true);
    $<HTMLInputElement>("ld-mode-lobes-orch")!.click();
    click("ld-run");
    await done();
    expect(status()).toContain("0.10.0 以降が必要");
  });

  it("オーケストレータが互換でない（一覧に無い）ときも、既定は従来の方式", async () => {
    const { host } = withOrchestrator(async () => ({ ok: true, data: okResult }), [{ pluginId: "vis-ai-orchestrator", compatible: false }]);
    activate(host);
    await new Promise((r) => setTimeout(r, 20));
    expect($<HTMLInputElement>("ld-mode-lobes-ai")!.checked).toBe(true);
  });
});

describe("AI ツール", () => {
  it("患者の情報を返さず、4 KB に収まる", { timeout: 60000 }, async () => {
    const { host } = fakeHost();
    expect(await aiTools.get_results!({}, host)).toEqual({ ok: false, reason: "not-measured" });
    for (const name of ["compute_density", "get_results", "get_histogram", "get_conditions", "get_history"]) {
      const out = await aiTools[name]!({}, host);
      const text = JSON.stringify(out);
      expect((out as { ok: boolean }).ok, name).toBe(true);
      expect(new TextEncoder().encode(text).length, name).toBeLessThan(4096);
      expect(text).not.toMatch(/SECRET|CHEST|20261201|PK|1\.1|1\.2|1\.3/);
    }
  });

  it("別のしきい値を聞いても、画面の結果は変わらない", { timeout: 60000 }, async () => {
    const { host } = fakeHost();
    await aiTools.compute_density!({}, host);
    const other = (await aiTools.compute_density!({ threshold_hu: -800 }, host)) as { threshold: string };
    expect(other.threshold).toBe("< -800 HU");
    expect(((await aiTools.get_results!({}, host)) as { threshold: string }).threshold).toBe("< -950 HU");
  });

  it("レポート: PDF は患者の情報を載せて保存し、AI ツールや記録には残さない", { timeout: 60000 }, async () => {
    const { host, calls } = fakeHost();
    const h = host as unknown as Record<string, unknown>;
    const html: string[] = [];
    h.renderPdf = async (req: { html: string }) => (html.push(req.html), { ok: true, bytes: new TextEncoder().encode("%PDF-1.4") });
    h.saveEncapsulatedPdf = async (tile: string, req: unknown) => ((calls.dicomPdf ??= []).push([tile, req]), { ok: true });
    activate(host);
    $<HTMLInputElement>("ld-mode-classic")!.click();
    click("ld-run");
    await done();
    $<HTMLTextAreaElement>("ld-report-findings")!.value = "所見の文";
    $<HTMLTextAreaElement>("ld-report-findings")!.dispatchEvent(new Event("input"));
    click("ld-out-pdf");
    await done();
    expect(html[0]).toContain("SECRET NAME");
    expect(html[0]).toContain("所見の文");
    expect(calls.saveAs!.at(-1)).toMatchObject({ defaultName: "lung-density-report.pdf" });
    click("ld-out-dicom-pdf");
    await done();
    expect(calls.dicomPdf![0]).toMatchObject(["t1", { studyInstanceUid: "1.1" }]);
    click("ld-out-sr");
    await done();
    expect(calls.sr![0]).toMatchObject({ studyInstanceUid: "1.1" });
    expect(JSON.stringify(calls.sr)).not.toContain("SECRET");
  });

  it("タイルの検査が変わったら保存しない。保存の口が無い本体では DICOM-PDF を押せない", { timeout: 60000 }, async () => {
    const { host, calls, target } = fakeHost();
    activate(host);
    $<HTMLInputElement>("ld-mode-classic")!.click();
    click("ld-run");
    await done();
    expect($<HTMLButtonElement>("ld-out-dicom-pdf")!.disabled).toBe(true);
    expect($("ld-no-dicom-pdf")).not.toBeNull();
    (host as unknown as { getTargets: () => unknown[] }).getTargets = () => [{ ...target, studyUid: "9.9" }];
    click("ld-out-sr");
    await done();
    expect(calls.sr).toBeUndefined();
    expect(status()).toContain("タイルの検査が変わった");
  });
});

describe("再構成関数の正規化", () => {
  const tags = (o: Record<string, string>) => async () => ({ ok: true, json: async () => Object.entries(o).map(([name, value]) => ({ depth: 0, name, value })) });
  const scanner = { Manufacturer: "GE MEDICAL SYSTEMS", ManufacturerModelName: "LightSpeed16", SliceThickness: "1.25" };
  const header = () => Array.from($("ld-results")!.querySelectorAll("th")).map((x) => x.textContent);
  const allRow = () => Array.from($("ld-results")!.querySelectorAll("tr")).find((r) => r.firstChild?.textContent === "全肺")!;
  const cells = () => Array.from(allRow().querySelectorAll("td")).map((x) => x.textContent!);
  const lastCsv = (calls: Record<string, unknown[]>) => new TextDecoder().decode((calls.saveAs!.at(-1) as { bytes: Uint8Array }).bytes);

  async function analyze(f: ReturnType<typeof fakeHost>) {
    document.body.innerHTML = "";
    activate(f.host);
    $<HTMLInputElement>("ld-mode-classic")!.click();
    click("ld-run");
    await done();
    await vi.waitFor(() => expect($("ld-norm-here")).not.toBeNull());
  }

  it("既定のまま（基準なし）: 表も CSV も今までと同じで、次の一手の案内が出る", { timeout: 60000 }, async () => {
    const f = fakeHost({ noise: [20] });
    await analyze(f);
    expect($("ld-norm-empty")!.textContent).toContain("この系列を基準として登録");
    expect($("ld-norm-ref")).toBeNull();
    expect($("ld-norm-run")).toBeNull();
    expect($("ld-norm-caution")!.textContent).toContain("参考値");
    expect(header()).toHaveLength(8);
    click("ld-out-csv");
    await done();
    expect(lastCsv(f.calls)).not.toMatch(/normaliz/i);
    expect(await aiTools.get_results!({}, f.host)).not.toHaveProperty("kernelNormalized");
  });

  it("登録 → 別の系列で選んで計算 → 表・CSV・記録・読み取りツールに足される。原値は変わらない", { timeout: 180000 }, async () => {
    const settings = { value: { keep: "me" } as Record<string, unknown> };
    vi.stubGlobal("fetch", tags({ ...scanner, ConvolutionKernel: "STANDARD" }));
    const softHost = fakeHost({ noise: [20], settings, seriesUid: "1.2" });
    await analyze(softHost);
    expect($<HTMLInputElement>("ld-norm-name")!.value).toBe("LightSpeed16 / STANDARD / 1.25 mm");
    click("ld-norm-register");
    await done();
    expect(status()).toContain("基準として登録しました");
    const saved = settings.value.normReferences as { name: string; energies: number[]; pixelMm: number }[];
    expect(saved).toHaveLength(1);
    expect(settings.value.keep).toBe("me"); // 他の設定は残す
    expect(saved[0]).toMatchObject({ name: "LightSpeed16 / STANDARD / 1.25 mm", pixelMm: 2, kernel: "STANDARD" });
    // 白色雑音（SD 20）の最も細かい帯の理論値は約 19.6 HU
    expect(saved[0]!.energies[0]!).toBeGreaterThan(18);
    expect(saved[0]!.energies[0]!).toBeLessThan(21);
    expect(JSON.stringify(settings.value)).not.toMatch(/SECRET|PK|1\.2"/);
    const softLaa = Number(cells()[3]);

    // 基準にした系列そのものを選んで計算しても、値は変わらない（反復 0 回）
    $<HTMLSelectElement>("ld-norm-ref")!.value = saved.length ? (settings.value.normReferences as { id: string }[])[0]!.id : "";
    $<HTMLSelectElement>("ld-norm-ref")!.dispatchEvent(new Event("change"));
    expect($("ld-norm-mismatch")).toBeNull();
    click("ld-norm-run");
    await done();
    expect($("ld-norm-result")!.textContent).toContain("反復 0 回");
    expect(Number(cells()[8])).toBe(softLaa);

    // 鋭い関数に相当する系列（同じ形に細かい雑音を足したもの）
    vi.stubGlobal("fetch", tags({ ...scanner, ConvolutionKernel: "LUNG" }));
    const sharpHost = fakeHost({ noise: [20, 60], settings, seriesUid: "1.9" });
    await analyze(sharpHost);
    expect(header()).toHaveLength(8);
    const before = cells();
    const sharpLaa = Number(before[3]);
    expect(sharpLaa - softLaa).toBeGreaterThan(3); // 雑音で増えている（検査が空振りでない）
    const picker = $<HTMLSelectElement>("ld-norm-ref")!;
    expect(picker.value).toBe(""); // 既定は選ばない
    expect($<HTMLButtonElement>("ld-norm-run")!.disabled).toBe(true);
    picker.value = picker.options[1]!.value;
    picker.dispatchEvent(new Event("change"));
    expect($("ld-norm-chosen")!.textContent).toContain("STANDARD");
    expect($<HTMLButtonElement>("ld-norm-run")!.disabled).toBe(false);
    click("ld-norm-run");
    // 計算中は、区画の中にも進み具合と取り消しが出る
    expect($("ld-norm-busy")).not.toBeNull();
    expect($("ld-norm-cancel")).not.toBeNull();
    await done();
    await vi.waitFor(() => expect($("ld-norm-busy")).toBeNull());
    expect(status()).toContain("原値はそのまま");

    expect(header().slice(8)).toEqual(["LAA% 正規化後", "Perc15 正規化後 (HU)"]);
    const after = cells();
    expect(after.slice(0, 8)).toEqual(before); // 原値の列は同じ
    const normLaa = Number(after[8]);
    expect(Math.abs(normLaa - softLaa)).toBeLessThan((sharpLaa - softLaa) / 5);
    expect($("ld-norm-result")!.textContent).toMatch(/反復 [1-9]\d* 回/);
    // 前後の断面: 肺の中は変わり、肺の外は同じ
    const a = pixels("ld-norm-before");
    const b = pixels("ld-norm-after");
    let changed = 0;
    for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i]) changed++;
    expect(changed).toBeGreaterThan(500);
    expect(a[0]).toBe(b[0]);

    // 読み取りツールは画面と同じ値
    const tool = (await aiTools.get_results!({}, sharpHost.host)) as { rows: unknown[][]; kernelNormalizedRows: unknown[][]; kernelNormalized: { method: string; referenceName: string; referenceBandEnergiesHU: number[] } };
    expect(tool.rows[0]![1]).toBeCloseTo(sharpLaa, 1);
    expect(tool.kernelNormalizedRows[0]![0]).toBe("all");
    expect(Number((tool.kernelNormalizedRows[0]![1] as number).toFixed(1))).toBe(normLaa);
    expect(String(tool.kernelNormalizedRows[0]![2])).toBe(after[9]);
    expect(tool.kernelNormalized.referenceName).toBe(saved[0]!.name);
    expect(JSON.stringify(tool).length).toBeLessThan(4096);
    // 本体は深さ 3 までしか返さない（根が 1）。それより深い所に値を置かない
    const depth = (x: unknown): number => (x !== null && typeof x === "object" ? 1 + Math.max(0, ...Object.values(x).map(depth)) : 0);
    expect(depth(tool)).toBeLessThanOrEqual(3);
    expect(JSON.stringify(tool)).not.toMatch(/SECRET/);

    // CSV と記録
    click("ld-out-csv");
    await done();
    const csv = lastCsv(sharpHost.calls);
    expect(csv.split("\r\n")[0]).toContain("laa_percent_kernel_normalized");
    expect(csv).toContain("# kernel_normalization: band-energy-lung3d-v1");
    click("ld-tab-compare");
    await vi.waitFor(() => expect($("ld-history")).not.toBeNull());
    expect($("ld-history")!.textContent).toContain("正規化後");
    click("ld-save-record");
    await done();
    const record = JSON.parse(sharpHost.store()!).records[0];
    expect(record.normalized.reference.energies).toEqual(saved[0]!.energies);
    expect(record.regions[0].laaPercent).toBeCloseTo(sharpLaa, 1);

    // しきい値を変えて計算し直すと、正規化後の値は消える（古い値を残さない）
    click("ld-tab-results");
    $<HTMLInputElement>("ld-threshold")!.value = "-910";
    $<HTMLInputElement>("ld-threshold")!.dispatchEvent(new Event("change"));
    click("ld-recompute");
    await done();
    expect(header()).toHaveLength(8);
    expect($("ld-norm-result")).toBeNull();
  });

  it("条件外の基準では押せず、理由が出る。削除は確認してから", { timeout: 60000 }, async () => {
    const ref = { id: "r1", name: "別の装置", energies: [50, 36, 32, 23, 17], method: "band-energy-lung3d-v1", manufacturer: "GE MEDICAL SYSTEMS", model: "LightSpeed16", kernel: "STANDARD", sliceThicknessMm: 1.25, pixelMm: 0.7, createdAt: "2027-01-01T00:00:00Z" };
    const settings = { value: { normReferences: [ref, { ...ref, id: "broken", energies: [1, 2, 3] }] } as Record<string, unknown> };
    vi.stubGlobal("fetch", tags({ ...scanner, SliceThickness: "5", ConvolutionKernel: "LUNG" }));
    const f = fakeHost({ noise: [20], settings });
    await analyze(f);
    const picker = $<HTMLSelectElement>("ld-norm-ref")!;
    expect(picker.options).toHaveLength(2); // 壊れた記録は出さない
    picker.value = "r1";
    picker.dispatchEvent(new Event("change"));
    expect($("ld-norm-mismatch")!.textContent).toContain("スライス厚");
    expect($("ld-norm-mismatch")!.textContent).toContain("画素の大きさ");
    expect($("ld-norm-mismatch")!.textContent).not.toContain("メーカー");
    expect($<HTMLButtonElement>("ld-norm-run")!.disabled).toBe(true);
    expect($<HTMLButtonElement>("ld-norm-run")!.style.opacity).toBe("0.45"); // 押せないことが見た目で分かる
    expect($("ld-norm-busy")).toBeNull();
    click("ld-norm-run");
    expect($("ld-progress")!.style.display).toBe("none");
    expect(header()).toHaveLength(8);
    // 画面を通さずに呼んでも、条件外では計算しない
    await expect(sessionFor(f.host, f.target as never).normalize(ref, 0, () => {})).rejects.toMatchObject({ code: "norm-conditions" });
    expect(header()).toHaveLength(8);

    // 登録の前の確認（軟らかい関数と確かめられない・厚いスライス）
    click("ld-norm-register");
    expect(f.calls.saveSettings).toBeUndefined();
    expect($("ld-norm")!.textContent).toContain("軟らかい関数かどうか");
    expect($("ld-norm")!.textContent).toContain("2.5 mm");
    click("ld-norm-register-cancel");
    expect($<HTMLInputElement>("ld-norm-name")).not.toBeNull();

    // 削除: 1 回目は確認だけ。やめると残る
    click("ld-norm-delete");
    expect($("ld-norm")!.textContent).toContain("「別の装置」を削除します");
    expect(f.calls.saveSettings).toBeUndefined();
    click("ld-norm-delete-cancel");
    click("ld-norm-delete");
    click("ld-norm-delete-confirm");
    await done();
    await vi.waitFor(() => expect($("ld-norm-empty")).not.toBeNull());
    expect(settings.value.normReferences).toEqual([]);
  });

  it("肺の中に模様が無い系列は登録できない（値を作らない）", { timeout: 60000 }, async () => {
    vi.stubGlobal("fetch", tags({ ...scanner, ConvolutionKernel: "STANDARD" }));
    const f = fakeHost();
    await analyze(f);
    click("ld-norm-register");
    await done();
    expect(status()).toContain("模様が無い");
    expect(f.calls.saveSettings).toBeUndefined();
  });
});

describe("経時比較（容量補正と測定誤差の目安）", () => {
  const tags = (o: Record<string, string>) => async () => ({ ok: true, json: async () => Object.entries(o).map(([name, value]) => ({ depth: 0, name, value })) });
  const scanner = { Manufacturer: "GE MEDICAL SYSTEMS", ManufacturerModelName: "LightSpeed16", SliceThickness: "1.25", ConvolutionKernel: "STANDARD", KVP: "120" };
  const lastCsv = (calls: Record<string, unknown[]>) => new TextDecoder().decode((calls.saveAs!.at(-1) as { bytes: Uint8Array }).bytes);
  const historyRows = () => Array.from($("ld-history")!.querySelectorAll("tr")).map((r) => Array.from(r.querySelectorAll("th,td")).map((c) => c.textContent!));
  const notes = (id: string) => Array.from(document.querySelectorAll(`[data-testid="${id}"]`)).map((n) => n.textContent!);

  async function analyze(f: ReturnType<typeof fakeHost>) {
    document.body.innerHTML = "";
    activate(f.host);
    $<HTMLInputElement>("ld-mode-classic")!.click();
    click("ld-run");
    await done();
  }
  async function openCompare() {
    click("ld-tab-compare");
    await vi.waitFor(() => expect($("ld-compare")!.childElementCount).toBeGreaterThan(0));
  }
  /** 今回と同じ解析の記録を 1 件作って返す（条件・方法・版が今回と同じになる）。 */
  async function template(): Promise<SavedRecord> {
    const f = fakeHost({ seriesUid: "8.0" });
    await analyze(f);
    click("ld-tab-compare");
    click("ld-save-record");
    await done();
    forgetStates();
    return JSON.parse(f.store()!).records[0];
  }
  const scaled = (r: SavedRecord, over: Partial<SavedRecord>, volume: number, perc15Shift: number): SavedRecord => ({
    ...r, ...over, regions: r.regions.map((x) => ({ ...x, volumeMl: x.volumeMl * volume, perc15: x.perc15 + perc15Shift })),
  });

  beforeEach(() => vi.stubGlobal("fetch", tags(scanner)));

  it("記録 0 件・自分の系列の記録だけ: 次の一手の文が出て、出力は今までと同じ", { timeout: 60000 }, async () => {
    const f = fakeHost();
    await analyze(f);
    await openCompare();
    expect($("ld-history-empty")!.textContent).toContain("今回の数値を記録する");
    expect($("ld-baseline")).toBeNull();
    expect(historyRows()[0]).not.toContain("Perc15 容量補正後");
    click("ld-save-record");
    await done();
    await vi.waitFor(() => expect($("ld-history-no-baseline")!.textContent).toContain("比べる相手の記録がありません"));
    expect($("ld-history-empty")).toBeNull();
    expect($("ld-baseline")).toBeNull();
    expect(notes("ld-change")).toHaveLength(0);
    click("ld-out-csv");
    await done();
    expect(lastCsv(f.calls)).not.toMatch(/volume_adjust/);
    click("ld-out-sr");
    await done();
    expect(JSON.stringify(f.calls.sr!.at(-1))).not.toContain("Volume adjustment");
    expect(await aiTools.get_history!({}, f.host)).toMatchObject({ ok: true, records: 1, hasBaseline: false, currentMinusBaseline: null });
  });

  it("既定のまま: 条件が同じ最も古い記録が基準になり、容量補正後の値・差・目安が出る。条件の違う記録・肺容積の無い記録には出ない", { timeout: 120000 }, async () => {
    const t0 = await template();
    const all = t0.regions.find((x) => x.id === "all")!;
    // 前の検査: 肺容積が今回の 1/1.25 倍、Perc15 は今回より 30 HU 高い（質量を保って縮めた肺に近い）
    const older = scaled(t0, { seriesUid: "9.1", studyDate: "20250601" }, 1 / 1.25, 30);
    const middle = scaled(t0, { seriesUid: "9.2", studyDate: "20260101" }, 1, 0);
    const sharp = scaled(t0, { seriesUid: "9.3", studyDate: "20240101", conditions: { ...t0.conditions, kernel: "LUNG" } }, 1, 0);
    const noVolume = { ...t0, seriesUid: "9.4", studyDate: "20251001", regions: t0.regions.map(({ volumeMl: _v, ...x }) => x) } as unknown as SavedRecord;
    const f = fakeHost({ store: JSON.stringify({ records: [middle, older, sharp, noVolume] }) });
    await analyze(f);
    await openCompare();

    // 既定の基準は、条件が同じ記録のうち最も古い 2025-06-01（もっと古い 2024 年の記録は再構成関数が違う）
    expect($<HTMLSelectElement>("ld-baseline")!.value).toBe("9.1");
    expect(Array.from($<HTMLSelectElement>("ld-baseline")!.options).map((o) => o.value)).toEqual(["9.3", "9.1", "9.2"]); // 肺容積の無い記録は候補にしない
    const rows = historyRows();
    const col = rows[0]!.indexOf("Perc15 容量補正後");
    expect(col).toBeGreaterThan(0);
    const by = (label: string) => rows.find((r) => r[0]!.startsWith(label))!;
    expect(by("2025-06-01")[0]).toContain("［基準］");
    // 期待値は記録の数値から手で計算する: (Perc15 + 1000) × 1.25 − 1000
    const expected = (all.perc15 + 1000) * 1.25 - 1000;
    expect(Number(by("今回")[col])).toBeCloseTo(expected, 1);
    expect(Number(by("2025-06-01")[col])).toBeCloseTo(all.perc15 + 30, 1);
    expect(by("2024-01-01")[col]).toBe("—");
    expect(by("2025-10-01")[col]).toBe("—");
    expect(by("今回")[rows[0]!.indexOf("Perc15")]).toBe(String(all.perc15)); // 原値はそのまま

    const change = notes("ld-change");
    expect(change).toHaveLength(2); // 2026-01-01 と今回
    const mine = change.find((x) => x.startsWith("今回"))!;
    expect(mine).toContain("Perc15 -30 HU（補正なし。目安 18 HU）");
    expect(mine).toContain(`${(expected - (all.perc15 + 30)).toFixed(1).replace(/^(?=\d)/, "+")} HU（容量補正後。目安 11 HU）`);
    expect(mine).toContain("（目安 3.7）");
    expect(mine).toContain("肺容積は基準の 1.25 倍");
    expect(mine).not.toMatch(/進行|有意|悪化|改善/);
    const unavailable = notes("ld-change-unavailable");
    expect(unavailable.find((x) => x.startsWith("2024-01-01"))).toContain("kernel");
    expect(unavailable.find((x) => x.startsWith("2025-10-01"))).toContain("計算できません");
    expect($("ld-history-method")!.textContent).toContain("まだ実証されていない");
    expect($("ld-history-method")!.textContent).toContain("質量が変わらないと仮定");

    // 出力: CSV・SR・PDF に、基準と方法と値
    click("ld-out-csv");
    await done();
    const csv = lastCsv(f.calls);
    expect(csv.split("\r\n")[0]).toMatch(/,perc15_HU_volume_adjusted$/);
    expect(csv.split("\r\n").find((l) => l.startsWith("both lungs"))!.split(",").at(-1)).toBe(expected.toFixed(1));
    expect(csv).toContain("# volume_adjustment: volume-adjust-baseline-v1");
    expect(csv).toContain("baseline: 548 days before this study");
    expect(csv).not.toMatch(/20250601|20261201/);
    click("ld-out-sr");
    await done();
    expect(JSON.stringify(f.calls.sr!.at(-1))).toContain(`both lungs: volume-adjusted Perc15 ${expected.toFixed(1)} HU`);

    // 読み取りツール: 画面と同じ値。検査日・UID は返さない
    const out = (await aiTools.get_history!({}, f.host)) as { rows: unknown[][]; columns: string[]; currentMinusBaseline: Record<string, number>; records: number };
    const text = JSON.stringify(out);
    expect(text).toContain("2020-09-04"); // 文書の版の日付だけ
    expect(text).not.toMatch(/SECRET|CHEST|20261201|20250601|20260101|20240101|20251001|2026-12|2025-06|PK|"9\.[1-4]"|"1\.2"/);
    expect(new TextEncoder().encode(text).length).toBeLessThan(4096);
    const depth = (v: unknown): number => (v && typeof v === "object" ? 1 + Math.max(0, ...Object.values(v).map(depth)) : 0);
    expect(depth(out)).toBeLessThanOrEqual(3);
    expect(out.records).toBe(5);
    const current = out.rows.find((r) => r[out.columns.indexOf("isCurrent")] === true)!;
    expect(current[out.columns.indexOf("perc15VolumeAdjustedHU")]).toBeCloseTo(expected, 1);
    expect(current[out.columns.indexOf("daysFromBaseline")]).toBe(548); // 2025-06-01 → 2026-12-01
    expect(out.rows.find((r) => r[out.columns.indexOf("isBaseline")] === true)![out.columns.indexOf("daysFromBaseline")]).toBe(0);
    expect(out.rows.find((r) => String(r[out.columns.indexOf("differsFromBaseline")]).includes("kernel"))![out.columns.indexOf("perc15VolumeAdjustedHU")]).toBeNull();
    expect(out.currentMinusBaseline.perc15RawHU).toBe(-30);
    expect(out.currentMinusBaseline.perc15VolumeAdjustedHU).toBeCloseTo(expected - (all.perc15 + 30), 1);

    // 基準を選び直すと値が変わる。条件の違う記録を基準にすると、今回には補正値も目安も出ない
    const pick = (uid: string) => {
      const sel = $<HTMLSelectElement>("ld-baseline")!;
      sel.value = uid;
      sel.dispatchEvent(new Event("change"));
    };
    pick("9.2");
    await vi.waitFor(() => expect(historyRows().find((r) => r[0]!.startsWith("2026-01-01"))![0]).toContain("［基準］"));
    expect(Number(historyRows().find((r) => r[0]!.startsWith("今回"))![col])).toBeCloseTo(all.perc15, 1);
    pick("9.3");
    await vi.waitFor(() => expect(historyRows().find((r) => r[0]!.startsWith("2024-01-01"))![0]).toContain("［基準］"));
    expect(historyRows().find((r) => r[0]!.startsWith("今回"))![col]).toBe("—");
    expect(notes("ld-change")).toHaveLength(0);
    expect(notes("ld-change-unavailable").find((x) => x.startsWith("今回"))).toContain("kernel");
  });

  it("条件が同じ記録が無いとき: 基準を自動で選ばず、理由を出す", { timeout: 60000 }, async () => {
    const t0 = await template();
    const sharp = scaled(t0, { seriesUid: "9.3", studyDate: "20240101", conditions: { ...t0.conditions, kernel: "LUNG" } }, 1, 0);
    const f = fakeHost({ store: JSON.stringify({ records: [sharp] }) });
    await analyze(f);
    await openCompare();
    expect($<HTMLSelectElement>("ld-baseline")!.value).toBe("");
    expect($("ld-history-no-baseline")!.textContent).toContain("条件が同じ記録が無い");
    expect(historyRows()[0]).not.toContain("Perc15 容量補正後");
    click("ld-out-csv");
    await done();
    expect(lastCsv(f.calls)).not.toMatch(/volume_adjust/);
  });
});

describe("吸気・呼気の組", () => {
  const tags = (o: Record<string, string>) => async () => ({ ok: true, json: async () => Object.entries(o).map(([name, value]) => ({ depth: 0, name, value })) });
  const scanner = { Manufacturer: "GE MEDICAL SYSTEMS", ManufacturerModelName: "LightSpeed16", SliceThickness: "1.25", ConvolutionKernel: "STANDARD", KVP: "120", PatientName: "SECRET^NAME" };
  const lastCsv = (calls: Record<string, unknown[]>) => new TextDecoder().decode((calls.saveAs!.at(-1) as { bytes: Uint8Array }).bytes);
  const pairRows = () => Array.from($("ld-pair-table")!.querySelectorAll("tr")).map((r) => Array.from(r.querySelectorAll("th,td")).map((c) => c.textContent!));
  const choose = (id: string, value: string) => {
    const sel = $<HTMLSelectElement>(id)!;
    sel.value = value;
    sel.dispatchEvent(new Event("change"));
  };
  const openPair = async () => {
    click("ld-tab-pair");
    await vi.waitFor(() => expect($("ld-pair")!.childElementCount).toBeGreaterThan(0));
  };
  async function analyze(f: ReturnType<typeof fakeHost>) {
    document.body.innerHTML = "";
    activate(f.host);
    $<HTMLInputElement>("ld-mode-classic")!.click();
    click("ld-run");
    await done();
  }
  /** 今回と同じ解析の記録を 1 件作って返す（条件・方法・版が今回と同じになる）。 */
  async function template(): Promise<SavedRecord> {
    const f = fakeHost({ seriesUid: "8.0" });
    await analyze(f);
    click("ld-tab-compare");
    click("ld-save-record");
    await done();
    forgetStates();
    return JSON.parse(f.store()!).records[0];
  }
  /** 反対の相の記録: 肺容積を volume 倍、平均 CT 値を meanShift だけずらし、−856 HU の割合を low にする。 */
  const partner = (r: SavedRecord, over: Partial<SavedRecord>, volume: number, meanShift: number, low: number): SavedRecord => ({
    ...r, ...over, regions: r.regions.map((x) => ({ ...x, volumeMl: x.volumeMl * volume, meanHu: x.meanHu! + meanShift, expLowPercent: low })),
  });

  beforeEach(() => vi.stubGlobal("fetch", tags(scanner)));

  it("既定のまま（相が指定なし）: 次の一手の文だけ。吸気だけを記録しても値は出さず、出力は今までと同じ", { timeout: 60000 }, async () => {
    const f = fakeHost();
    await analyze(f);
    await openPair();
    expect($("ld-pair-no-phase")!.textContent).toContain("呼吸の相");
    expect($("ld-pair-table")).toBeNull();
    expect(await aiTools.get_respiratory_pair!({}, f.host)).toMatchObject({ ok: false, reason: "phase-not-assigned", phase: null });
    click("ld-out-csv");
    await done();
    expect(lastCsv(f.calls)).not.toMatch(/respiratory|pair_region/);

    choose("ld-phase", "inspiration");
    await vi.waitFor(() => expect($("ld-pair-no-partner")!.textContent).toContain("呼気の記録がまだありません"));
    expect($("ld-pair-table")).toBeNull();
    expect($("ld-partner")).toBeNull();
    click("ld-save-record");
    await done();
    const saved = JSON.parse(f.store()!).records[0] as SavedRecord;
    expect(saved.phase).toBe("inspiration");
    expect(saved.expOperator).toBe("<");
    expect(saved.regions[0]!.meanHu).toBeTypeOf("number");
    expect($("ld-exp-operator")).toBeNull(); // 「未満・以下」は呼気のシリーズでだけ出す
    await vi.waitFor(() => expect($("ld-pair-no-partner")).not.toBeNull()); // 自分の記録は相手にならない
    click("ld-out-csv");
    await done();
    expect(lastCsv(f.calls)).toContain("# respiratory_phase: inspiration");
    expect(lastCsv(f.calls)).not.toMatch(/pair_region|respiratory_pair/);
    click("ld-out-sr");
    await done();
    expect(JSON.stringify(f.calls.sr!.at(-1))).not.toContain("Inspiration-expiration pair");
    expect(await aiTools.get_respiratory_pair!({}, f.host)).toMatchObject({ ok: false, reason: "no-partner-record", phase: "inspiration" });
  });

  it("吸気と呼気がそろうと、検査日が同じ記録が相手になり、表・CSV・SR・ツールに同じ値が出る", { timeout: 120000 }, async () => {
    const t0 = await template();
    const all = t0.regions.find((x) => x.id === "all")!;
    const exp = partner(t0, { seriesUid: "9.1", phase: "expiration", expOperator: "<" }, 0.6, 90, 21.5);
    const otherDay = partner(t0, { seriesUid: "9.2", phase: "expiration", expOperator: "<", studyDate: "20250101" }, 0.5, 100, 30);
    const f = fakeHost({ store: JSON.stringify({ records: [exp, otherDay] }) });
    await analyze(f);
    await openPair();
    choose("ld-phase", "inspiration");
    await vi.waitFor(() => expect($("ld-pair-table")).not.toBeNull());
    expect($<HTMLSelectElement>("ld-partner")!.value).toBe("9.1"); // 検査日が同じ方
    const rows = pairRows();
    expect(rows[0]).toEqual(["領域", "吸気 肺容積 mL", "吸気 平均 CT 値 HU", "呼気 肺容積 mL", "呼気 平均 CT 値 HU", "呼気の -856 HU 未満 %", "呼気/吸気 平均肺密度比"]);
    const whole = rows.find((r) => r[0] === "全肺")!;
    // 期待値は記録の数値から手で計算する
    expect(Number(whole[1])).toBeCloseTo(all.volumeMl, 0);
    expect(Number(whole[2])).toBeCloseTo(all.meanHu!, 1);
    expect(Number(whole[3])).toBeCloseTo(all.volumeMl * 0.6, 0);
    expect(Number(whole[4])).toBeCloseTo(all.meanHu! + 90, 1);
    expect(whole[5]).toBe("21.5");
    expect(Number(whole[6])).toBeCloseTo((all.meanHu! + 90) / all.meanHu!, 3);
    expect(rows.map((r) => r[0])).toEqual(["領域", "全肺", "右肺", "左肺"]);
    expect($("ld-pair-volume-warning")).toBeNull();
    expect($("ld-pair-date-warning")).toBeNull();
    expect($("ld-pair-method")!.textContent).toContain("判定はしません");
    expect($("ld-pair")!.textContent).not.toMatch(/正常です|異常です|air trapping あり|エアトラッピングあり/);
    expect($("ld-pair")!.textContent).not.toMatch(/SECRET|20261201|9\.1/);

    click("ld-out-csv");
    await done();
    const csv = lastCsv(f.calls);
    expect(csv).toContain("pair_region,insp_volume_mL,insp_mean_HU,exp_volume_mL,exp_mean_HU,exp_percent_below_minus856HU,exp_insp_mean_HU_ratio");
    const line = csv.split("\r\n").find((l) => l.startsWith("both lungs,") && l.split(",").length === 7)!.split(",");
    expect(Number(line[5])).toBeCloseTo(21.5, 2);
    expect(Number(line[6])).toBeCloseTo((all.meanHu! + 90) / all.meanHu!, 3);
    expect(csv).toMatch(/# respiratory_pair: exp-insp-pair-v1; .*< -856 HU.*this series: inspiration.*same study date/);
    expect(csv).not.toMatch(/SECRET|20261201|2026-12-01/);
    click("ld-out-sr");
    await done();
    const sr = JSON.stringify(f.calls.sr!.at(-1));
    expect(sr).toContain("Inspiration-expiration pair");
    expect(sr).toContain("expiratory low attenuation 21.50 %");

    const out = (await aiTools.get_respiratory_pair!({}, f.host)) as { ok: boolean; rows: unknown[][]; threshold: string; phase: string };
    expect(out).toMatchObject({ ok: true, phase: "inspiration", threshold: "< -856 HU", sameStudyDate: true, expVolumeNotSmaller: false });
    expect(out.rows[0]![0]).toBe("all");
    expect(out.rows[0]![5]).toBe(21.5);
    expect(out.rows[0]![6]).toBeCloseTo(Number(whole[6]), 3);
    const text = JSON.stringify(out);
    expect(new TextEncoder().encode(text).length).toBeLessThan(4096);
    expect(text).not.toMatch(/SECRET|20261201|2026-12-01|9\.1|"1\.2"/);

    // 相手を別の日の記録に選び直すと、値が変わり、検査日の注意が出る
    choose("ld-partner", "9.2");
    await vi.waitFor(() => expect($("ld-pair-date-warning")).not.toBeNull());
    expect(pairRows().find((r) => r[0] === "全肺")![5]).toBe("30.0");
  });

  it("今回が呼気: 「以下」にすると見出しと記録が変わる。呼気の肺容積が吸気以上なら注意を出す（入れ替えない）", { timeout: 120000 }, async () => {
    const t0 = await template();
    const insp = partner(t0, { seriesUid: "9.1", phase: "inspiration", expOperator: "<" }, 0.8, -60, 0);
    const f = fakeHost({ store: JSON.stringify({ records: [insp] }) });
    await analyze(f);
    await openPair();
    choose("ld-phase", "expiration");
    await vi.waitFor(() => expect($("ld-pair-table")).not.toBeNull());
    expect(pairRows()[0]![5]).toBe("呼気の -856 HU 未満 %");
    expect($("ld-pair-volume-warning")!.textContent).toContain("呼気の肺容積が吸気以上");
    const whole = pairRows().find((r) => r[0] === "全肺")!;
    expect(Number(whole[3]) / Number(whole[1])).toBeCloseTo(1 / 0.8, 2); // 呼気（今回）÷ 吸気。入れ替えていない
    choose("ld-exp-operator", "<=");
    await vi.waitFor(() => expect(pairRows()[0]![5]).toBe("呼気の -856 HU 以下 %"));
    click("ld-save-record");
    await done();
    const saved = (JSON.parse(f.store()!).records as SavedRecord[]).find((r) => r.seriesUid === "1.2")!;
    expect(saved).toMatchObject({ phase: "expiration", expOperator: "<=" });
    click("ld-out-csv");
    await done();
    expect(lastCsv(f.calls)).toContain("exp_percent_at_or_below_minus856HU");
  });

  it("条件が違う相手・古い記録・候補が 2 つのときは、値を出さずに理由を出す", { timeout: 120000 }, async () => {
    const t0 = await template();
    const sharp = partner(t0, { seriesUid: "9.1", phase: "expiration", expOperator: "<", conditions: { ...t0.conditions, kernel: "LUNG" } }, 0.6, 90, 20);
    const old = { ...t0, seriesUid: "9.2", phase: "expiration", regions: t0.regions.map(({ meanHu: _m, expLowPercent: _e, ...x }) => x) } as SavedRecord;
    const f = fakeHost({ store: JSON.stringify({ records: [sharp, old] }) });
    await analyze(f);
    await openPair();
    choose("ld-phase", "inspiration");
    // 組にできる記録が無いので、自動では選ばない
    await vi.waitFor(() => expect($("ld-pair-not-chosen")).not.toBeNull());
    expect($<HTMLSelectElement>("ld-partner")!.value).toBe("");
    expect(Array.from($<HTMLSelectElement>("ld-partner")!.options).map((o) => o.textContent!.includes("組にできません"))).toEqual([false, true, true]);
    expect($("ld-pair-table")).toBeNull();
    choose("ld-partner", "9.1");
    await vi.waitFor(() => expect($("ld-pair-unavailable")!.textContent).toMatch(/条件が違う.*kernel/));
    expect($("ld-pair-table")).toBeNull();
    choose("ld-partner", "9.2");
    await vi.waitFor(() => expect($("ld-pair-unavailable")!.textContent).toContain("記録し直してください"));
    expect($("ld-pair-table")).toBeNull();
    click("ld-out-csv");
    await done();
    expect(lastCsv(f.calls)).not.toMatch(/pair_region|respiratory_pair/);
    expect(await aiTools.get_respiratory_pair!({}, f.host)).toMatchObject({ ok: false, reason: "not-pairable", problems: "no-mean" });
    forgetStates();

    // 検査日が同じで組にできる記録が 2 つ: 自動では選ばず、選ぶと出る
    const a = partner(t0, { seriesUid: "9.3", phase: "expiration", expOperator: "<" }, 0.6, 90, 20);
    const b = partner(t0, { seriesUid: "9.4", phase: "expiration", expOperator: "<" }, 0.7, 70, 25);
    const g = fakeHost({ store: JSON.stringify({ records: [a, b] }) });
    await analyze(g);
    await openPair();
    choose("ld-phase", "inspiration");
    await vi.waitFor(() => expect($("ld-pair-not-chosen")).not.toBeNull());
    expect($("ld-pair-table")).toBeNull();
    expect(await aiTools.get_respiratory_pair!({}, g.host)).toMatchObject({ ok: false, reason: "partner-not-chosen", candidateRecords: 2, pairableRecords: 2 });
    choose("ld-partner", "9.4");
    await vi.waitFor(() => expect(pairRows().find((r) => r[0] === "全肺")![5]).toBe("25.0"));
  });

  it("保存した記録の相を、開き直したときに戻す。呼気の記録は経時比較の基準にしない", { timeout: 120000 }, async () => {
    const t0 = await template();
    const own = { ...t0, seriesUid: "1.2", phase: "expiration", expOperator: "<=" } as SavedRecord;
    const exp = partner(t0, { seriesUid: "9.1", phase: "expiration", expOperator: "<", studyDate: "20250601" }, 0.6, 90, 20);
    const f = fakeHost({ store: JSON.stringify({ records: [own, exp] }) });
    document.body.innerHTML = "";
    activate(f.host);
    click("ld-tab-pair");
    await vi.waitFor(() => expect($<HTMLSelectElement>("ld-phase")!.value).toBe("expiration"));
    expect($<HTMLSelectElement>("ld-exp-operator")!.value).toBe("<=");
    expect($("ld-pair-not-measured")).not.toBeNull(); // 解析の前でも相の欄は出る
    // 相を吸気に変えて解析すると、呼気の古い記録は経時比較の基準に選ばれない
    choose("ld-phase", "inspiration");
    click("ld-tab-lungs");
    $<HTMLInputElement>("ld-mode-classic")!.click();
    click("ld-run");
    await done();
    click("ld-tab-compare");
    await vi.waitFor(() => expect($("ld-history-no-baseline")).not.toBeNull());
    expect($<HTMLSelectElement>("ld-baseline")!.value).toBe("");
  });
});
