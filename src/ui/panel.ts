import type { PluginWindowHandle, Viewer2DPluginHost, ViewerTarget } from "../../graphy-plugin";
import { TOTALSEG_VERSION } from "../compute/lobes";
import { warnings } from "../core/conditions";
import type { Warning } from "../core/conditions";
import { lungRichestSlice } from "../core/mip";
import { dicomDate, type PatientInfo, sexLabel } from "../core/patient";
import { FUSION_STOPS, GAS_STOPS, renderMip, renderSlice, type ViewMode } from "../core/render";
import { mismatches, REGION_NAMES, thresholdText } from "../core/report";
import { type EnvProblem, guessRole, type LevelName, PLUGIN_VERSION, Refusal, sessionFor } from "../host/session";
import { button, COLORS, el, input, note, row, select, table } from "./dom";
import { flagText, refusalText, stageText, translator, warningText } from "./text";

type Tab = "lungs" | "results" | "compare";
type Mode = "lobes-orch" | "lobes-ai" | "classic" | "imported";
type Mip = "cor" | "sagR" | "sagL";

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
  let axK: number | undefined;
  let axMap: { k0: number; dir: 1 | -1 } | null = null;
  let axMapRequested = false;
  let patient: PatientInfo | "error" | null = null;
  const roles = new Map<string, number>();
  const reportInput = { findings: "", author: "" };
  const threshold = { ...s.threshold };
  /** 描画のたびに作り直す、キャンバスへの描き込み。Ax のスライダーは Ax に関わるものだけを描き直す。 */
  let painters: (() => void)[] = [];
  let axPainters: (() => void)[] = [];
  let mipOwner: unknown = null;
  const mipImages = new Map<Mip, { key: string; image: ImageData }>();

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
      axK = undefined;
      mipImages.clear();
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

  function ensureAx(): number | undefined {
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
    return (axK ??= s.levels.middle ?? lungRichestSlice(s.labels!, s.volume!));
  }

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

  function paintMip(canvas: HTMLCanvasElement, name: Mip): void {
    const ctx = canvas.getContext("2d");
    const mips = s.mips;
    if (!ctx || !mips || !ready() || axK === undefined) return;
    if (mipOwner !== mips) {
      mipImages.clear();
      mipOwner = mips;
    }
    const pr = mips[name];
    const key = `${view}:${alpha}:${s.threshold.operator}${s.threshold.hu}`;
    let cached = mipImages.get(name);
    if (!cached || cached.key !== key) {
      const image = ctx.createImageData(pr.width, pr.height);
      image.data.set(renderMip(pr, view, alpha, s.threshold, null));
      cached = { key, image };
      mipImages.set(name, cached);
    }
    ctx.putImageData(cached.image, 0, 0);
    ctx.fillStyle = "rgb(80,220,255)";
    ctx.fillRect(0, mips.rowOfK[axK]!, pr.width, 1);
  }

  const repaint = () => painters.forEach((p) => p());
  const repaintAx = () => axPainters.forEach((p) => p());

  /** Ax（スライス送り）。`m` が表示のモード。 */
  function axBlock(m: () => ViewMode): Node {
    const k = ensureAx();
    const v = s.volume;
    if (k === undefined || !v) return note(t("画像はまだありません。", "No image yet."));
    const [nx, ny] = v.dims;
    const canvas = canvasFor(nx, ny, v.spacing[1] / v.spacing[0], "ld-ax");
    const label = el("span", { testid: "ld-ax-label", textContent: `${stackNo(k)} / ${v.dims[2]}`, style: "min-width:64px;text-align:right" });
    const slider = input({ type: "range", testid: "ld-ax-slice", min: "1", max: String(v.dims[2]), value: String(stackNo(k)), style: "flex:1;padding:0" });
    slider.oninput = () => {
      axK = Math.max(0, Math.min(v.dims[2] - 1, kOfNo(Number(slider.value))));
      label.textContent = `${stackNo(axK)} / ${v.dims[2]}`;
      repaintAx();
    };
    const draw = () => paintSlice(canvas, axK!, m());
    painters.push(draw);
    axPainters.push(draw);
    return el("div", { style: "display:flex;flex-direction:column;gap:4px;min-width:0" },
      el("div", { style: "position:relative" }, canvas, el("span", { textContent: "Ax", style: "position:absolute;left:6px;top:4px;color:#fff;font-size:11px;text-shadow:0 0 3px #000" })),
      row(t("スライス", "Slice"), slider, label));
  }

  function mipBlock(name: Mip, caption: string, testid: string): Node {
    const pr = s.mips?.[name];
    if (!pr) return note(t("MIP はまだありません。", "No MIP yet."));
    const canvas = canvasFor(pr.width, pr.height, pr.aspect, testid);
    const draw = () => paintMip(canvas, name);
    painters.push(draw);
    axPainters.push(draw); // Ax の高さの線を引き直す
    return el("div", { style: "position:relative;min-width:0" }, canvas, el("span", { textContent: caption, style: "position:absolute;left:6px;top:4px;color:#fff;font-size:11px;text-shadow:0 0 3px #000" }));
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

  function histogram(): Node {
    const d = s.density!;
    const canvas = el("canvas", { testid: "ld-histogram", width: 540, height: 140, style: `background:${COLORS.panel};align-self:flex-start;flex:none` });
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const lo = -1050;
      const hi = -500;
      const bins = d.histogram.slice(lo + 1100, hi + 1100);
      const max = Math.max(1, ...bins);
      ctx.fillStyle = COLORS.accent;
      bins.forEach((n, i) => ctx.fillRect((i / bins.length) * 520, 120 - (n / max) * 110, 520 / bins.length + 0.5, (n / max) * 110));
      const x = ((d.threshold.hu - lo) / (hi - lo)) * 520;
      ctx.fillStyle = COLORS.warn;
      ctx.fillRect(x, 0, 1, 120);
      ctx.font = "11px sans-serif";
      ctx.fillText(`${d.threshold.hu} HU`, x + 3, 11);
      ctx.fillStyle = COLORS.muted;
      for (let v = -1000; v <= hi; v += 100) ctx.fillText(String(v), ((v - lo) / (hi - lo)) * 520 - 12, 135);
    }
    return canvas;
  }

  // ---- 中央 ② 結果 ----------------------------------------------------------

  function regionTable(): HTMLTableElement {
    const d = s.density!;
    const name = (id: string) => t(REGION_NAMES[id]?.ja ?? id, REGION_NAMES[id]?.en ?? id);
    const byId = new Map(d.regions.map((r) => [r.id, r]));
    const groups: [string, string[]][] = [
      [t("全体", "Whole"), ["all", "right", "left"]],
      [t("肺葉", "Lobes"), ["RUL", "RML", "RLL", "LUL", "LLL"]],
      [d.zoneBasis === "landmarks" ? t("肺野（上 = 肺の上端〜分岐部、残りを半分で中・下）", "Zones (upper = lung top to carina; the rest halved into middle and lower)") : t("肺野（分岐部が無いので、各肺の高さを 3 等分）", "Zones (no carina: height thirds of each lung)"), ["right-upper", "right-middle", "right-lower", "left-upper", "left-middle", "left-lower"]],
    ];
    const cell = `border:1px solid ${COLORS.line};padding:2px 8px`;
    const head = [t("領域", "Region"), t("容積 (mL)", "Volume (mL)"), t("低吸収域 (mL)", "LAA (mL)"), `LAA% (${thresholdText(d.threshold)})`, "Perc15 (HU)", "Perc1 (HU)", t("平均 (HU)", "Mean (HU)"), t("Gas Fraction 平均", "Mean Gas Fraction")];
    const rows: HTMLElement[] = [el("tr", {}, ...head.map((h) => el("th", { textContent: h, style: `${cell};text-align:left;color:${COLORS.muted}` })))];
    for (const [title, ids] of groups) {
      const present = ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
      if (!present.length) continue;
      rows.push(el("tr", {}, el("td", { textContent: title, colSpan: head.length, style: `${cell};background:${COLORS.bg};color:${COLORS.muted};font-weight:bold` })));
      for (const r of present) {
        const values = [name(r.id), fmt(r.volumeMl, 0), fmt(r.laaVolumeMl, 0), fmt(r.laaPercent), String(r.perc15), String(r.perc1), fmt(r.meanHu, 0), fmt(r.gasFraction, 3)];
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
        ? el("span", { style: `font-size:11px;color:${COLORS.muted}` }, el("span", { textContent: "■ ", style: "color:#ffbe00" }), `${thresholdText(s.threshold)}${t("（MIP は線上に 1 つでもある所）", " (MIPs: any voxel on the ray)")}`)
        : null;
    return row(group, bar);
  };

  function levelsBlock(): Node[] {
    const names: Record<LevelName, [string, string]> = {
      upper: [t("上（肺の上端。左右の高い方）", "Upper (lung top, the higher of the two)"), t("上肺野", "Upper zone")],
      middle: [t("中（気管分岐部）", "Middle (carina)"), t("中肺野", "Middle zone")],
      lower: [t("下（肺の下端。左右の低い方。横隔膜近くは部分容積の影響を受ける）", "Lower (lung bottom, the lower of the two; partial volume near the diaphragm)"), t("下肺野", "Lower zone")],
    };
    const holder = el("div", { testid: "ld-level-table" });
    const cells = new Map<LevelName, { no: HTMLElement; r: HTMLElement; l: HTMLElement; all: HTMLElement }>();
    void session.levelRows().then((rows) => {
      for (const r of rows) {
        const c = cells.get(r.level);
        if (!c) continue;
        c.no.textContent = `${t("画像番号", "Image")} ${r.sliceNumber}`;
        c.r.textContent = fmt(r.right.laaPercent);
        c.l.textContent = fmt(r.left.laaPercent);
        c.all.textContent = fmt(r.total.laaPercent);
      }
      holder.replaceChildren(
        table(
          "ld-levels",
          [t("断面", "Level"), t("画像番号", "Image"), t("右 LAA%", "R LAA%"), t("左 LAA%", "L LAA%"), t("計 LAA%", "Total LAA%"), t("肺野 (cm²)", "Lung (cm²)"), t("低吸収域 (cm²)", "LAA (cm²)")],
          rows.map((r) => [names[r.level][0], String(r.sliceNumber), fmt(r.right.laaPercent), fmt(r.left.laaPercent), fmt(r.total.laaPercent), fmt(r.total.lungAreaCm2), fmt(r.total.laaAreaCm2)]),
        ),
      );
    }).catch((e) => say(e instanceof Refusal ? refusalText(t, e.code, e.message) : String(e), true));

    const big = (value: HTMLElement, label: string) =>
      el("span", { style: `flex:1;background:${COLORS.bg};border:1px solid ${COLORS.line};border-radius:4px;padding:1px 6px;text-align:center;font-size:11px;color:${COLORS.muted}` }, label, value);
    const card = (level: LevelName): Node => {
      const k = s.levels[level];
      const no = el("div", { textContent: k === undefined ? "" : `${t("画像番号", "Image")} …`, style: `color:${COLORS.muted};font-size:11px` });
      const r = el("b", { textContent: "—", style: "display:block;font-size:16px;color:#fff" });
      const l = el("b", { textContent: "—", style: "display:block;font-size:16px;color:#fff" });
      const all = el("b", { textContent: "—", style: "display:block;font-size:16px;color:#fff" });
      cells.set(level, { no, r, l, all });
      let picture: Node = note(t("未指定", "not set"));
      if (k !== undefined) {
        const v = s.volume!;
        const canvas = canvasFor(v.dims[0], v.dims[1], v.spacing[1] / v.spacing[0]);
        painters.push(() => paintSlice(canvas, k, view === "outline" ? "plain" : view));
        picture = canvas;
      }
      const useAx = button(t("上の Ax の断面にする", "Use the Ax slice"), `ld-level-use-ax-${level}`, () => {
        s.levels[level] = ensureAx();
        render();
      });
      const useViewer = button(t("本体の表示中の断面にする", "Use the viewer slice"), `ld-set-${level}`, () =>
        void run(t("読み込んでいます", "Reading"), async () => {
          s.levels[level] = (await session.currentSlice()).k;
        }));
      return el("div", { style: `flex:1 1 150px;min-width:150px;background:${COLORS.panel};border:1px solid ${COLORS.line};border-radius:6px;padding:6px;display:flex;flex-direction:column;gap:4px` },
        el("div", { textContent: names[level][1], style: "font-weight:bold" }),
        note(names[level][0]),
        picture,
        no,
        note(t("低吸収域 %（自動）", "LAA % (automatic)")),
        el("div", { style: "display:flex;gap:4px" }, big(r, t("右", "R")), big(l, t("左", "L")), big(all, t("計", "All"))),
        useAx,
        useViewer,
      );
    };
    return [
      el("div", { textContent: t("3 断面（上・中・下の肺野を、左右別に比べる）", "Three levels (upper, middle, lower; right and left)"), style: "font-weight:bold;margin-top:6px" }),
      note(t(
        "上は肺の上端（左右の高い方）、中は気管分岐部、下は肺の下端（左右の低い方）の断面が自動で入ります。端の断面は肺の面積が小さく、LAA% は参考値です。変えたいときは、上の Ax で断面を選んで「この断面にする」を押してください（本体のビューアで選んでもかまいません）。",
        "Upper is the lung top (the higher of the two lungs), middle the carina, lower the lung bottom (the lower of the two). The end slices have a small lung area, so their LAA % is for reference. To change one, choose a slice in Ax above and press the button (or from the viewer).",
      )),
      el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, card("upper"), card("middle"), card("lower")),
      holder,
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
      el("div", { style: "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-items:start" },
        axBlock(() => view),
        mipBlock("cor", t("Cor MIP（両肺）", "Cor MIP (both lungs)"), "ld-mip-cor"),
        mipBlock("sagR", t("右肺 Sag MIP", "Right lung Sag MIP"), "ld-mip-sag-r"),
        mipBlock("sagL", t("左肺 Sag MIP", "Left lung Sag MIP"), "ld-mip-sag-l")),
      note(t(
        "MIP: 下地は CT 値の最大値投影（血管が見えます）。色は投影の線上の最小の CT 値（Gas Fraction では最大値）。肺のマスクの内側だけを前後・左右の全範囲で投影します。水色の線が Ax の高さです。",
        "MIP: grey is the maximum-intensity projection (vessels show); colour is the lowest HU on the ray (highest Gas Fraction). Lung mask interior only, full depth. The cyan line is the Ax level.",
      ), COLORS.muted, "ld-mip-note"),
      el("div", { textContent: t("領域ごとの値", "Values by region"), style: "font-weight:bold;margin-top:6px" }),
      regionTable(),
      ...(diff.length ? [note(`${t("上葉と下葉の LAA% の差（上 − 下）", "Upper minus lower lobe LAA%")}: ${diff.join(" / ")}`)] : []),
      ...(d.floorPercent > 1
        ? [note(t(`装置の下限付近（−1024 HU 以下）の画素が ${fmt(d.floorPercent)} % あります。`, `${fmt(d.floorPercent)} % of voxels are at or below -1024 HU.`), COLORS.warn)]
        : []),
      histogram(),
      ...levelsBlock(),
    ];
  }

  function compareTab(): Node[] {
    const holder = el("div", { testid: "ld-compare", style: "display:flex;flex-direction:column;gap:8px" });
    const refresh = async () => {
      const records = await session.previousRecords();
      const current = s.density ? await session.currentRecord() : null;
      const value = (r: (typeof records)[number], id: string, key: "laaPercent" | "perc15" | "volumeMl", d: number) => fmt(r.regions.find((x) => x.id === id)?.[key], d);
      const list = [...records].sort((a, b) => String(a.studyDate ?? "").localeCompare(String(b.studyDate ?? "")));
      const line = (r: (typeof records)[number], label: string) => [label, thresholdText(r.threshold), value(r, "all", "laaPercent", 1), value(r, "right", "laaPercent", 1), value(r, "left", "laaPercent", 1), value(r, "all", "perc15", 0), value(r, "all", "volumeMl", 0)];
      const rows = list.map((r) => line(r, r.studyDate ?? t("日付不明", "no date")));
      if (current) rows.push(line(current, t("今回（未保存を含む）", "current")));
      holder.replaceChildren();
      if (!records.length) holder.append(note(t("この患者の保存した記録はまだありません。", "No saved records for this patient.")));
      if (rows.length) holder.append(table("ld-history", [t("検査日", "Study date"), t("しきい値", "Threshold"), t("全肺 LAA%", "LAA% all"), t("右", "R"), t("左", "L"), "Perc15", t("肺容積 mL", "Volume mL")], rows));
      if (current) {
        for (const r of list.filter((x) => x.seriesUid !== target.seriesUid)) {
          const m = mismatches(r, current);
          if (m.length) holder.append(note(`${r.studyDate ?? "?"}: ${t("条件が違うため、差を経時変化として読めません", "Not comparable")} — ${m.join(", ")}`, COLORS.warn));
        }
        holder.append(note(t("肺容積（吸気の深さ）の違いでも値は変わります。容積の補正はしていません。", "Inspiration depth also changes the values. No volume correction is applied.")));
      }
    };
    void refresh().catch((e) => say(String(e instanceof Error ? e.message : e), true));
    const save = button(t("今回の数値を記録する", "Save this result"), "ld-save-record", () =>
      void run(t("保存しています", "Saving"), async () => {
        await session.saveRecord();
        return t("記録しました（数値と撮影条件だけを保存します）。", "Saved (numbers and settings only).");
      }));
    save.disabled = working || !s.density;
    return [row(save), holder];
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
        action(t("3 断面の画像（PNG）", "Levels figure (PNG)"), "ld-out-png", async () => saved(await session.saveFigure())),
        action(t("フュージョン画像（PNG）", "Fusion figure (PNG)"), "ld-out-fusion-png", async () => saved(await session.saveFusionFigure(t, view === "outline" ? "fusion" : view, alpha, ensureAx() ?? 0))),
      ),
      note(t("CSV には患者の名前や ID を入れません。フュージョン画像は、いま選んでいる表示モードと Ax のスライスで、Ax と 3 枚の MIP を並べます。", "The CSV carries no patient name or ID. The fusion figure uses the current display mode and Ax slice.")),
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
    );
    banner.replaceChildren(...(s.conditionsRead ? warnings(s.conditions) : []).map((w) => note(`⚠ ${warningText(t, w)}`, COLORS.warn)));
  }

  function render(): void {
    painters = [];
    axPainters = [];
    renderHeader();
    left.replaceChildren(conditionsPanel(), settingsPanel());
    const names: [Tab, string][] = [["lungs", t("① 抽出", "1 Segmentation")], ["results", t("② 結果（3 断面を含む）", "2 Results (with 3 levels)")], ["compare", t("③ 前回比較", "3 Compare")]];
    const tabs = el("div", { style: `display:flex;gap:4px;border-bottom:1px solid ${COLORS.line}` }, ...names.map(([id, label]) => {
      const b = button(label, `ld-tab-${id}`, () => {
        tab = id;
        render();
      });
      b.style.borderBottom = tab === id ? `2px solid ${COLORS.accent}` : "";
      return b;
    }));
    const content = { lungs: lungsTab, results: resultsTab, compare: compareTab }[tab];
    center.replaceChildren(tabs, ...content());
    right.replaceChildren(outputPanel());
    repaint();
  }

  win.setCloseGuard?.(() => (working ? t("計算の途中です。閉じると結果を受け取れません。", "A computation is running.") : null));
  win.onClose(() => {
    session.cancel();
    if (!usedCompute) return;
    void host.compute.status().then(async (list) => {
      for (const e of list) if (e.kind === "colab" && e.runtime?.allocated) await host.compute.releaseRuntime(e.id, { ask: true });
    });
  });

  render();
  void session.loadPatient().then((p) => {
    patient = p;
    renderHeader();
  }).catch(() => {
    patient = "error";
    renderHeader();
  });
  void session.loadConditions().then(render).catch(() => say(t("撮影条件を読めませんでした。", "Could not read acquisition settings."), true));
  // AI オーケストレータが使えるなら、それを既定の方式にする（使えないときは従来の既定のまま。黙って切り替えない＝実行時の失敗は理由を出す）
  void session.orchestratorAvailable().then((ok) => {
    if (ok && !modeChosen && !s.labels) {
      mode = "lobes-orch";
      render();
    }
  });
}
