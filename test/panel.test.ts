// @vitest-environment jsdom
/** 画面を実際に開き、既定のまま（分割の方式だけ簡易へ切り替えて）最後まで操作する。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiTools } from "../src/ai/tools";
import { forgetStates } from "../src/host/session";
import { activate } from "../src/ui";
import { phantom, type PhantomOptions } from "./phantom";

HTMLCanvasElement.prototype.getContext = (() => ({
  fillRect: () => {},
  fillText: () => {},
  drawImage: () => {},
  putImageData: () => {},
  createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
})) as never;
HTMLCanvasElement.prototype.toBlob = function (done: BlobCallback) {
  done({ arrayBuffer: async () => new ArrayBuffer(8) } as Blob);
};
HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,AAAA";

function fakeHost(o: PhantomOptions & { modality?: string; env?: object } = {}) {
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
      ipp: [m[3], m[7], m[11]], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 2.5], unit: "HU", modality: "CT", sliceThickness: 1,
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
    expect($("ld-confirm-state")!.textContent).toContain("目視未確認");

    click("ld-tab-levels");
    await vi.waitFor(() => expect($("ld-levels")!.textContent).toContain("中（気管分岐部）"));
    click("ld-set-upper");
    await done();
    await vi.waitFor(() => expect($("ld-levels")!.querySelectorAll("tr")).toHaveLength(3));
    // タイルのスライス 76（0 始まり）→ 画像番号 77
    expect($("ld-levels")!.querySelectorAll("tr")[1]!.children[1]!.textContent).toBe("77");

    click("ld-tab-output");
    for (const [id, key] of [["ld-out-show", "show"], ["ld-out-seg-lung", "seg"], ["ld-out-sr", "sr"], ["ld-out-csv", "saveAs"]] as const) {
      click(id);
      await done();
      expect(calls[key]?.length).toBeGreaterThan(0);
    }
    click("ld-out-png");
    await done();
    expect(calls.saveAs).toHaveLength(2);

    click("ld-tab-compare");
    click("ld-save-record");
    await done();
    expect(JSON.parse(store()!).records).toHaveLength(1);
    expect(store()).not.toContain("SECRET");
    expect(status()).toContain("記録しました");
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
    click("ld-tab-output");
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
    click("ld-tab-output");
    expect($<HTMLButtonElement>("ld-out-dicom-pdf")!.disabled).toBe(true);
    expect($("ld-no-dicom-pdf")).not.toBeNull();
    (host as unknown as { getTargets: () => unknown[] }).getTargets = () => [{ ...target, studyUid: "9.9" }];
    click("ld-out-sr");
    await done();
    expect(calls.sr).toBeUndefined();
    expect(status()).toContain("タイルの検査が変わった");
  });
});
