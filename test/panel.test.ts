// @vitest-environment jsdom
/** 画面を実際に開き、既定のまま（分割の方式だけ簡易へ切り替えて）最後まで操作する。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiTools } from "../src/ai/tools";
import { forgetStates } from "../src/host/session";
import { activate } from "../src/ui";
import { phantom, type PhantomOptions } from "./phantom";

/** 描いた画素を要素に残す（モードやスライスで画像が変わったかを見る）。 */
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
  const canvas = this as HTMLCanvasElement & { __pixels?: Uint8ClampedArray };
  return {
    fillRect: () => {},
    fillText: () => {},
    drawImage: () => {},
    putImageData: (img: { data: Uint8ClampedArray }) => void (canvas.__pixels = img.data.slice()),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
  };
} as never;
HTMLCanvasElement.prototype.toBlob = function (done: BlobCallback) {
  done({ arrayBuffer: async () => new ArrayBuffer(8) } as Blob);
};
HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,AAAA";

function fakeHost(o: PhantomOptions & { modality?: string; env?: object; unit?: string } = {}) {
  const p = phantom(o);
  const [nx, ny, nz] = p.grid.dims;
  const m = p.grid.indexToWorld;
  const worldToIndex = [1 / m[0]!, 0, 0, -m[3]! / m[0]!, 0, 1 / m[5]!, 0, -m[7]! / m[5]!, 0, 0, 1 / m[10]!, -m[11]! / m[10]!, 0, 0, 0, 1];
  const calls: Record<string, unknown[]> = {};
  const log = (name: string, x: unknown) => (calls[name] ??= []).push(x);
  let store: string | null = null;
  const target = {
    tileId: "t1", patientKey: "PK", studyUid: "1.1", studyDate: "20261201", seriesUid: "1.2", seriesLabel: "CHEST", imageId: "x",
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
    compute: {
      runJob: async (job: { inputs: unknown[] }) => {
        log("runJob", job);
        return { ok: true, status: "ok", readFile: async () => new TextEncoder().encode(JSON.stringify(o.env)) };
      },
      status: async () => [],
    },
  };
  return { host: host as never, calls, target, store: () => store };
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => $<HTMLButtonElement>(id)!.click();
const status = () => $("ld-status")!.textContent!;
const pixels = (id: string) => ($(id) as HTMLCanvasElement & { __pixels?: Uint8ClampedArray }).__pixels!;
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

    await vi.waitFor(() => expect($("ld-levels")!.textContent).toContain("中（気管分岐部）"));
    click("ld-set-upper");
    await done();
    await vi.waitFor(() => expect($("ld-levels")!.querySelectorAll("tr")).toHaveLength(4)); // 見出し + 上・中・下（測定時に 3 つとも既定で入る）
    // タイルのスライス 76（0 始まり）→ 画像番号 77
    expect($("ld-levels")!.querySelectorAll("tr")[1]!.children[1]!.textContent).toBe("77");

    for (const [id, key] of [["ld-out-show", "show"], ["ld-out-seg-lung", "seg"], ["ld-out-sr", "sr"], ["ld-out-csv", "saveAs"]] as const) {
      click(id);
      await done();
      expect(calls[key]?.length).toBeGreaterThan(0);
    }
    click("ld-out-png");
    await done();
    expect(calls.saveAs).toHaveLength(2);
    click("ld-out-fusion-png");
    await done();
    expect(calls.saveAs).toHaveLength(3);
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

  it("結果: 4 つの表示モードで画像が変わり、MIP が 3 枚、Ax のスライスを選んで 3 断面にできる", { timeout: 60000 }, async () => {
    const { host } = fakeHost();
    activate(host);
    $<HTMLInputElement>("ld-mode-classic")!.click();
    // ファントムの肺は −850 HU なので、しきい値を −800 にして低吸収域に色が付くようにする
    const hu = $<HTMLInputElement>("ld-threshold")!;
    hu.value = "-800";
    hu.dispatchEvent(new Event("change"));
    click("ld-run");
    await done();
    const axByMode: Record<string, Uint8ClampedArray> = {};
    for (const m of ["plain", "laa", "fusion", "gas"]) {
      click(`ld-view-mode-${m}`);
      expect($(`ld-view-mode-${m}`)!.getAttribute("aria-pressed")).toBe("true");
      axByMode[m] = pixels("ld-ax");
      for (const id of ["ld-mip-cor", "ld-mip-sag-r", "ld-mip-sag-l"]) expect(pixels(id).some((v, i) => i % 4 !== 3 && v > 0), `${m} ${id}`).toBe(true);
    }
    const ms = Object.keys(axByMode);
    for (let a = 0; a < ms.length; a++) for (let b = a + 1; b < ms.length; b++) expect(same(axByMode[ms[a]!]!, axByMode[ms[b]!]!), `${ms[a]} vs ${ms[b]}`).toBe(false);
    expect($("ld-legend")!.textContent).toContain("0.70");

    const slider = $<HTMLInputElement>("ld-ax-slice")!;
    const before = pixels("ld-ax");
    const initial = slider.value;
    slider.value = String(Number(initial) + 6);
    slider.dispatchEvent(new Event("input"));
    expect($("ld-ax-label")!.textContent).toBe(`${Number(initial) + 6} / 120`);
    expect(same(before, pixels("ld-ax"))).toBe(false);

    click("ld-level-use-ax-upper");
    await vi.waitFor(() => expect($("ld-levels")!.querySelectorAll("tr")).toHaveLength(4)); // 見出し + 上・中・下（測定時に 3 つとも既定で入る）
    const rows = Array.from($("ld-levels")!.querySelectorAll("tr")).slice(1).map((r) => [r.children[0]!.textContent, r.children[1]!.textContent]);
    expect(rows.find((r) => r[0]!.startsWith("上"))![1]).toBe(String(Number(initial) + 6));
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
    expect(status()).toContain("0.9.0 以降が必要");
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
    for (const name of ["compute_density", "get_results", "get_histogram", "get_conditions"]) {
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
