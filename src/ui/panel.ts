import type { PluginWindowHandle, Viewer2DPluginHost, ViewerTarget } from "../../graphy-plugin";
import { TOTALSEG_VERSION } from "../compute/lobes";
import { warnings } from "../core/conditions";
import { renderSlice } from "../core/render";
import { mismatches, REGION_NAMES, thresholdText } from "../core/report";
import { SCORE_SITES, totalScore } from "../core/visualScore";
import { type EnvProblem, guessRole, type LevelName, PLUGIN_VERSION, Refusal, sessionFor } from "../host/session";
import { button, COLORS, el, input, note, row, select, table } from "./dom";
import { flagText, refusalText, stageText, translator, warningText } from "./text";

type Tab = "conditions" | "lungs" | "results" | "levels" | "output" | "compare";
type Mode = "lobes-ai" | "classic" | "imported";

// 0 に丸まる負の値を「-0.0」にしない
const fmt = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "—" : v.toFixed(d).replace(/^-(?=[0.]+$)/, ""));

export function openPanel(host: Viewer2DPluginHost, target: ViewerTarget, win: PluginWindowHandle): void {
  const session = sessionFor(host, target);
  const s = session.s;
  const t = translator(host.locale);
  let tab: Tab = "lungs";
  let mode: Mode = s.labels ? s.method : "lobes-ai";
  let airways = true;
  let usedCompute = false;
  let working = false;
  let env: EnvProblem | null = null;
  const roles = new Map<string, number>();
  const reportInput = { findings: "", author: "" };
  const threshold = { ...s.threshold };

  const status = el("div", { testid: "ld-status", style: `font-size:12px;color:${COLORS.muted};min-height:18px` });
  const bar = el("progress", { testid: "ld-progress", max: 1, value: 0, style: "width:180px;display:none" });
  const cancel = button(t("中止", "Cancel"), "ld-cancel", () => session.cancel());
  cancel.style.display = "none";
  const banner = el("div", { testid: "ld-warnings" });
  const tabs = el("div", { style: `display:flex;gap:4px;border-bottom:1px solid ${COLORS.line}` });
  const body = el("div", { testid: "ld-body", style: "display:flex;flex-direction:column;gap:10px" });

  win.container.style.cssText += `font:13px system-ui,sans-serif;background:${COLORS.bg};color:${COLORS.text};padding:12px;overflow:auto;display:flex;flex-direction:column;gap:8px;box-sizing:border-box;height:100%`;
  win.container.append(
    note(t("研究・教育用です。診断には使わないでください。正常・異常の判定はしません。", "Research and education only. Not for diagnosis. No normal/abnormal judgement."), COLORS.warn),
    note(`${target.seriesLabel}　v${PLUGIN_VERSION}`),
    banner,
    tabs,
    row(bar, cancel, status),
    body,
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
      if (mode === "lobes-ai") {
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

  // ---- 各タブ ---------------------------------------------------------------

  function conditionsTab(): Node[] {
    if (!s.conditionsRead) {
      return [button(t("撮影条件を読む", "Read acquisition settings"), "ld-read-conditions", () => void run(t("読み込んでいます", "Reading"), async () => session.loadConditions()))];
    }
    const c = s.conditions;
    const unknown = t("不明", "unknown");
    const rows: string[][] = [
      [t("メーカー", "Manufacturer"), c.manufacturer ?? unknown],
      [t("装置", "Model"), c.model ?? unknown],
      [t("再構成関数", "Kernel"), c.kernel ?? unknown],
      [t("スライス厚 (mm)", "Slice thickness (mm)"), c.sliceThicknessMm === null ? unknown : String(c.sliceThicknessMm)],
      ["kVp", c.kvp === null ? unknown : String(c.kvp)],
      ["CTDIvol (mGy)", c.ctdiVolMgy === null ? unknown : String(c.ctdiVolMgy)],
      [t("造影剤の記録", "Contrast agent"), c.contrastAgent ?? t("記録なし", "not recorded")],
    ];
    const air = s.tracheaAir;
    rows.push([
      t("気管内空気の CT 値 (HU)", "Tracheal air (HU)"),
      air ? `${air.meanHu.toFixed(1)} (SD ${air.sdHu.toFixed(1)}, n=${air.voxels})` : t("未計測", "not measured"),
    ]);
    return [
      table("ld-conditions", [t("項目", "Item"), t("値", "Value")], rows),
      note(t("気管内空気は装置の状態の目安です（空気は理論上 −1000 HU）。値の補正はしません。", "Tracheal air indicates scanner calibration (air is nominally -1000 HU). No correction is applied.")),
    ];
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

  function lungsTab(): Node[] {
    const radio = (value: Mode, label: string, help: string) => {
      const r = input({ type: "radio", name: "ld-mode", testid: `ld-mode-${value}`, checked: mode === value, style: "margin:0" });
      r.onchange = () => {
        mode = value;
        env = null;
        render();
      };
      return el("label", { style: "display:block;cursor:pointer" }, r, ` ${label}`, note(help));
    };
    const check = input({ type: "checkbox", testid: "ld-airways", checked: airways });
    check.onchange = () => (airways = check.checked);
    const start = button(t("抽出して解析", "Segment and analyze"), "ld-run", () => void analyze());
    start.disabled = working;
    const out: (Node | null)[] = [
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
        row(button(t("画像に重ねて確かめる・直す", "Show on the images"), "ld-show", () => void run(t("表示しています", "Showing"), async () => {
          await session.showMasks();
          return t("ROI マネージャにマスクを出しました。ブラシで直したら「読み込んだマスク」で解析し直してください。", "Masks added to the ROI manager. After editing, re-run with \"Existing masks\".");
        }))),
      );
    }
    return out.filter((n): n is Node => n !== null);
  }

  function thresholdControls(): Node {
    const hu = input({ type: "number", testid: "ld-threshold", value: String(threshold.hu), min: "-1024", max: "-500", step: "10", style: "width:80px" });
    hu.onchange = () => {
      const v = Math.round(Number(hu.value));
      if (Number.isFinite(v) && v >= -1024 && v <= -500) threshold.hu = v;
      hu.value = String(threshold.hu);
    };
    const op = select("ld-operator", [["<", t("未満 (<)", "below (<)")], ["<=", t("以下 (≤)", "at or below (≤)")]], threshold.operator, (v) => (threshold.operator = v as "<" | "<="));
    const again = button(t("再計算", "Recompute"), "ld-recompute", () => void recompute());
    again.disabled = working || !s.labels;
    return row(t("低吸収域のしきい値", "LAA threshold"), hu, "HU", op, again);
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

  function resultsTab(): Node[] {
    const d = s.density;
    if (!d) return [thresholdControls(), note(t("「肺野」タブで抽出して解析してください。", "Segment and analyze in the Lungs tab."))];
    const confirm = input({ type: "checkbox", testid: "ld-confirmed", checked: s.confirmed });
    confirm.onchange = () => {
      s.confirmed = confirm.checked;
      render();
    };
    const name = (id: string) => t(REGION_NAMES[id]?.ja ?? id, REGION_NAMES[id]?.en ?? id);
    const diff = (["right", "left"] as const)
      .filter((side) => d.upperMinusLower[side] !== null)
      .map((side) => `${name(side)} ${fmt(d.upperMinusLower[side])}`);
    return [
      thresholdControls(),
      el("label", {}, confirm, t(" 抽出の範囲を画像で確かめた", " I checked the segmentation on the images")),
      note(
        s.confirmed ? t("目視確認済み", "Visually confirmed") : t("目視未確認の値です。「肺野」タブから画像に重ねて確かめてください。", "Not visually confirmed."),
        s.confirmed ? COLORS.muted : COLORS.warn,
        "ld-confirm-state",
      ),
      table(
        "ld-results",
        [t("部位", "Region"), `LAA% (${thresholdText(d.threshold)})`, "Perc15 (HU)", "Perc1 (HU)", t("平均 (HU)", "Mean (HU)"), t("容積 (mL)", "Volume (mL)")],
        d.regions.map((r) => [name(r.id), fmt(r.laaPercent), String(r.perc15), String(r.perc1), fmt(r.meanHu, 0), fmt(r.volumeMl, 0)]),
      ),
      ...(diff.length ? [note(`${t("上葉と下葉の LAA% の差（上 − 下）", "Upper minus lower lobe LAA%")}: ${diff.join(" / ")}`)] : []),
      note(t("上・中・下の肺野は、各肺の高さを 3 等分したものです。", "Upper, middle and lower zones are height thirds of each lung.")),
      ...(d.floorPercent > 1
        ? [note(t(`装置の下限付近（−1024 HU 以下）の画素が ${fmt(d.floorPercent)} % あります。`, `${fmt(d.floorPercent)} % of voxels are at or below -1024 HU.`), COLORS.warn)]
        : []),
      histogram(),
    ];
  }

  function preview(k: number): Node {
    const v = s.volume!;
    const [nx, ny] = v.dims;
    const canvas = el("canvas", { width: nx, height: ny, style: "width:170px;height:auto;background:#000" });
    const ctx = canvas.getContext("2d");
    if (ctx && s.labels && !s.busy) {
      const image = ctx.createImageData(nx, ny);
      image.data.set(renderSlice(v.data, s.labels, v, k, s.threshold));
      ctx.putImageData(image, 0, 0);
    }
    return canvas;
  }

  function levelsTab(): Node[] {
    if (!s.density || !s.volume) return [note(t("先に解析してください。", "Run the analysis first."))];
    const names: Record<LevelName, [string, string]> = {
      upper: [t("上（大動脈弓の上縁）", "Upper (top of aortic arch)"), "upper"],
      middle: [t("中（気管分岐部）", "Middle (carina)"), "middle"],
      lower: [t("下（横隔膜の 1〜3 cm 上）", "Lower (1-3 cm above diaphragm)"), "lower"],
    };
    const holder = el("div", { testid: "ld-level-table" });
    void session.levelRows().then((rows) => {
      holder.replaceChildren(
        table(
          "ld-levels",
          [t("断面", "Level"), t("画像番号", "Image"), t("右 LAA%", "R LAA%"), t("左 LAA%", "L LAA%"), t("計 LAA%", "Total LAA%"), t("肺野 (cm²)", "Lung (cm²)"), t("低吸収域 (cm²)", "LAA (cm²)")],
          rows.map((r) => [names[r.level][0], String(r.sliceNumber), fmt(r.right.laaPercent), fmt(r.left.laaPercent), fmt(r.total.laaPercent), fmt(r.total.lungAreaCm2), fmt(r.total.laaAreaCm2)]),
        ),
      );
    }).catch((e) => say(e instanceof Refusal ? refusalText(t, e.code, e.message) : String(e), true));

    const pickers = (["upper", "middle", "lower"] as const).map((level) =>
      el(
        "div",
        { style: "display:flex;flex-direction:column;gap:4px;width:180px" },
        note(names[level][0], COLORS.text),
        s.levels[level] !== undefined ? preview(s.levels[level]!) : note(t("未指定", "not set")),
        button(t("表示中の断面にする", "Use displayed slice"), `ld-set-${level}`, () =>
          void run(t("読み込んでいます", "Reading"), async () => {
            s.levels[level] = (await session.currentSlice()).k;
          })),
      ),
    );

    const site: Record<string, [string, string]> = {
      "right-upper": ["右上", "R upper"], "right-middle": ["右中", "R middle"], "right-lower": ["右下", "R lower"],
      "left-upper": ["左上", "L upper"], "left-middle": ["左中", "L middle"], "left-lower": ["左下", "L lower"],
    };
    const scoreOptions: [string, string][] = [["", "—"], ...[0, 1, 2, 3, 4].map((n): [string, string] => [String(n), String(n)])];
    const total = totalScore(s.scores);
    return [
      note(t("中の断面は気管の下端から提案します。上と下は、画像を送ってから指定してください。", "The middle level is suggested from the carina. Set the others from the viewer.")),
      row(...pickers),
      holder,
      note(t("視覚スコア（読影者が入力。0: なし、1: 25 % 以下、2: 50 % 以下、3: 75 % 以下、4: 75 % 超。区切りの扱いはこのプラグインの定め）", "Visual score (reader input. 0: none, 1: ≤25 %, 2: ≤50 %, 3: ≤75 %, 4: >75 %)")),
      row(...SCORE_SITES.map((id) =>
        el("label", {}, `${t(...site[id]!)} `, select(`ld-score-${id}`, scoreOptions, s.scores[id] === undefined ? "" : String(s.scores[id]), (v) => {
          if (v === "") delete s.scores[id];
          else s.scores[id] = Number(v);
          render();
        })))),
      el("div", { testid: "ld-score-total", textContent: `${t("合計", "Total")}: ${total === null ? t("未入力の部位があります", "incomplete") : `${total} / 24`}` }),
    ];
  }

  function outputTab(): Node[] {
    if (!s.density) return [note(t("先に解析してください。", "Run the analysis first."))];
    const action = (label: string, id: string, job: () => Promise<string | void>) => {
      const b = button(label, id, () => void run(t("書き出しています", "Exporting"), job));
      b.disabled = working;
      return b;
    };
    return [
      row(
        action(t("画像に重ねて表示", "Show on images"), "ld-out-show", () => session.showMasks()),
        action(t("肺のマスクを SEG で保存", "Save lungs (SEG)"), "ld-out-seg-lung", async () => saved(await session.saveSeg("lung"))),
        action(t("低吸収域を SEG で保存", "Save LAA (SEG)"), "ld-out-seg-laa", async () => saved(await session.saveSeg("laa"))),
      ),
      row(
        action(t("CSV を保存", "Save CSV"), "ld-out-csv", async () => saved(await session.saveCsv())),
        action(t("説明用の画像（PNG）を保存", "Save figure (PNG)"), "ld-out-png", async () => saved(await session.saveFigure())),
      ),
      note(t("CSV には患者の名前や ID を入れません。説明用の画像には「3 断面」で指定した断面が並びます。", "The CSV carries no patient name or ID. The figure shows the chosen levels.")),
      ...reportSection(action),
    ];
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

  function render(): void {
    const names: [Tab, string][] = [
      ["conditions", t("条件", "Settings")], ["lungs", t("肺野", "Lungs")], ["results", t("結果", "Results")],
      ["levels", t("3 断面", "3 levels")], ["output", t("出力", "Export")], ["compare", t("前回比較", "Compare")],
    ];
    tabs.replaceChildren(...names.map(([id, label]) => {
      const b = button(label, `ld-tab-${id}`, () => {
        tab = id;
        render();
      });
      b.style.borderBottom = tab === id ? `2px solid ${COLORS.accent}` : "";
      return b;
    }));
    banner.replaceChildren(...(s.conditionsRead ? warnings(s.conditions) : []).map((w) => note(`⚠ ${warningText(t, w)}`, COLORS.warn)));
    const content = { conditions: conditionsTab, lungs: lungsTab, results: resultsTab, levels: levelsTab, output: outputTab, compare: compareTab }[tab];
    body.replaceChildren(...content());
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
  void session.loadConditions().then(render).catch(() => say(t("撮影条件を読めませんでした。", "Could not read acquisition settings."), true));
}
