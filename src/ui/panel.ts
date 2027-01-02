import type { PluginWindowHandle, Viewer2DPluginHost, ViewerTarget } from "../../graphy-plugin";
import { TOTALSEG_VERSION } from "../compute/lobes";
import { warnings } from "../core/conditions";
import type { Warning } from "../core/conditions";
import { drawGuides, lungRichestPosition, type Plane, planeAspect, planeMap, type PlaneMap, planeSize, pickPosition, type Position, renderPlane } from "../core/planes";
import { dicomDate, type PatientInfo, sexLabel } from "../core/patient";
import { FUSION_STOPS, GAS_STOPS, renderSlice, type ViewMode } from "../core/render";
import { renderVr3d, VIEW_PRESETS, type View3d } from "../core/volume3d";
import { withMiddleBottom, withMiddleTop, zoneSliceRanges } from "../core/zones";
import { NORM_CITATION } from "../core/kernelNorm";
import { defaultName, MAX_REFERENCES, NAME_MAX, type NormMismatch, type NormReference, registerCautions } from "../core/normReference";
import { changeGuide, comparable, GUIDE_CITATION, volumeAdjust } from "../core/longitudinal";
import { mismatches, type Phase, REGION_NAMES, sameNormalization, type SavedRecord, thresholdText } from "../core/report";
import { EXP_THRESHOLD_HU } from "../core/indices";
import { type EnvProblem, guessRole, PLUGIN_VERSION, Refusal, sessionFor } from "../host/session";
import { button, COLORS, el, input, note, row, select, table } from "./dom";
import { drawHistogram, HIST_COLORS, type HistId } from "./histogram";
import { flagText, refusalText, stageText, translator, warningText } from "./text";

type Tab = "lungs" | "results" | "compare" | "pair";
type Mode = "lobes-orch" | "lobes-ai" | "classic" | "imported";

// 0 に丸まる負の値を「-0.0」にしない
const fmt = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "—" : v.toFixed(d).replace(/^-(?=[0.]+$)/, ""));

const css = (stops: [number, number[]][]) => `linear-gradient(90deg,${stops.map(([, c]) => `rgb(${c.map(Math.round).join(",")})`).join(",")})`;
/** 色の凡例（左から右へ）。 */
const LEGEND = {
  fusion: { gradient: css(FUSION_STOPS), left: "−1000", right: "−700 HU" },
  gas: { gradient: css([...GAS_STOPS].reverse()), left: "1.00", right: "0.70" },
};

export function openPanel(host: Viewer2DPluginHost, target: ViewerTarget, win: PluginWindowHandle): void {
  const session = sessionFor(host, target);
  const s = session.s;
  const t = translator(host.locale);
  let tab: Tab = "lungs";
  let mode: Mode = s.labels ? s.method : "lobes-ai";
  /** 利用者が方式を選んだか（AI オーケストレータが使えると分かったとき、選び直しを上書きしない）。 */
  let modeChosen = !!s.labels;
  let view: ViewMode = "fusion";
  let alpha = 0.6;
  let airways = true;
  let usedCompute = false;
  let working = false;
  let env: EnvProblem | null = null;
  let axMap: { k0: number; dir: 1 | -1 } | null = null;
  let axMapRequested = false;
  let patient: PatientInfo | "error" | null = null;
  const roles = new Map<string, number>();
  const reportInput = { findings: "", author: "" };
  const threshold = { ...s.threshold };
  /** 再構成関数の正規化の基準の記録（null は読み込み中、"error" は読めなかった）。 */
  let refs: NormReference[] | "error" | null = null;
  let normRefId = "";
  /** 利用者が書き換えた登録名（null なら撮影条件から作った既定）。 */
  let normName: string | null = null;
  let normRegisterAsked = false;
  let normDeleteAsked = false;
  /** 描画のたびに作り直す、キャンバスへの描き込み。Ax のスライダーは Ax に関わるものだけを描き直す。 */
  let painters: (() => void)[] = [];
  /** 描画のあと（要素が画面に付いてから）に走らせるもの。ヒストグラムの幅の取得と VR の取り付け。 */
  let afterRender: (() => void)[] = [];
  const histShown: Record<HistId, boolean> = { all: true, right: true, left: true };
  let pmOwner: unknown = null;
  let pmCache: PlaneMap | null = null;
  // VR（自前の 3D 描画）: キャンバスは描画のたびに作り直さず使い回す。向きと殻の表示は画面を作り直しても保つ
  const vrView: View3d = { ...VIEW_PRESETS.front };
  let vrShell = true;
  let vrDragging = false;
  let vrFrame = 0;
  const vrCanvas = el("canvas", { testid: "ld-vr", style: "display:block;width:100%;height:100%;background:#000;cursor:grab;touch-action:none" });
  const vrMessage = el("div", { testid: "ld-vr-message", style: `position:absolute;left:8px;right:8px;top:24px;font-size:12px;color:${COLORS.muted};pointer-events:none` });

  const status = el("div", { testid: "ld-status", style: `font-size:12px;color:${COLORS.muted};min-height:18px` });
  const bar = el("progress", { testid: "ld-progress", max: 1, value: 0, style: "width:180px;display:none" });
  const cancel = button(t("中止", "Cancel"), "ld-cancel", () => session.cancel());
  cancel.style.display = "none";
  const patientBar = el("div", { testid: "ld-patient", style: `display:flex;gap:28px;flex-wrap:wrap;align-items:flex-end;padding:8px 12px;background:#0f1a27;border:1px solid ${COLORS.line};border-radius:4px` });
  const chips = el("div", { testid: "ld-chips", style: "display:flex;gap:6px;flex-wrap:wrap" });
  const banner = el("div", { testid: "ld-warnings" });
  const left = el("div", { style: "flex:0 0 268px;display:flex;flex-direction:column;gap:10px;min-width:0" });
  const center = el("div", { testid: "ld-body", style: "flex:1 1 560px;min-width:0;display:flex;flex-direction:column;gap:10px" });
  const right = el("div", { style: "flex:0 0 292px;display:flex;flex-direction:column;gap:10px;min-width:0" });

  win.container.style.cssText += `font:13px system-ui,sans-serif;background:${COLORS.bg};color:${COLORS.text};padding:12px;overflow:auto;display:flex;flex-direction:column;gap:8px;box-sizing:border-box;height:100%`;
  win.container.append(
    row(note(`${t("肺野の低吸収域（研究用）", "Lung low-attenuation (research)")}　${target.seriesLabel}　v${PLUGIN_VERSION}`, COLORS.text), note(t("研究・教育用です。診断には使わないでください。正常・異常の判定はしません。", "Research and education only. Not for diagnosis. No normal/abnormal judgement."), COLORS.warn)),
    patientBar,
    chips,
    banner,
    row(bar, cancel, status),
    el("div", { style: "display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start" }, left, center, right),
  );

  const say = (text: string, error = false) => {
    status.textContent = text;
    status.style.color = error ? COLORS.error : COLORS.muted;
  };

  /** 時間のかかる操作を 1 つずつ実行する。 */
  async function run(label: string, job: (progress: (f: number, m: string) => void) => Promise<string | void>): Promise<void> {
    if (working) return;
    working = true;
    bar.style.display = "";
    cancel.style.display = "";
    bar.value = 0;
    const started = Date.now();
    let stage = "";
    const show = () => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      say(`${label}${stage ? `（${stageText(t, stage)}）` : ""} ${t("経過", "elapsed")} ${elapsed}`);
    };
    show();
    const timer = setInterval(show, 1000);
    render();
    try {
      const message = await job((f, m) => {
        bar.value = f;
        stage = m;
        show();
      });
      clearInterval(timer);
      say(message ?? t("完了しました。", "Done."));
    } catch (e) {
      clearInterval(timer);
      if (e instanceof Refusal) say(refusalText(t, e.code, e.message), e.code !== "cancelled");
      else say(`${t("失敗", "Failed")}: ${e instanceof Error ? e.message : String(e)}`, true);
    } finally {
      clearInterval(timer);
      working = false;
      bar.style.display = "none";
      cancel.style.display = "none";
      render();
    }
  }

  const analyze = () =>
    run(t("解析しています", "Analyzing"), async (progress) => {
      env = null;
      if (mode === "lobes-orch") {
        // 画像を送る同意は、実際に送る提供側（MONAI Bundle）が別の画面で出す
        usedCompute = true;
        await session.segmentLobesViaOrchestrator(progress);
      } else if (mode === "lobes-ai") {
        usedCompute = true;
        env = await session.segmentLobes(airways, progress);
        if (env) return t("実行の前に、計算機の準備が必要です。画像は送っていません。", "The compute environment is not ready. No image was sent.");
      } else if (mode === "classic") await session.segmentClassic(progress);
      else await session.importMasks(roles, progress);
      await session.measure(threshold, progress);
      if (!s.conditionsRead) await session.loadConditions().catch(() => {});
      tab = "results";
    });

  const recompute = () => run(t("計算しています", "Computing"), async (progress) => void (await session.measure(threshold, progress)));

  const saved = (r: { ok: boolean; cancelled?: boolean; canceled?: boolean; error?: string; filePath?: string }) => {
    if (r.ok) return r.filePath ? `${t("保存しました", "Saved")}: ${r.filePath}` : t("保存しました。", "Saved.");
    if (r.cancelled || r.canceled) return t("保存を取り消しました。", "Save cancelled.");
    throw new Refusal("save-failed", r.error ?? "");
  };

  // ---- 画像 -----------------------------------------------------------------

  const ready = () => !!s.volume && !!s.labels && !s.busy && s.volume.data.length > 0;

  /** Ax のスライス番号（タイルの数え方・1 始まり）とボリュームの k の対応。 */
  const stackNo = (k: number) => (axMap ? (k - axMap.k0) * axMap.dir : k) + 1;
  const kOfNo = (n: number) => (axMap ? axMap.k0 + (n - 1) * axMap.dir : n - 1);

  function ensurePos(): Position | undefined {
    if (!ready()) return undefined;
    if (!axMapRequested) {
      axMapRequested = true;
      void session.stackMap().then((m) => {
        axMap = m;
        render();
      }).catch(() => {
        axMap = { k0: 0, dir: 1 };
      });
    }
    return (s.position ??= lungRichestPosition(s.labels!, s.volume!));
  }
  const ensureAx = (): number | undefined => ensurePos()?.k;
  const mapOf = (v: NonNullable<typeof s.volume>): PlaneMap => {
    if (pmOwner !== v) {
      pmOwner = v;
      pmCache = planeMap(v);
    }
    return pmCache!;
  };
  const setPosition = (p: Position) => {
    s.position = p;
    repaint();
  };

  function canvasFor(width: number, height: number, aspect = 1, testid?: string): HTMLCanvasElement {
    return el("canvas", { testid, width, height, style: `width:100%;height:auto;aspect-ratio:${width}/${height * aspect};background:#000;display:block` });
  }

  function paintSlice(canvas: HTMLCanvasElement, k: number, m: ViewMode): void {
    const ctx = canvas.getContext("2d");
    if (!ctx || !ready()) return;
    const v = s.volume!;
    const [nx, ny] = v.dims;
    const image = ctx.createImageData(nx, ny);
    image.data.set(renderSlice(v.data, s.labels!, v, k, s.threshold, m, alpha));
    ctx.putImageData(image, 0, 0);
  }

  function paintPlane(canvas: HTMLCanvasElement, plane: Plane): void {
    const ctx = canvas.getContext("2d");
    const pos = ensurePos();
    if (!ctx || !pos || !ready()) return;
    const v = s.volume!;
    const index = plane === "ax" ? pos.k : plane === "cor" ? pos.j : pos.i;
    const img = renderPlane(v.data, s.labels!, v, plane, index, s.threshold, view === "outline" ? "plain" : view, alpha);
    const image = ctx.createImageData(img.width, img.height);
    image.data.set(img.rgba);
    ctx.putImageData(image, 0, 0);
    drawGuides(ctx, mapOf(v), plane, pos, s.density?.zones ?? null, 1, 1, img.width, img.height);
  }

  const repaint = () => painters.forEach((p) => p());

  /** Ax（スライス送り）だけの画像。① 抽出で肺の輪郭を確かめるのに使う。 */
  function axBlock(m: () => ViewMode): Node {
    const pos = ensurePos();
    const v = s.volume;
    if (!pos || !v) return note(t("画像はまだありません。", "No image yet."));
    const [nx, ny] = v.dims;
    const canvas = canvasFor(nx, ny, v.spacing[1] / v.spacing[0], "ld-ax");
    const label = el("span", { testid: "ld-ax-label", textContent: `${stackNo(pos.k)} / ${v.dims[2]}`, style: "min-width:64px;text-align:right" });
    const slider = input({ type: "range", testid: "ld-ax-slice", min: "1", max: String(v.dims[2]), value: String(stackNo(pos.k)), style: "flex:1;padding:0" });
    slider.oninput = () => {
      const k = Math.max(0, Math.min(v.dims[2] - 1, kOfNo(Number(slider.value))));
      label.textContent = `${stackNo(k)} / ${v.dims[2]}`;
      setPosition({ ...ensurePos()!, k });
    };
    painters.push(() => paintSlice(canvas, ensurePos()!.k, m()));
    return el("div", { style: "display:flex;flex-direction:column;gap:4px;min-width:0" },
      el("div", { style: "position:relative" }, canvas, el("span", { textContent: "Ax", style: "position:absolute;left:6px;top:4px;color:#fff;font-size:11px;text-shadow:0 0 3px #000" })),
      row(t("スライス", "Slice"), slider, label));
  }

  /** MPR の 1 面。クリックとスライダーで、3 面共通の位置を動かす。 */
  function planeBlock(plane: Plane, caption: string, testid: string): Node {
    const v = s.volume!;
    const pm = mapOf(v);
    const size = planeSize(pm, plane);
    const canvas = canvasFor(size.width, size.height, planeAspect(v, plane), testid);
    canvas.style.cursor = "crosshair";
    canvas.onclick = (e) => {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      setPosition(pickPosition(pm, plane, ((e.clientX - r.left) / r.width) * size.width, ((e.clientY - r.top) / r.height) * size.height, ensurePos()!));
    };
    const count = plane === "ax" ? pm.nz : plane === "cor" ? pm.ny : pm.nx;
    const valueOf = (p: Position) => (plane === "ax" ? stackNo(p.k) : plane === "cor" ? p.j + 1 : p.i + 1);
    const label = el("span", { testid: `${testid}-label`, style: "min-width:64px;text-align:right" });
    const slider = input({ type: "range", testid: `${testid}-slice`, min: "1", max: String(count), style: "flex:1;padding:0" });
    slider.oninput = () => {
      const n = Number(slider.value);
      const now = ensurePos()!;
      setPosition(plane === "ax" ? { ...now, k: Math.max(0, Math.min(pm.nz - 1, kOfNo(n))) } : plane === "cor" ? { ...now, j: n - 1 } : { ...now, i: n - 1 });
    };
    painters.push(() => {
      paintPlane(canvas, plane);
      const p = ensurePos()!;
      slider.value = String(valueOf(p));
      label.textContent = `${valueOf(p)} / ${count}`;
    });
    return el("div", { style: "display:flex;flex-direction:column;gap:4px;min-width:0" },
      el("div", { style: "position:relative" }, canvas, el("span", { textContent: caption, style: "position:absolute;left:6px;top:4px;color:#fff;font-size:11px;text-shadow:0 0 3px #000" })),
      row(slider, label));
  }

  /** VR の描画。肺のマスクの内側だけ。殻は灰青、低吸収域は黄。ドラッグ中は半分の解像度。 */
  const VR_SIZE = 320;
  function paintVr(): void {
    const vol = session.vr3d();
    if (!vol) {
      vrMessage.textContent = t("肺が見つからないため、3D 表示はありません。", "No lung was found, so there is no 3D view.");
      return;
    }
    vrMessage.textContent = "";
    const ctx = vrCanvas.getContext("2d");
    if (!ctx) return;
    const size = vrDragging ? VR_SIZE / 2 : VR_SIZE;
    vrCanvas.width = size;
    vrCanvas.height = size;
    const img = ctx.createImageData(size, size);
    img.data.set(renderVr3d(vol, vrView, size, size, { shell: vrShell }));
    ctx.putImageData(img, 0, 0);
  }

  function scheduleVr(): void {
    if (vrFrame) return;
    const run = () => {
      vrFrame = 0;
      paintVr();
    };
    vrFrame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(run) : (setTimeout(run, 0) as unknown as number);
  }

  /** ドラッグで回す（左右 = 患者の長軸まわり、上下 = 見下ろす角）。 */
  vrCanvas.addEventListener("pointerdown", (e: PointerEvent) => {
    vrDragging = true;
    vrCanvas.style.cursor = "grabbing";
    vrCanvas.setPointerCapture?.(e.pointerId);
    let x = e.clientX;
    let y = e.clientY;
    const move = (m: PointerEvent) => {
      vrView.yaw += (m.clientX - x) * 0.012;
      vrView.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, vrView.pitch + (m.clientY - y) * 0.012));
      x = m.clientX;
      y = m.clientY;
      scheduleVr();
    };
    const up = () => {
      vrCanvas.removeEventListener("pointermove", move);
      vrCanvas.removeEventListener("pointerup", up);
      vrCanvas.removeEventListener("pointercancel", up);
      vrDragging = false;
      vrCanvas.style.cursor = "grab";
      scheduleVr();
    };
    vrCanvas.addEventListener("pointermove", move);
    vrCanvas.addEventListener("pointerup", up);
    vrCanvas.addEventListener("pointercancel", up);
  });

  /** VR: プラグイン自身が描く 3D。肺の殻と、その中の低吸収域（黄）。表示用で、測定値ではない。 */
  function vrBlock(): Node {
    const names: [keyof typeof VIEW_PRESETS, string, string][] = [["front", "前", "Front"], ["back", "後", "Back"], ["right", "右", "Right"], ["left", "左", "Left"], ["top", "上", "Top"]];
    const buttons = names.map(([key, ja, en]) => button(t(ja, en), `ld-vr-view-${key}`, () => {
      Object.assign(vrView, VIEW_PRESETS[key]);
      scheduleVr();
    }));
    const shell = input({ type: "checkbox", testid: "ld-vr-shell", checked: vrShell });
    shell.onchange = () => {
      vrShell = shell.checked;
      scheduleVr();
    };
    afterRender.push(() => setTimeout(paintVr, 0));
    return el("div", { style: "display:flex;flex-direction:column;gap:4px;min-width:0" },
      el("div", { style: "position:relative;width:100%;aspect-ratio:1/1;background:#000;overflow:hidden" }, vrCanvas, vrMessage,
        el("span", { textContent: "VR", style: "position:absolute;left:6px;top:4px;color:#fff;font-size:11px;text-shadow:0 0 3px #000;pointer-events:none" })),
      row(...buttons, el("label", { style: "display:inline-flex;gap:4px;align-items:center;cursor:pointer" }, shell, t("肺の殻", "Lung shell"))),
      note(t("黄 = 低吸収域（濃いほど多い）。ドラッグで回転。表示用で、測定値ではありません。", "Yellow = low-attenuation areas (denser = more). Drag to rotate. For display; not a measurement.")));
  }

  function mprBlock(): Node {
    const pos = ensurePos();
    if (!pos || !s.volume) return note(t("画像はまだありません。", "No image yet."));
    return el("div", { testid: "ld-mpr", style: "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-items:start" },
      planeBlock("ax", "Ax", "ld-ax"),
      planeBlock("cor", "Cor", "ld-cor"),
      planeBlock("sag", "Sag", "ld-sag"),
      vrBlock());
  }

  // ---- 左: 撮影条件と設定 ------------------------------------------------------

  const panel = (title: string, ...children: (Node | null)[]) =>
    el("div", { style: `background:${COLORS.panel};border:1px solid ${COLORS.line};border-radius:6px;padding:8px 10px;display:flex;flex-direction:column;gap:6px` },
      el("div", { textContent: title, style: "font-weight:bold" }), ...children);

  const dot = (kind: "ok" | "warn" | "none") =>
    el("span", { textContent: "● ", style: `color:${{ ok: "#6fcf97", warn: COLORS.warn, none: "#8795a5" }[kind]}` });

  function conditionsPanel(): Node {
    if (!s.conditionsRead) {
      return panel(t("撮影条件", "Acquisition"), button(t("撮影条件を読む", "Read acquisition settings"), "ld-read-conditions", () => void run(t("読み込んでいます", "Reading"), async () => session.loadConditions())));
    }
    const c = s.conditions;
    const w = new Set<Warning>(warnings(c));
    const unknown = t("記録なし", "not recorded");
    const cell = (label: string, value: string | null, kind: "ok" | "warn" | "none") =>
      [el("span", { textContent: label, style: `color:${COLORS.muted}` }), el("span", {}, dot(kind), value ?? unknown)];
    const air = s.tracheaAir;
    const items = [
      ...cell(t("検査日", "Study date"), dicomDate(String(target.studyDate ?? "")) || null, target.studyDate ? "ok" : "none"),
      ...cell(t("装置", "Scanner"), [c.manufacturer, c.model].filter(Boolean).join(" ") || null, c.manufacturer || c.model ? "ok" : "none"),
      ...cell(t("再構成関数", "Kernel"), c.kernel, !c.kernel ? "none" : w.has("kernel-unverified") ? "warn" : "ok"),
      ...cell(t("スライス厚", "Thickness"), c.sliceThicknessMm === null ? null : `${c.sliceThicknessMm} mm`, c.sliceThicknessMm === null ? "none" : w.has("thick-slice") ? "warn" : "ok"),
      ...cell(t("管電圧", "kVp"), c.kvp === null ? null : `${c.kvp} kV`, c.kvp === null ? "none" : "ok"),
      ...cell("CTDIvol", c.ctdiVolMgy === null ? null : `${c.ctdiVolMgy} mGy`, c.ctdiVolMgy === null ? "none" : w.has("dose-above-profile") ? "warn" : "ok"),
      ...cell(t("造影剤", "Contrast"), c.contrastAgent, c.contrastAgent ? "warn" : "none"),
      ...cell(t("気管内空気", "Tracheal air"), air ? `${air.meanHu.toFixed(1)} HU (SD ${air.sdHu.toFixed(1)})` : t("未計測", "not measured"), "none"),
    ];
    return panel(
      t("撮影条件", "Acquisition"),
      el("div", { testid: "ld-conditions", style: "display:grid;grid-template-columns:auto 1fr;gap:3px 10px;font-size:12px" }, ...items),
      note(t("● 緑: 定量の指針の範囲内　● 黄: 範囲外・注意　● 灰: 記録なし（「問題なし」ではありません）", "Green: within the guideline. Yellow: outside it. Grey: not recorded (not the same as fine)."), COLORS.muted),
      note(t("気管内空気は装置の状態の目安です（空気は理論上 −1000 HU）。値の補正はしません。", "Tracheal air indicates scanner calibration (air is nominally -1000 HU). No correction is applied.")),
    );
  }

  function maskRoles(): Node {
    const segments = session.maskSegments();
    if (!segments.length) return note(t("このタイルにマスクがありません。ROI マネージャで作るか、読み込んでください。", "No masks on this tile."), COLORS.warn);
    const options: [string, string][] = [
      ["0", t("使わない", "ignore")],
      ["7", t("右肺", "right lung")],
      ["8", t("左肺", "left lung")],
      ["1", t("右上葉", "RUL")],
      ["2", t("右中葉", "RML")],
      ["3", t("右下葉", "RLL")],
      ["4", t("左上葉", "LUL")],
      ["5", t("左下葉", "LLL")],
      ["9", t("気管（除く）", "trachea (exclude)")],
      ["6", t("気管支（除く）", "bronchi (exclude)")],
    ];
    return el(
      "div",
      { testid: "ld-masks", style: "display:flex;flex-direction:column;gap:4px" },
      ...segments.map((m) => {
        const key = `${m.segmentationId}:${m.segmentIndex}`;
        const name = m.segmentLabel ?? m.label ?? `segment ${m.segmentIndex}`;
        if (!roles.has(key)) roles.set(key, guessRole(name));
        return row(el("span", { textContent: name, style: "min-width:220px" }), select(`ld-role-${m.segmentIndex}`, options, String(roles.get(key)), (v) => roles.set(key, Number(v))));
      }),
    );
  }

  function settingsPanel(): Node {
    const radio = (value: Mode, label: string, help: string) => {
      const r = input({ type: "radio", name: "ld-mode", testid: `ld-mode-${value}`, checked: mode === value, style: "margin:0" });
      r.onchange = () => {
        mode = value;
        modeChosen = true;
        env = null;
        render();
      };
      return el("label", { style: "display:block;cursor:pointer" }, r, ` ${label}`, note(help));
    };
    const check = input({ type: "checkbox", testid: "ld-airways", checked: airways });
    check.onchange = () => (airways = check.checked);
    const hu = input({ type: "number", testid: "ld-threshold", value: String(threshold.hu), min: "-1024", max: "-500", step: "10", style: "width:80px" });
    hu.onchange = () => {
      const v = Math.round(Number(hu.value));
      if (Number.isFinite(v) && v >= -1024 && v <= -500) threshold.hu = v;
      hu.value = String(threshold.hu);
    };
    const op = select("ld-operator", [["<", t("未満 (<)", "below (<)")], ["<=", t("以下 (≤)", "at or below (≤)")]], threshold.operator, (v) => (threshold.operator = v as "<" | "<="));
    const again = button(t("再計算", "Recompute"), "ld-recompute", () => void recompute());
    again.disabled = working || !s.labels;
    const alphaInput = input({ type: "range", testid: "ld-alpha", min: "0", max: "100", value: String(Math.round(alpha * 100)), style: "flex:1;padding:0" });
    const alphaText = el("span", { textContent: `${Math.round(alpha * 100)} %`, style: "min-width:40px;text-align:right" });
    alphaInput.oninput = () => {
      alpha = Number(alphaInput.value) / 100;
      alphaText.textContent = `${alphaInput.value} %`;
      repaint();
    };
    const bold = (text: string) => el("div", { textContent: text, style: "font-weight:bold;margin-top:4px" });
    return panel(
      t("設定（パラメータ）", "Settings"),
      bold(t("肺野の抽出", "Lung segmentation")),
      radio("lobes-orch", t("肺葉（AI・同梱の MONAI 経由）", "Lobes (AI, via the bundled MONAI)"), t(
        "AI オーケストレータ経由で、MONAI Bundle の wholeBody_ct_segmentation（肺葉 5 つ＋気管）を使います。TotalSegmentator は要りません。画像は外部の計算機へ、同意のあとに送ります（MONAI Bundle の画面で確認します）。気管支は除けません（気管だけ除きます）。",
        "Uses MONAI Bundle's wholeBody_ct_segmentation (5 lobes + trachea) through the AI Orchestrator. TotalSegmentator is not needed. The image is sent to the compute endpoint after your consent (asked by MONAI Bundle). Bronchi are not excluded (trachea only).",
      )),
      radio("lobes-ai", t("肺葉（AI）", "Lobes (AI)"), t(
        `TotalSegmentator ${TOTALSEG_VERSION} を外部の計算機（Colab・Jupyter・この PC）で実行します。画像は本体が匿名化し、同意のあとに送ります。重みは計算機側で取得します。切除後などで欠けた肺葉も出力されることがあります。CPU でも動きますが時間がかかります。`,
        `Runs TotalSegmentator ${TOTALSEG_VERSION} on a compute endpoint. Images are de-identified and sent after your consent. May output a lobe that was resected. CPU works but is slow.`,
      )),
      mode === "lobes-ai" ? el("label", {}, check, t(" 気管支も肺から除く", " Exclude bronchi from the lungs")) : null,
      radio("classic", t("左右の肺のみ（簡易）", "Left and right lungs (threshold)"), t(
        "この PC の中だけで、しきい値と連結成分で抽出します。肺葉は出ません。浸潤や線維化の強い所は欠けます。",
        "Local threshold-based extraction. No lobes. Dense disease may be left out.",
      )),
      radio("imported", t("読み込んだマスク", "Existing masks"), t(
        "ROI マネージャの肺・肺葉のマスク（他のプラグインの結果や、手で直したもの）を使います。",
        "Use lung or lobe masks from the ROI manager.",
      )),
      mode === "imported" ? maskRoles() : null,
      bold(t("低吸収域", "Low-attenuation area")),
      row(t("しきい値", "Threshold"), hu, "HU", op, again),
      note(t("既定は −950 HU（未満）。結果とレポートに、使ったしきい値を必ず記録します。", "Default: below -950 HU. The threshold used is always recorded.")),
      bold("Gas Fraction"),
      note(t(
        "肺の中のボクセルごとに CT 値 ÷ (−1000)（単位なし）。0 未満・1 超も丸めません。領域の値はその平均で、平均 HU ÷ (−1000) と同じです。",
        "Per lung voxel: HU ÷ (-1000), unitless; not clamped. A region's value is the mean, identical to mean HU ÷ (-1000).",
      )),
      bold(t("表示", "Display")),
      row(t("フュージョンの透明度", "Fusion opacity"), alphaInput, alphaText),
      note(t("色の範囲（固定）: 密度フュージョン −1000〜−700 HU ／ Gas Fraction 1.00〜0.70", "Fixed colour ranges: density fusion -1000 to -700 HU; Gas Fraction 1.00 to 0.70.")),
    );
  }

  // ---- 中央 ① 抽出 ----------------------------------------------------------

  function confirmBlock(): Node[] {
    const confirm = input({ type: "checkbox", testid: "ld-confirmed", checked: s.confirmed });
    confirm.onchange = () => {
      s.confirmed = confirm.checked;
      render();
    };
    return [
      el("label", {}, confirm, t(" 抽出の範囲を画像で確かめた（結果とレポートに「目視確認済み」と記録します）", " I checked the segmentation on the images")),
      note(
        s.confirmed ? t("目視確認済み", "Visually confirmed") : t("目視未確認の値です。画像で肺の輪郭を確かめてください。", "Not visually confirmed."),
        s.confirmed ? COLORS.muted : COLORS.warn,
        "ld-confirm-state",
      ),
    ];
  }

  function lungsTab(): Node[] {
    const start = button(t("抽出して解析", "Segment and analyze"), "ld-run", () => void analyze());
    start.disabled = working;
    start.style.cssText += `;background:${COLORS.accent};color:#06101c;font-weight:bold;padding:6px 18px`;
    const out: (Node | null)[] = [
      note(t("1. 左の「設定」で方式を選ぶ　→　2. 実行する　→　3. 下の画像で肺の輪郭を確かめる", "1. Choose a method in Settings  →  2. Run  →  3. Check the outline below")),
      row(start),
    ];
    if (env) {
      const command = el("code", { testid: "ld-install-command", textContent: env.command, style: `display:block;background:${COLORS.panel};padding:8px;user-select:all;word-break:break-all` });
      out.push(
        note(env.problem ?? t(`足りないパッケージ: ${env.packages.join(", ")}`, `Missing: ${env.packages.join(", ")}`), COLORS.warn, "ld-env"),
        env.command ? command : null,
        env.command
          ? row(button(t("コマンドをコピー", "Copy"), "ld-copy", () => void navigator.clipboard?.writeText(env!.command)), note(t("入れたあと、もう一度「抽出して解析」を押してください（再確認します）。", "Install, then run again.")))
          : null,
      );
    }
    if (s.labels) {
      out.push(
        note(`${t("抽出の方法", "Segmentation")}: ${s.methodDetail}`),
        ...s.flags.map((f) => note(flagText(t, f), COLORS.warn)),
        axBlock(() => "outline"),
        ...confirmBlock(),
        row(button(t("画像に重ねて確かめる・直す", "Show on the images"), "ld-show", () => void run(t("表示しています", "Showing"), async () => {
          await session.showMasks();
          return t("ROI マネージャにマスクを出しました。ブラシで直したら「読み込んだマスク」で解析し直してください。", "Masks added to the ROI manager. After editing, re-run with \"Existing masks\".");
        }))),
      );
    } else {
      out.push(note(t("まだ抽出していません。", "Nothing segmented yet.")));
    }
    return out.filter((n): n is Node => n !== null);
  }

  /** 全肺・右肺・左肺の分布を重ねて描く。幅は領域の表と同じ（親の幅）。チェックで表示を切り替える。 */
  function histogramBlock(): Node[] {
    const d = s.density!;
    const HEIGHT = 170;
    const all: { id: HistId; label: string; hist: ArrayLike<number> }[] = [
      { id: "all", label: t("両肺", "Both lungs"), hist: d.histogram },
      { id: "right", label: t("右肺", "Right lung"), hist: d.sideHistograms.right },
      { id: "left", label: t("左肺", "Left lung"), hist: d.sideHistograms.left },
    ];
    const canvas = el("canvas", { testid: "ld-histogram", style: `display:block;width:100%;height:${HEIGHT}px;background:${COLORS.panel}` });
    const draw = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const w = canvas.clientWidth || 540;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(HEIGHT * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawHistogram(ctx, w, HEIGHT, all.filter((x) => histShown[x.id]), d.threshold.hu, t("表示する分布がありません（チェックを入れてください）", "No distribution is shown (tick a box)."));
    };
    const checks = all.map((x) => {
      const box = input({ type: "checkbox", testid: `ld-hist-${x.id}`, checked: histShown[x.id] });
      box.onchange = () => {
        histShown[x.id] = box.checked;
        draw();
      };
      return el("label", { style: "display:inline-flex;gap:4px;align-items:center;cursor:pointer" }, box, el("span", { textContent: "━", style: `color:${HIST_COLORS[x.id]};font-weight:bold` }), x.label);
    });
    afterRender.push(() => {
      draw();
      if (typeof ResizeObserver !== "undefined") new ResizeObserver(draw).observe(canvas);
    });
    return [
      el("div", { textContent: t("CT 値の分布", "HU distribution"), style: "font-weight:bold;margin-top:6px" }),
      row(...checks),
      canvas,
      note(t("縦軸は系列ごとの最大で揃えた相対値（左右の容積の差に関係なく形を比べます）。黄色の線はしきい値。", "The vertical axis is relative to each series' own maximum (shapes can be compared regardless of volume). The yellow line is the threshold.")),
    ];
  }

  // ---- 中央 ② 結果 ----------------------------------------------------------

  function regionTable(): HTMLTableElement {
    const d = s.density!;
    const name = (id: string) => t(REGION_NAMES[id]?.ja ?? id, REGION_NAMES[id]?.en ?? id);
    const byId = new Map(d.regions.map((r) => [r.id, r]));
    const groups: [string, string[]][] = [
      [t("全体", "Whole"), ["all", "right", "left"]],
      [t("肺葉", "Lobes"), ["RUL", "RML", "RLL", "LUL", "LLL"]],
      [d.zones?.source === "manual" ? t("肺野（利用者が境界を指定）", "Zones (boundaries set manually)") : t("肺野（両肺の上端〜下端の高さを 3 等分）", "Zones (equal thirds of the craniocaudal extent of both lungs)"), ["right-upper", "right-middle", "right-lower", "left-upper", "left-middle", "left-lower"]],
    ];
    const cell = `border:1px solid ${COLORS.line};padding:2px 8px`;
    const head = [t("領域", "Region"), t("容積 (mL)", "Volume (mL)"), t("低吸収域 (mL)", "LAA (mL)"), `LAA% (${thresholdText(d.threshold)})`, "Perc15 (HU)", "Perc1 (HU)", t("平均 (HU)", "Mean (HU)"), t("Gas Fraction 平均", "Mean Gas Fraction"),
      ...(s.norm ? [t("LAA% 正規化後", "LAA% normalized"), t("Perc15 正規化後 (HU)", "Perc15 normalized (HU)")] : [])];
    const normById = new Map(s.norm?.report.regions.map((r) => [r.id, r]));
    const rows: HTMLElement[] = [el("tr", {}, ...head.map((h) => el("th", { textContent: h, style: `${cell};text-align:left;color:${COLORS.muted}` })))];
    for (const [title, ids] of groups) {
      const present = ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
      if (!present.length) continue;
      rows.push(el("tr", {}, el("td", { textContent: title, colSpan: head.length, style: `${cell};background:${COLORS.bg};color:${COLORS.muted};font-weight:bold` })));
      for (const r of present) {
        const values = [name(r.id), fmt(r.volumeMl, 0), fmt(r.laaVolumeMl, 0), fmt(r.laaPercent), String(r.perc15), String(r.perc1), fmt(r.meanHu, 0), fmt(r.gasFraction, 3),
          ...(s.norm ? [fmt(normById.get(r.id)?.laaPercent), normById.has(r.id) ? String(normById.get(r.id)!.perc15) : "—"] : [])];
        rows.push(el("tr", {}, ...values.map((v, i) => el("td", { textContent: v, style: `${cell}${i ? ";text-align:right" : ";white-space:nowrap"}${i === 7 ? ";font-weight:bold" : ""}` }))));
      }
    }
    return el("table", { testid: "ld-results", style: "border-collapse:collapse;font-size:12px;width:100%" }, ...rows);
  }

  const modeButtons = (): Node => {
    const modes: [ViewMode, string][] = [["plain", t("原画", "Original")], ["laa", t("低吸収域", "LAA")], ["fusion", t("密度フュージョン", "Density fusion")], ["gas", "Gas Fraction"]];
    const group = el("span", { style: "display:inline-flex" }, ...modes.map(([id, label]) => {
      const b = button(label, `ld-view-mode-${id}`, () => {
        view = id;
        render();
      });
      b.style.cssText += `;border-radius:0;${view === id ? `background:${COLORS.accent};color:#06101c;font-weight:bold` : ""}`;
      b.setAttribute("aria-pressed", String(view === id));
      return b;
    }));
    const legend = view === "fusion" || view === "gas" ? LEGEND[view] : null;
    const bar = legend
      ? el("span", { testid: "ld-legend", style: `display:inline-flex;gap:6px;align-items:center;font-size:11px;color:${COLORS.muted}` },
        legend.left, el("span", { style: `display:inline-block;width:150px;height:10px;background:${legend.gradient}` }), `${legend.right}${view === "gas" ? t("（単位なし）", " (unitless)") : ""}`)
      : view === "laa"
        ? el("span", { style: `font-size:11px;color:${COLORS.muted}` }, el("span", { textContent: "■ ", style: "color:#ffbe00" }), `${thresholdText(s.threshold)}`)
        : null;
    return row(group, bar);
  };

  /** 肺野（上・中・下）の境界。既定は 3 等分。中の上端・下端を、Ax の位置か本体の表示中の断面で指定できる。 */
  function zonesBlock(): Node[] {
    const d = s.density!;
    const v = s.volume;
    if (!d.zones || !v) return [];
    const ranges = zoneSliceRanges(v, d.zones);
    const span = (r: [number, number] | null) => {
      if (!r) return t("なし", "none");
      const a = stackNo(r[0]);
      const b = stackNo(r[1]);
      return `${Math.min(a, b)}–${Math.max(a, b)}`;
    };
    const how = d.zones.source === "manual" ? t("利用者が指定", "set manually") : t("両肺の上端〜下端の高さの 3 等分（既定）", "equal thirds of the craniocaudal extent of both lungs (default)");
    const apply = (b: ReturnType<typeof withMiddleTop> | null) => run(t("計算しています", "Computing"), async (progress) => void (await session.setZones(b, progress)));
    const zones = d.zones;
    const atAx = (fn: typeof withMiddleTop) => () => void apply(fn(v, zones, ensureAx()!));
    const atViewer = (fn: typeof withMiddleTop) => () =>
      void run(t("読み込んでいます", "Reading"), async (progress) => {
        const k = (await session.currentSlice()).k;
        await session.setZones(fn(v, zones, k), progress);
      });
    const buttons = [
      button(t("Ax の位置を、中の上端にする", "Set the Ax slice as the top of the middle zone"), "ld-zone-top-ax", atAx(withMiddleTop)),
      button(t("Ax の位置を、中の下端にする", "Set the Ax slice as the bottom of the middle zone"), "ld-zone-bottom-ax", atAx(withMiddleBottom)),
      button(t("本体の表示中の断面を、中の上端にする", "Set the viewer slice as the top of the middle zone"), "ld-zone-top-viewer", atViewer(withMiddleTop)),
      button(t("本体の表示中の断面を、中の下端にする", "Set the viewer slice as the bottom of the middle zone"), "ld-zone-bottom-viewer", atViewer(withMiddleBottom)),
      button(t("3 等分（既定）に戻す", "Reset to equal thirds"), "ld-zone-reset", () => void apply(null)),
    ];
    for (const b of buttons) b.disabled = working;
    buttons[4]!.disabled = working || d.zones.source === "thirds";
    return [
      el("div", { textContent: t("肺野（上・中・下）の分け方", "How the zones (upper / middle / lower) are divided"), style: "font-weight:bold;margin-top:6px" }),
      note(`${how}${t("。", ". ")}${t("画像番号", "Image")} — ${t("上", "upper")}: ${span(ranges.upper)} / ${t("中", "middle")}: ${span(ranges.middle)} / ${t("下", "lower")}: ${span(ranges.lower)}`, COLORS.text, "ld-zones"),
      row(...buttons),
      note(t(
        "既定は、両肺を合わせた上端（高い方）から下端（上端から遠い方）までの高さを 3 等分します（容積の 3 等分ではないので、無気肺で肺が縮んでも境界は動きません）。文献の上・中・下肺野（上/中 = 気管分岐部、中/下 = 下肺静脈）とは別の定義です。それらに合わせるときは、その高さの断面を Ax に出して「中の上端」「中の下端」にしてください。",
        "By default the craniocaudal extent from the higher top to the farther bottom of the two lungs is divided into equal thirds (not volume thirds, so the boundaries do not move when a lung collapses). This differs from the literature zones (upper/middle = carina, middle/lower = inferior pulmonary veins). To match them, show that level in Ax and set it as the top or bottom of the middle zone.",
      )),
    ];
  }

  function resultsTab(): Node[] {
    const d = s.density;
    if (!d) return [note(t("「① 抽出」で抽出して解析してください。", "Segment and analyze in the first tab."))];
    const all = d.regions[0]!;
    const card = (label: string, value: string, unit = "", testid?: string) =>
      el("div", { testid, style: `flex:1 1 130px;background:${COLORS.panel};border:1px solid ${COLORS.line};border-radius:6px;padding:6px 10px` },
        el("div", { textContent: label, style: `font-size:11px;color:${COLORS.muted}` }),
        el("div", { style: "font-size:20px;font-weight:bold;color:#fff" }, value, el("span", { textContent: unit ? ` ${unit}` : "", style: `font-size:11px;color:${COLORS.muted};font-weight:normal` })));
    const name = (id: string) => t(REGION_NAMES[id]?.ja ?? id, REGION_NAMES[id]?.en ?? id);
    const diff = (["right", "left"] as const)
      .filter((side) => d.upperMinusLower[side] !== null)
      .map((side) => `${name(side)} ${fmt(d.upperMinusLower[side])}`);
    return [
      el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" },
        card(t("全肺の低吸収域", "LAA, both lungs"), fmt(all.laaPercent), "%", "ld-card-laa"),
        card("Perc15", String(all.perc15), "HU"),
        card(t("Gas Fraction 平均（全肺）", "Mean Gas Fraction (both lungs)"), fmt(all.gasFraction, 3), "", "ld-card-gas")),
      ...confirmBlock(),
      modeButtons(),
      mprBlock(),
      note(t(
        "MPR: Ax・Cor・Sag は同じ位置を通る断面です（水色の線が交点。画像をクリックするか、スライダーで動かします）。色は肺のマスクの内側だけで、点線は肺野（上・中・下）の境界。VR は肺のマスクの内側だけを 3D で表示し、低吸収域（しきい値未満）を色分けします。",
        "MPR: Ax, Cor and Sag pass through the same point (the cyan lines cross there; click an image or use a slider). Colour is applied inside the lung mask only; dotted lines are the zone boundaries. VR shows the lung mask interior in 3D with the low-attenuation voxels in a separate colour.",
      ), COLORS.muted, "ld-mpr-note"),
      el("div", { textContent: t("領域ごとの値", "Values by region"), style: "font-weight:bold;margin-top:6px" }),
      regionTable(),
      ...(diff.length ? [note(`${t("上葉と下葉の LAA% の差（上 − 下）", "Upper minus lower lobe LAA%")}: ${diff.join(" / ")}`)] : []),
      ...(d.floorPercent > 1
        ? [note(t(`装置の下限付近（−1024 HU 以下）の画素が ${fmt(d.floorPercent)} % あります。`, `${fmt(d.floorPercent)} % of voxels are at or below -1024 HU.`), COLORS.warn)]
        : []),
      ...zonesBlock(),
      ...histogramBlock(),
      normBlock(),
    ];
  }

  // ---- 再構成関数の正規化 -------------------------------------------------------

  /** 区画の中に出す進み具合（進捗の帯は窓の上端にあり、区画からは見えないことがある）。 */
  const normProgress = el("span", { testid: "ld-norm-progress" });
  let normBusy = false;
  const normRun = (label: string, job: (progress: (f: number, m: string) => void) => Promise<string | void>) => {
    normBusy = true;
    normProgress.textContent = "";
    return run(label, (progress) => job((f, m) => {
      progress(f, m);
      normProgress.textContent = `${stageText(t, m)} ${Math.round(100 * f)} %`;
    })).finally(() => {
      normBusy = false;
      render();
    });
  };
  /** 押せないボタンは薄くする。 */
  const dim = (...buttons: HTMLButtonElement[]) => buttons.forEach((b) => (b.style.opacity = b.disabled ? "0.45" : ""));

  const loadRefs = () =>
    session.references().then((r) => {
      refs = r;
      if (!r.some((x) => x.id === normRefId)) normRefId = "";
    }).catch(() => {
      refs = "error";
    }).then(render);

  const mismatchText = (m: NormMismatch): string => ({
    manufacturer: t("メーカーが違うか、不明です", "the manufacturer differs or is unknown"),
    model: t("機種が違うか、不明です", "the scanner model differs or is unknown"),
    thickness: t("スライス厚の差が 0.1 mm を超えるか、不明です", "the slice thickness differs by more than 0.1 mm or is unknown"),
    pixel: t("画素の大きさの差が 20% を超えます", "the pixel size differs by more than 20%"),
  })[m];

  const conditionLine = (c: { manufacturer: string | null; model: string | null; kernel: string | null; sliceThicknessMm: number | null }, pixelMm: number | null) => {
    const u = t("不明", "unknown");
    return `${c.manufacturer ?? u} / ${c.model ?? u} / ${t("再構成関数", "kernel")} ${c.kernel ?? u} / ${t("スライス厚", "thickness")} ${c.sliceThicknessMm === null ? u : `${c.sliceThicknessMm} mm`} / ${t("画素", "pixel")} ${pixelMm === null ? u : `${pixelMm.toFixed(3)} mm`}`;
  };

  /** 正規化の前後の、同じ横断面（肺の表示条件: 中心 −600 HU・幅 1500 HU）。 */
  function normPreview(): Node | null {
    const p = s.norm?.preview;
    if (!p) return null;
    const one = (data: Float32Array, caption: string, testid: string) => {
      const canvas = canvasFor(p.width, p.height, 1, testid);
      painters.push(() => {
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        const image = ctx.createImageData(p.width, p.height);
        for (let i = 0; i < data.length; i++) {
          const g = Math.max(0, Math.min(255, Math.round(((data[i]! + 1350) / 1500) * 255)));
          image.data[4 * i] = image.data[4 * i + 1] = image.data[4 * i + 2] = g;
          image.data[4 * i + 3] = 255;
        }
        ctx.putImageData(image, 0, 0);
      });
      return el("div", { style: "flex:1 1 200px;min-width:0" }, canvas, note(caption));
    };
    return el("div", { testid: "ld-norm-preview", style: "display:flex;gap:8px;flex-wrap:wrap" },
      one(p.original, `${t("原画像", "Original")}（Ax ${stackNo(p.k)}）`, "ld-norm-before"),
      one(p.normalized, t("正規化後（肺の中だけが変わります）", "Normalized (only the lung interior changes)"), "ld-norm-after"));
  }

  function normBlock(): Node {
    const box = (...children: (Node | null)[]) =>
      el("div", { testid: "ld-norm", style: `background:${COLORS.panel};border:1px solid ${COLORS.line};border-radius:6px;padding:8px 10px;display:flex;flex-direction:column;gap:6px;margin-top:6px` },
        el("div", { textContent: t("再構成関数の違いの正規化（参考値）", "Reconstruction-kernel normalization (reference values)"), style: "font-weight:bold" }),
        note(t(
          "鋭い再構成関数の画像は雑音が多く、低吸収域の割合が大きく出ます。ここでは、肺の中の模様の強さ（細かさで分けた 5 つの帯）を、同じ装置・同じスライス厚の軟らかい再構成関数の系列（基準）に合わせてから、LAA% と Perc15 を数え直します。原値は変えず、表の右に並べます。",
          "Images from sharp kernels are noisier and give a larger LAA%. Here the strength of the lung texture (five bands by scale) is matched to a soft-kernel series from the same scanner and slice thickness (the reference), and LAA% and Perc15 are recomputed. Original values are kept and shown alongside.",
        )),
        note(t(
          "参考値です。基準の系列と同じ装置・スライス厚でだけ意味があります。公開データ（1 機種・スライス厚 1.25 mm・8 例）では、鋭い関数と軟らかい関数の LAA% の差が、評価用の 4 例で平均 13.7 → 0.9 ポイント、方式の選定に使った 4 例で平均 14.8 → 3.2 ポイント（最大 6.8）でした。逐次近似・深層学習の再構成と、経時の追跡では確かめていません。",
          "Reference values only, meaningful only for the same scanner and slice thickness as the reference. On public data (one scanner, 1.25 mm, 8 cases) the sharp-minus-soft LAA% difference went from a mean of 13.7 to 0.9 points in 4 evaluation cases and from 14.8 to 3.2 points (max 6.8) in the 4 cases used to choose the method. Not verified for iterative or deep-learning reconstruction, or for follow-up over time.",
        ), COLORS.warn, "ld-norm-caution"),
        note(`${t("帯に分ける方法の出典（基準値は使っていません）", "Source of the band decomposition (its reference values are not used)")}: ${NORM_CITATION}`),
        ...children);
    if (refs === null) return box(note(t("基準の記録を読んでいます。", "Loading reference records.")));
    if (refs === "error") return box(note(t("基準の記録を読めませんでした。本体を更新するか、窓を開き直してください。", "Could not read the reference records. Update the application or reopen this window."), COLORS.error, "ld-norm-error"));
    const list = refs;
    const c = s.conditions;
    const pixelMm = s.pixelMm;
    const here = note(`${t("この系列", "This series")}: ${conditionLine(c, pixelMm)}`, COLORS.text, "ld-norm-here");

    // 1. 登録
    const nameInput = input({ type: "text", testid: "ld-norm-name", value: normName ?? defaultName(c), maxLength: NAME_MAX, style: "flex:1 1 200px" });
    nameInput.oninput = () => {
      normName = nameInput.value;
      registerButton.disabled = working || full || !nameInput.value.trim();
      dim(registerButton);
    };
    const cautions = registerCautions(c);
    const full = list.length >= MAX_REFERENCES;
    const doRegister = () =>
      void normRun(t("帯の強さを測っています", "Measuring band strengths"), async (progress) => {
        normRegisterAsked = false;
        const ref = await session.registerReference(nameInput.value, progress);
        normName = null;
        normRefId = "";
        await loadRefs();
        return t(`基準として登録しました: ${ref.name}`, `Registered as a reference: ${ref.name}`);
      });
    const registerButton = button(
      normRegisterAsked ? t("確かめたので登録する", "I checked; register") : t("この系列を基準として登録", "Register this series as a reference"),
      "ld-norm-register",
      () => {
        if (cautions.length && !normRegisterAsked) {
          normRegisterAsked = true;
          render();
        } else doRegister();
      });
    registerButton.disabled = working || full || !nameInput.value.trim();
    dim(registerButton);
    const cautionText = {
      "kernel-not-known-smooth": t("この系列の再構成関数が軟らかい関数かどうかを、プラグインは確かめられません。基準には軟らかい関数の系列を使ってください。", "The plugin cannot confirm that this series uses a soft kernel. Use a soft-kernel series as the reference."),
      "thick-slice": t("スライス厚が 2.5 mm を超えています。", "The slice thickness exceeds 2.5 mm."),
    };
    const askRow = normRegisterAsked
      ? [
          ...cautions.map((x) => note(cautionText[x], COLORS.warn)),
          row(registerButton, button(t("やめる", "Cancel"), "ld-norm-register-cancel", () => {
            normRegisterAsked = false;
            render();
          })),
        ]
      : [row(t("名前", "Name"), nameInput, registerButton)];

    // 2. 選んで計算
    const chosen = list.find((x) => x.id === normRefId) ?? null;
    const picker = select("ld-norm-ref", [["", t("— 選ばない（正規化しない）—", "— none (no normalization) —")], ...list.map((x): [string, string] => [x.id, x.name])], normRefId, (v) => {
      normRefId = v;
      normDeleteAsked = false;
      render();
    });
    picker.disabled = working;
    const bad = chosen ? session.referenceMismatches(chosen) : [];
    const runButton = button(t("正規化した値を計算", "Compute normalized values"), "ld-norm-run", () =>
      void normRun(t("再構成関数の違いを正規化しています", "Normalizing"), async (progress) => {
        await session.normalize(chosen!, ensureAx() ?? 0, progress);
        return t("正規化した値を表の右に足しました（原値はそのままです）。", "Normalized values were added to the right of the table (original values are unchanged).");
      }));
    runButton.disabled = working || !chosen || bad.length > 0;
    dim(runButton);
    const chosenRows: (Node | null)[] = chosen
      ? [
          note(`${t("基準", "Reference")}: ${conditionLine(chosen, chosen.pixelMm)} / ${t("登録", "registered")} ${chosen.createdAt.slice(0, 10)}`, COLORS.text, "ld-norm-chosen"),
          note(`${t("基準の帯の強さ（細かい帯から、HU）", "Reference band strengths (fine to coarse, HU)")}: ${chosen.energies.map((e) => e.toFixed(1)).join(" / ")}`),
          bad.length
            ? note(`${t("条件外のため計算できません", "Outside the conditions; cannot compute")}: ${bad.map(mismatchText).join(t("、", "; "))}${t("。同じ装置・同じスライス厚の系列で登録した基準を選んでください。", ". Choose a reference registered from a series with the same scanner and slice thickness.")}`, COLORS.error, "ld-norm-mismatch")
            : null,
          normDeleteAsked
            ? row(
                note(t(`基準の記録「${chosen.name}」を削除します（1 件。元に戻せません）。`, `Delete the reference record "${chosen.name}" (1 record; cannot be undone).`), COLORS.warn),
                button(t("やめる", "Cancel"), "ld-norm-delete-cancel", () => {
                  normDeleteAsked = false;
                  render();
                }),
                button(t("削除する", "Delete"), "ld-norm-delete-confirm", () =>
                  void run(t("削除しています", "Deleting"), async () => {
                    normDeleteAsked = false;
                    await session.deleteReference(chosen.id);
                    normRefId = "";
                    await loadRefs();
                    return t("基準の記録を削除しました。", "Deleted the reference record.");
                  })))
            : (() => {
                const rename = input({ type: "text", testid: "ld-norm-rename", value: chosen.name, maxLength: NAME_MAX, style: "flex:1 1 160px" });
                const renameButton = button(t("名前を変える", "Rename"), "ld-norm-rename-apply", () =>
                  void run(t("保存しています", "Saving"), async () => {
                    await session.renameReference(chosen.id, rename.value);
                    await loadRefs();
                    return t("名前を変えました。", "Renamed.");
                  }));
                const del = button(t("この基準を削除…", "Delete this reference…"), "ld-norm-delete", () => {
                  normDeleteAsked = true;
                  render();
                });
                renameButton.disabled = del.disabled = working;
                dim(renameButton, del);
                return row(rename, renameButton, del);
              })(),
        ]
      : [];

    // 結果
    const n = s.norm;
    const all = s.density!.regions[0]!;
    const nAll = n?.report.regions.find((x) => x.id === "all");
    const result: (Node | null)[] = n && nAll
      ? [
          note(
            t(
              `正規化後（基準: ${n.report.reference.name}、反復 ${n.report.iterations} 回）: 全肺 LAA% ${fmt(nAll.laaPercent)}（原値 ${fmt(all.laaPercent)}）、Perc15 ${nAll.perc15} HU（原値 ${all.perc15} HU）`,
              `Normalized (reference: ${n.report.reference.name}, ${n.report.iterations} iterations): both lungs LAA% ${fmt(nAll.laaPercent)} (original ${fmt(all.laaPercent)}), Perc15 ${nAll.perc15} HU (original ${all.perc15} HU)`,
            ), COLORS.text, "ld-norm-result"),
          note(`${t("この系列の帯の強さ（正規化の前、HU）", "Band strengths of this series before normalization (HU)")}: ${n.energiesBefore.map((e) => e.toFixed(1)).join(" / ")}`),
          normPreview(),
        ]
      : [];

    return box(
      here,
      el("div", { textContent: t("1. 基準を登録する（軟らかい再構成関数の系列を開いて行います）", "1. Register a reference (from a soft-kernel series)"), style: "font-weight:bold" }),
      ...askRow,
      full ? note(t(`基準の記録は ${MAX_REFERENCES} 件までです。使わないものを削除してください。`, `Up to ${MAX_REFERENCES} reference records. Delete unused ones.`), COLORS.warn, "ld-norm-full") : null,
      el("div", { textContent: t("2. 基準を選んで、この系列の正規化した値を出す", "2. Choose a reference and compute normalized values for this series"), style: "font-weight:bold" }),
      list.length
        ? row(picker, runButton)
        : note(t("基準の記録はまだありません。軟らかい再構成関数の系列で解析してから、上の「この系列を基準として登録」を押してください。", "No reference records yet. Analyze a soft-kernel series and press “Register this series as a reference” above."), COLORS.muted, "ld-norm-empty"),
      list.length ? note(t("計算には 1 系列あたり 0.5〜4 分かかります（計算中に出る「中止」で止められます）。", "This takes 0.5 to 4 minutes per series (you can cancel while it runs).")) : null,
      normBusy
        ? row(
            note(t("計算中です。", "Computing."), COLORS.text, "ld-norm-busy"), normProgress,
            button(t("中止", "Cancel"), "ld-norm-cancel", () => session.cancel()))
        : null,
      ...chosenRows,
      ...result,
    );
  }

  function compareTab(): Node[] {
    const holder = el("div", { testid: "ld-compare", style: "display:flex;flex-direction:column;gap:8px" });
    const dateText = (r: SavedRecord) => (r.studyDate ? dicomDate(r.studyDate) || r.studyDate : t("日付不明", "no date"));
    const signed = (v: number, d: number) => `${v > 0 ? "+" : ""}${fmt(v, d)}`;
    const refresh = async () => {
      const { records, current, baseline } = await session.history();
      const value = (r: SavedRecord, id: string, key: "laaPercent" | "perc15" | "volumeMl", d: number) => fmt(r.regions.find((x) => x.id === id)?.[key], d);
      // 正規化後の列は、今回が正規化されているときだけ。各行は、今回と同じ方法・同じ基準の値のときだけ値を出す
      const norm = current?.normalized;
      const normCell = (r: SavedRecord) => (sameNormalization(r.normalized, norm) ? fmt(r.normalized!.regions.find((x) => x.id === "all")?.laaPercent, 1) : "—");
      // 容量補正後の値は、基準と条件が同じ記録にだけ出す
      const adjustedCell = (r: SavedRecord) => (baseline && comparable(baseline, r) ? fmt(volumeAdjust(r, baseline)?.perc15Hu, 1) : "—");
      const line = (r: SavedRecord, label: string) => [
        r === baseline ? `${label} ${t("［基準］", "[baseline]")}` : label, thresholdText(r.threshold), value(r, "all", "laaPercent", 1), value(r, "right", "laaPercent", 1), value(r, "left", "laaPercent", 1),
        value(r, "all", "perc15", 0), value(r, "all", "volumeMl", 0), ...(baseline ? [adjustedCell(r)] : []), ...(norm ? [normCell(r)] : []),
      ];
      // 表は保存した記録を全部並べる。基準の候補と差の相手は、今回の系列の古い記録を除く
      const others = records.filter((x) => x.seriesUid !== target.seriesUid);
      const rows = records.map((r) => line(r, dateText(r)));
      if (current) rows.push(line(current, t("今回（未保存を含む）", "current")));
      holder.replaceChildren();
      if (!records.length) {
        holder.append(note(t("この患者の保存した記録はまだありません。下の「今回の数値を記録する」で記録すると、次の検査から、ここに前回の値と容量補正後の値が並びます。",
          "No saved records for this patient. Save this result below; from the next study on, earlier values and volume-adjusted values are listed here."), undefined, "ld-history-empty"));
      }
      if (rows.length) {
        holder.append(table("ld-history", [t("検査日", "Study date"), t("しきい値", "Threshold"), t("全肺 LAA%", "LAA% all"), t("右", "R"), t("左", "L"), "Perc15", t("肺容積 mL", "Volume mL"),
          ...(baseline ? [t("Perc15 容量補正後", "Perc15, volume-adjusted")] : []), ...(norm ? [t("全肺 LAA% 正規化後", "LAA% all, normalized")] : [])], rows));
      }
      if (norm) holder.append(note(t(`「正規化後」の列は、今回と同じ基準（${norm.reference.name} の値）で正規化した記録だけに値を出します。`, `The “normalized” column shows a value only for records normalized with the same reference values as the current one (${norm.reference.name}).`), undefined, "ld-history-norm-note"));

      // 基準の時点を選ぶ
      const candidates = others.filter((r) => volumeAdjust(r, r) !== null);
      if (candidates.length) {
        const picker = select("ld-baseline", [...(baseline ? [] : [["", t("— 選んでいません —", "— none —")] as [string, string]]), ...candidates.map((r): [string, string] => [r.seriesUid, `${dateText(r)} — ${t("肺容積", "volume")} ${value(r, "all", "volumeMl", 0)} mL`])], baseline?.seriesUid ?? "", (v) => {
          s.baselineUid = v || null;
          render();
        });
        holder.append(row(el("span", { textContent: t("基準の時点", "Baseline") }), picker));
      }
      if (current && !baseline) {
        holder.append(note(candidates.length
          ? t("今回と条件が同じ記録が無いので、基準を自動では選んでいません。上の欄で基準を選ぶと換算した値を出しますが、条件が違う記録との差は経時変化として読めません。",
              "No saved record has the same settings as the current result, so no baseline was chosen automatically. Pick one above to see converted values; differences across different settings cannot be read as change over time.")
          : t("比べる相手の記録がありません。別の検査の系列で解析して記録すると、容量補正後の値と差を出します。", "There is no other record to compare with. Analyze and save a series of another study to see volume-adjusted values and differences."),
          undefined, "ld-history-no-baseline"));
      }

      // 基準との差と、測定誤差の目安（条件が同じ記録だけ）
      const targets = [...others, ...(current ? [current] : [])].filter((r) => baseline && r !== baseline);
      for (const r of targets) {
        const label = r === current ? t("今回", "current") : dateText(r);
        const g = changeGuide(baseline!, r);
        if (g) {
          const laa = g.laaDiffPoints === null ? "" : t(
            `、LAA% ${signed(g.laaDiffPoints, 1)} ポイント${g.guide.laaPercentPoints === null ? "（目安なし: しきい値が −950 HU でない）" : `（目安 ${g.guide.laaPercentPoints}）`}`,
            `, LAA% ${signed(g.laaDiffPoints, 1)} points${g.guide.laaPercentPoints === null ? " (no guide: threshold is not −950 HU)" : ` (guide ${g.guide.laaPercentPoints})`}`);
          holder.append(note(t(
            `${label} − 基準: Perc15 ${signed(g.perc15RawDiffHu, 0)} HU（補正なし。目安 ${g.guide.perc15RawHu} HU）／ ${signed(g.perc15AdjustedDiffHu, 1)} HU（容量補正後。目安 ${g.guide.perc15AdjustedHu} HU）${laa}。肺容積は基準の ${fmt(g.volumeRatio, 2)} 倍。`,
            `${label} − baseline: Perc15 ${signed(g.perc15RawDiffHu, 0)} HU (unadjusted; guide ${g.guide.perc15RawHu} HU) / ${signed(g.perc15AdjustedDiffHu, 1)} HU (volume-adjusted; guide ${g.guide.perc15AdjustedHu} HU)${laa}. Lung volume is ${fmt(g.volumeRatio, 2)} × baseline.`),
            COLORS.text, "ld-change"));
        } else {
          const m = mismatches(baseline!, r);
          holder.append(note(m.length
            ? `${label}: ${t("基準と条件が違うため、容量補正後の値と目安を出しません（差を経時変化として読めません）", "Settings differ from the baseline, so no volume-adjusted value or guide is shown (not comparable)")} — ${m.join(", ")}`
            : `${label}: ${t("肺容積か Perc15 が記録に無いため、計算できません。この系列を開いて解析し、記録し直してください。", "Cannot be computed: the record has no lung volume or Perc15. Open that series, analyze and save it again.")}`,
            COLORS.warn, "ld-change-unavailable"));
        }
      }
      if (baseline) {
        holder.append(note(t(
          `容量補正後の値 ＝（Perc15 ＋ 1000）×（その時点の肺容積 ÷ 基準の肺容積）− 1000。肺の質量が変わらないと仮定した換算で、この仮定は厳密には成り立ちません。原値はそのまま並べています。` +
          `目安は ${GUIDE_CITATION} の主張値（同じ装置・同じ条件の 2 時点で、これを超える変化を真の変化とみなせる、とする値）で、文書自身がまだ実証されていないと書いています。このプラグインの計測で成り立つことは確かめていません。` +
          `公開データ（同じ日の撮り直し 23 組、1 メーカー・スライス厚 1.25 mm）では、2 回の Perc15 の差の標準偏差は補正なし 8.2 HU（最大 25）、容量補正後 3.9 HU（最大 9.0）でした。`,
          `Volume-adjusted value = (Perc15 + 1000) × (lung volume ÷ baseline lung volume) − 1000. This assumes constant lung mass, which does not hold exactly. Original values are listed unchanged. ` +
          `The guides are the claims of the ${GUIDE_CITATION} (a change beyond them between two time points on the same scanner and settings may be taken as real); the document itself says they are not yet demonstrated, and they were not verified for this plugin's measurements. ` +
          `On public data (23 same-day repeat scans, one vendor, 1.25 mm slices) the SD of the Perc15 difference was 8.2 HU unadjusted (max 25) and 3.9 HU volume-adjusted (max 9.0).`),
          undefined, "ld-history-method"));
      }
    };
    void refresh().catch((e) => say(String(e instanceof Error ? e.message : e), true));
    return [row(saveRecordButton()), holder];
  }

  function saveRecordButton(): HTMLButtonElement {
    const save = button(t("今回の数値を記録する", "Save this result"), "ld-save-record", () =>
      void run(t("保存しています", "Saving"), async () => {
        await session.saveRecord();
        return t("記録しました（数値と撮影条件だけを保存します）。", "Saved (numbers and settings only).");
      }));
    save.disabled = working || !s.density;
    return save;
  }

  // ---- 中央 ④ 吸気・呼気 ------------------------------------------------------

  function pairTab(): Node[] {
    const holder = el("div", { testid: "ld-pair", style: "display:flex;flex-direction:column;gap:8px" });
    const dateText = (r: SavedRecord) => (r.studyDate ? dicomDate(r.studyDate) || r.studyDate : t("日付不明", "no date"));
    const phaseName = (p: Phase) => (p === "inspiration" ? t("吸気", "inspiration") : t("呼気", "expiration"));
    const refresh = async () => {
      const { current, candidates, partner, report } = await session.pair();
      holder.replaceChildren();
      if (!current) {
        holder.append(note(t("先に「① 抽出」から解析してください。", "Run the analysis first (tab 1)."), undefined, "ld-pair-not-measured"));
        return;
      }
      if (!current.phase) {
        holder.append(note(t(
          "このシリーズの呼吸の相が「指定なし」です。手順: 1. 上の欄で、吸気か呼気を選ぶ　→　2. 上の「今回の数値を記録する」で記録する　→　3. 反対の相のシリーズを開き、同じように相を選んで解析する。吸気と呼気がそろうと、ここに組の指標が出ます。",
          "The respiratory phase of this series is not assigned. Steps: 1. choose inspiration or expiration above; 2. save this result with the button above; 3. open the series of the opposite phase, choose its phase and analyze it. The pair indices appear here once both exist."),
          undefined, "ld-pair-no-phase"));
        return;
      }
      const other = phaseName(current.phase === "inspiration" ? "expiration" : "inspiration");
      holder.append(note(t(`このシリーズ: ${phaseName(current.phase)}（利用者の指定）`, `This series: ${phaseName(current.phase)} (assigned by the reader)`), COLORS.text, "ld-pair-phase"));
      if (!candidates.length) {
        holder.append(note(t(
          `${other}の記録がまだありません。このシリーズを上の「今回の数値を記録する」で記録してから、${other}のシリーズを開き、相を「${other}」にして解析すると、組の指標が出ます。片方だけでは値を出しません。`,
          `There is no saved ${other} record yet. Save this result with the button above, then open the ${other} series, assign its phase and analyze it. No value is shown from one phase alone.`),
          undefined, "ld-pair-no-partner"));
        return;
      }
      const label = (c: { record: SavedRecord; problems: string[] }): [string, string] => [c.record.seriesUid,
        `${dateText(c.record)} — ${t("肺容積", "volume")} ${fmt(c.record.regions.find((x) => x.id === "all")?.volumeMl, 0)} mL${c.problems.length ? t("（組にできません）", " (cannot be paired)") : ""}`];
      const picker = select("ld-partner", [...(partner ? [] : [["", t("— 選んでいません —", "— none —")] as [string, string]]), ...candidates.map(label)], partner?.seriesUid ?? "", (v) => {
        s.partnerUid = v || null;
        render();
      });
      holder.append(row(el("span", { textContent: t(`組にする${other}の記録`, `${other} record to pair with`) }), picker));
      if (!partner) {
        holder.append(note(t(
          `検査日が同じで組にできる${other}の記録が、ちょうど 1 つではありません。自動では選んでいません。上の欄で選んでください。`,
          `There is not exactly one pairable ${other} record with the same study date, so none was chosen automatically. Pick one above.`),
          undefined, "ld-pair-not-chosen"));
        return;
      }
      if (!report) {
        const problems = candidates.find((c) => c.record === partner)?.problems ?? [];
        holder.append(note(problems.includes("no-mean")
          ? t(`選んだ${other}の記録に平均 CT 値などが無いため、組にできません（古い版で保存した記録です）。${other}のシリーズを開いて解析し、記録し直してください。`,
              `The chosen ${other} record lacks the mean CT value (saved by an older version), so it cannot be paired. Open that series, analyze and save it again.`)
          : `${t("吸気と呼気で条件が違う（または不明な）ため、組の指標を出しません", "Settings differ (or are unknown) between inspiration and expiration, so no pair index is shown")} — ${problems.join(", ")}`,
          COLORS.warn, "ld-pair-unavailable"));
        return;
      }
      const op = report.threshold.operator === "<" ? t("未満", "below") : t("以下", "at or below");
      const pairTable = table("ld-pair-table", [t("領域", "Region"), t("吸気 肺容積 mL", "Insp volume mL"), t("吸気 平均 CT 値 HU", "Insp mean HU"), t("呼気 肺容積 mL", "Exp volume mL"), t("呼気 平均 CT 値 HU", "Exp mean HU"),
        t(`呼気の ${report.threshold.hu} HU ${op} %`, `Exp % ${op} ${report.threshold.hu} HU`), t("呼気/吸気 平均肺密度比", "Exp/insp mean lung density ratio")],
        report.regions.map((x) => [t(REGION_NAMES[x.id]!.ja, REGION_NAMES[x.id]!.en), fmt(x.inspVolumeMl, 0), fmt(x.inspMeanHu, 1), fmt(x.expVolumeMl, 0), fmt(x.expMeanHu, 1), fmt(x.expLowPercent, 1), fmt(x.meanRatio, 3)]));
      pairTable.querySelectorAll<HTMLElement>("tr > :first-child").forEach((c) => (c.style.whiteSpace = "nowrap"));
      holder.append(pairTable);
      if (report.expVolumeNotSmaller) {
        holder.append(note(t("⚠ 呼気の肺容積が吸気以上です。吸気・呼気の指定が逆になっていないか、息が吐けているか、肺が撮影範囲に入っているかを確かめてください（自動では入れ替えません）。",
          "⚠ The expiratory lung volume is not smaller than the inspiratory one. Check the phase assignment, the expiratory effort and the scan range (phases are not swapped automatically)."), COLORS.warn, "ld-pair-volume-warning"));
      }
      if (!report.sameStudyDate) {
        holder.append(note(t("⚠ 吸気と呼気の検査日が違います（または不明です）。同じ検査の組かを確かめてください。", "⚠ The study dates of inspiration and expiration differ (or are unknown). Check that they belong together."), COLORS.warn, "ld-pair-date-warning"));
      }
      holder.append(note(t(
        `呼気の低吸収域の割合 ＝ 呼気の肺のボクセルのうち ${report.threshold.hu} HU ${op}の割合。呼気/吸気の平均肺密度比 ＝ 呼気の肺の平均 CT 値 ÷ 吸気の肺の平均 CT 値（HU のまま割ります）。` +
        `位置合わせはせず、領域ごとの値を比べています。吸気・呼気は利用者の指定です。正常・異常の判定はしません。値は息止めの深さ・再構成関数・スライス厚で変わります。` +
        `公開データ（息止めの吸気・呼気 18 組、1 メーカー、鋭い再構成関数、スライス厚 2 mm。標準の撮影条件ではありません）では、割合は 10〜50 %（中央値 23 %）、比は 0.84〜1.00（中央値 0.92）でした。`,
        `Expiratory low attenuation = percent of expiratory lung voxels ${op} ${report.threshold.hu} HU. Exp/insp mean lung density ratio = mean expiratory lung HU ÷ mean inspiratory lung HU (divided as HU). ` +
        `No registration; values are compared per region. Phases are assigned by the reader. No judgment of normal or abnormal is made. Values depend on breath-hold depth, kernel and slice thickness. ` +
        `On public data (18 breath-hold pairs, one vendor, sharp kernel, 2 mm slices; not a standard protocol) the percent was 10–50 % (median 23 %) and the ratio 0.84–1.00 (median 0.92).`),
        undefined, "ld-pair-method"));
    };
    void refresh().catch((e) => say(String(e instanceof Error ? e.message : e), true));
    const phase = select("ld-phase", [["", t("指定なし", "not assigned")], ["inspiration", t("吸気", "inspiration")], ["expiration", t("呼気", "expiration")]], s.phase ?? "", (v) => {
      session.setPhase((v || null) as Phase | null);
      render();
    });
    const expOp = select("ld-exp-operator", [["<", t("未満 (<)", "below (<)")], ["<=", t("以下 (≤)", "at or below (≤)")]], s.expOperator, (v) => {
      s.expOperator = v as "<" | "<=";
      render();
    });
    return [
      row(el("span", { textContent: t("このシリーズの呼吸の相", "Respiratory phase of this series") }), phase,
        ...(s.phase === "expiration" ? [el("span", { textContent: t(`　呼気のしきい値 ${EXP_THRESHOLD_HU} HU`, `  Expiratory threshold ${EXP_THRESHOLD_HU} HU`) }), expOp] : []), saveRecordButton()),
      note(t("吸気か呼気かは、画像の属性からは決めません。ここで選びます。", "The phase is not taken from image attributes; choose it here.")),
      holder,
    ];
  }

  // ---- 右: 出力 ---------------------------------------------------------------

  function outputPanel(): Node {
    if (!s.density) return panel(t("出力", "Export"), note(t("先に解析してください。", "Run the analysis first.")));
    const action = (label: string, id: string, job: () => Promise<string | void>) => {
      const b = button(label, id, () => void run(t("書き出しています", "Exporting"), job));
      b.disabled = working;
      return b;
    };
    return panel(
      t("出力", "Export"),
      el("div", { textContent: t("データ", "Data"), style: "font-weight:bold" }),
      row(
        action(t("画像に重ねて表示", "Show on images"), "ld-out-show", () => session.showMasks()),
        action(t("肺のマスクを SEG で保存", "Save lungs (SEG)"), "ld-out-seg-lung", async () => saved(await session.saveSeg("lung"))),
        action(t("低吸収域を SEG で保存", "Save LAA (SEG)"), "ld-out-seg-laa", async () => saved(await session.saveSeg("laa"))),
      ),
      row(
        action(t("CSV を保存", "Save CSV"), "ld-out-csv", async () => saved(await session.saveCsv())),
        action(t("フュージョン画像（PNG）", "Fusion figure (PNG)"), "ld-out-fusion-png", async () => saved(await session.saveFusionFigure(t, view === "outline" ? "fusion" : view, alpha, ensurePos() ?? s.position ?? { i: 0, j: 0, k: 0 }))),
      ),
      note(t("CSV には患者の名前や ID を入れません。フュージョン画像は、いま選んでいる表示モードと MPR の位置で、Ax・Cor・Sag を並べます。", "The CSV carries no patient name or ID. The fusion figure uses the current display mode and Ax slice.")),
      ...reportSection(action),
    );
  }

  function reportSection(action: (label: string, id: string, job: () => Promise<string | void>) => HTMLButtonElement): Node[] {
    const findings = el("textarea", {
      testid: "ld-report-findings", rows: 4, value: reportInput.findings,
      style: `background:${COLORS.panel};color:${COLORS.text};border:1px solid ${COLORS.line};border-radius:4px;padding:4px 8px;font:inherit;width:100%;box-sizing:border-box;flex:none`,
    });
    findings.oninput = () => (reportInput.findings = findings.value);
    const author = input({ type: "text", testid: "ld-report-author", value: reportInput.author, maxLength: 64 });
    author.oninput = () => (reportInput.author = author.value);
    const dicom = action(t("DICOM-PDF で保存", "Save DICOM-PDF"), "ld-out-dicom-pdf", async () => saved(await session.saveDicomPdf(t, reportInput)));
    if (!session.canSaveDicomPdf()) dicom.disabled = true;
    return [
      el("div", { textContent: t("レポート", "Report"), style: `border-bottom:1px solid ${COLORS.line};margin-top:6px;font-weight:bold` }),
      el("label", {}, t("所見（空なら載せません）", "Findings (omitted when empty)")),
      findings,
      row(t("作成者", "Author"), author),
      row(
        action(t("PDF を保存", "Save PDF"), "ld-out-pdf", async () => saved(await session.savePdf(t, reportInput))),
        dicom,
        action(t("SR で保存", "Save SR"), "ld-out-sr", async () => saved(await session.saveSr(reportInput))),
      ),
      note(t("PDF と DICOM-PDF には患者の氏名・ID・生年月日と検査の情報を載せます。扱いに注意してください。", "PDF and DICOM-PDF contain patient name, ID, birth date and study information.")),
      ...(session.canSaveDicomPdf() ? [] : [note(t("DICOM-PDF の保存は、本体の新しい版で使えます。", "Saving DICOM-PDF requires a newer version of the application."), COLORS.warn, "ld-no-dicom-pdf")]),
    ];
  }

  // ---- 全体 -------------------------------------------------------------------

  function patientField(label: string, value: string | null): Node {
    return el("div", {}, el("div", { textContent: label, style: `font-size:10.5px;color:${COLORS.muted}` }), el("div", { textContent: value ?? t("記載なし", "not recorded"), style: "font-size:16px;font-weight:bold;color:#fff" }));
  }

  function renderHeader(): void {
    const p = patient && patient !== "error" ? patient : null;
    patientBar.replaceChildren(
      ...(patient === "error"
        ? [note(t("患者情報を読めませんでした。", "Could not read the patient information."), COLORS.warn)]
        : [
          patientField(t("氏名", "Name"), p?.name ?? null),
          patientField(t("患者 ID", "Patient ID"), p?.id ?? null),
          patientField(t("生年月日", "Birth date"), p?.birthDate ?? null),
          patientField(t("性別", "Sex"), p?.sex ? sexLabel(t, p.sex) : null),
          patientField(t("検査日", "Study date"), p?.studyDate ?? (dicomDate(String(target.studyDate ?? "")) || null)),
        ]),
    );
    const chip = (text: string, kind: "ok" | "warn" | "none") =>
      el("span", { textContent: text, style: `border:1px solid ${COLORS.line};border-radius:10px;padding:1px 10px;font-size:11.5px;color:${{ ok: "#6fcf97", warn: COLORS.warn, none: COLORS.muted }[kind]}` });
    chips.replaceChildren(
      chip(`① ${t("抽出", "Segmentation")}: ${s.labels ? t("完了", "done") : t("まだ", "not yet")}`, s.labels ? "ok" : "none"),
      chip(`② ${t("指標", "Indices")}: ${s.density ? t("計算済み", "computed") : t("まだ", "not yet")}`, s.density ? "ok" : "none"),
      chip(`③ ${t("目視確認", "Visual check")}: ${s.confirmed ? t("済み", "done") : t("まだ", "not yet")}`, s.confirmed ? "ok" : "warn"),
      chip(`${t("しきい値", "Threshold")} ${thresholdText(s.threshold)}`, "none"),
      ...(s.phase ? [chip(`${t("呼吸の相", "Phase")}: ${s.phase === "inspiration" ? t("吸気", "inspiration") : t("呼気", "expiration")}`, "none")] : []),
    );
    banner.replaceChildren(...(s.conditionsRead ? warnings(s.conditions) : []).map((w) => note(`⚠ ${warningText(t, w)}`, COLORS.warn)));
  }

  function render(): void {
    painters = [];
    afterRender = [];
    renderHeader();
    left.replaceChildren(conditionsPanel(), settingsPanel());
    const names: [Tab, string][] = [["lungs", t("① 抽出", "1 Segmentation")], ["results", t("② 結果", "2 Results")], ["compare", t("③ 前回比較", "3 Compare")], ["pair", t("④ 吸気・呼気", "4 Insp–Exp")]];
    const tabs = el("div", { style: `display:flex;gap:4px;border-bottom:1px solid ${COLORS.line}` }, ...names.map(([id, label]) => {
      const b = button(label, `ld-tab-${id}`, () => {
        tab = id;
        render();
      });
      b.style.borderBottom = tab === id ? `2px solid ${COLORS.accent}` : "";
      return b;
    }));
    const content = { lungs: lungsTab, results: resultsTab, compare: compareTab, pair: pairTab }[tab];
    center.replaceChildren(tabs, ...content());
    right.replaceChildren(outputPanel());
    repaint();
    const later = afterRender;
    afterRender = [];
    later.forEach((f) => f());
  }

  win.setCloseGuard?.(() => (working ? t("計算の途中です。閉じると結果を受け取れません。", "A computation is running.") : null));
  win.onClose(() => {
    if (vrFrame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(vrFrame);
    session.cancel();
    if (!usedCompute) return;
    void host.compute.status().then(async (list) => {
      for (const e of list) if (e.kind === "colab" && e.runtime?.allocated) await host.compute.releaseRuntime(e.id, { ask: true });
    });
  });

  render();
  void loadRefs();
  void session.loadPatient().then((p) => {
    patient = p;
    renderHeader();
  }).catch(() => {
    patient = "error";
    renderHeader();
  });
  void session.restorePhase().then(render).catch(() => say(t("保存した記録を読めませんでした。", "Could not read saved records."), true));
  void session.loadConditions().then(render).catch(() => say(t("撮影条件を読めませんでした。", "Could not read acquisition settings."), true));
  // AI オーケストレータが使えるなら、それを既定の方式にする（使えないときは従来の既定のまま。黙って切り替えない＝実行時の失敗は理由を出す）
  void session.orchestratorAvailable().then((ok) => {
    if (ok && !modeChosen && !s.labels) {
      mode = "lobes-orch";
      render();
    }
  });
}
