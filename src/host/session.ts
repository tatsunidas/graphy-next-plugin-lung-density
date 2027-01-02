/** 1 シリーズぶんの解析の状態と、本体の API を使う操作。画面と AI ツールが共有する。 */
import { defaultBaseline, followupReport, volumeAdjust } from "../core/longitudinal";
import type { PluginVolume, SaveFileResult, SegmentationResult, SrResult, Viewer2DPluginHost, ViewerSegment, ViewerTarget } from "../../graphy-plugin";
import { buildProbeScript, buildRunScript, installCommand, missingPackages, parseNpyU8, TOTALSEG_VERSION, toVolumeOrder } from "../compute/lobes";
import { type Conditions, EMPTY_CONDITIONS, parseConditions, warnings } from "../core/conditions";
import { isAxial, sliceSpacingMm } from "../core/grid";
import { DEFAULT_THRESHOLD, type Operator, type Threshold } from "../core/indices";
import { defaultPartner, partnerCandidates, partnerProblems, respiratoryReport } from "../core/respiratory";
import { isLung, L, LABEL_COLORS, LABEL_NAMES } from "../core/labels";
import { type PatientInfo, parsePatient } from "../core/patient";
import { drawGuides, lungRichestPosition, type Plane, planeMap, type PlaneImage, type Position, renderPlane } from "../core/planes";
import { FUSION_STOPS, GAS_STOPS, type ViewMode } from "../core/render";
import { reportHtml, type ReportDocument } from "../core/reportHtml";
import { NORM_METHOD } from "../core/kernelNorm";
import { makeReference, MAX_REFERENCES, NAME_MAX, type NormReference, parseReferences, referenceMismatches, SETTINGS_KEY } from "../core/normReference";
import { type Method, type NormReport, parseRecords, type Phase, type Report, type RespiratoryReport, type SavedRecord, srFindings, srGroups, toCsv, toRecord, upsertRecord } from "../core/report";
import { type TracheaAir } from "../core/tracheaAir";
import { checkBoundaries, lungExtent, type ZoneBoundaries } from "../core/zones";
import { buildVr3d, type Vr3d } from "../core/volume3d";
import type { DensityResult } from "../core/indices";
import { type Tr } from "../ui/text";
import type { NormPreview } from "../worker/handle";
import { Cancelled, runTask, type Running } from "./worker";

declare const __PLUGIN_VERSION__: string | undefined;
export const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === "string" ? __PLUGIN_VERSION__ : "dev";

export type Progress = (fraction: number, message: string) => void;

/** 理由つきの失敗。`code` は画面の文言を引く鍵。 */
export const ORCH_ID = "vis-ai-orchestrator";
export const ORCH_CAPABILITY = "orchestrator.run";

/** オーケストレータの run_capability の結果（検査済み）。 */
interface OrchestratorResult {
  ok?: boolean;
  error?: string;
  lobesPresent?: string[];
  lobesMissing?: string[];
  provenance?: { pluginId: string; pluginVersion: string; model: string; modelVersion?: string | null; source?: string | null; contract: string };
}

export class Refusal extends Error {
  constructor(readonly code: string, detail = "") {
    super(detail || code);
  }
}

export interface EnvProblem {
  python: string;
  packages: string[];
  command: string;
  problem: string | null;
}

/** レポートに載せる、利用者が書く欄。 */
export interface ReportInput {
  findings?: string;
  author?: string;
}

/** マスクの名前から役を推定する（このプラグインの名前と、TotalSegmentator の名前）。分からなければ 0。 */
export function guessRole(name: string): number {
  const s = name.toLowerCase().replace(/[_-]+/g, " ");
  if (/airway wall|low attenuation/.test(s)) return 0;
  if (/trachea|気管$/.test(s) && !/bronch/.test(s)) return L.TRACHEA;
  if (/bronch|airway/.test(s)) return L.AIRWAY;
  const right = /right|右/.test(s);
  const left = /left|左/.test(s);
  if (right === left) return 0;
  if (/lobe|葉/.test(s)) {
    if (/upper|上/.test(s)) return right ? L.RUL : L.LUL;
    if (/lower|下/.test(s)) return right ? L.RLL : L.LLL;
    if (/middle|中/.test(s)) return right ? L.RML : 0;
    return 0;
  }
  if (/lung|肺/.test(s)) return right ? L.RIGHT : L.LEFT;
  return 0;
}

/** シリーズごとの結果。画面と AI ツールが同じものを見る（host は呼び出し元ごとに違うので持たない）。 */
export class SeriesState {
  volume: PluginVolume | null = null;
  labels: Uint8Array | null = null;
  method: Method = "classic";
  methodDetail = "";
  flags: string[] = [];
  confirmed = false;
  threshold: Threshold = { ...DEFAULT_THRESHOLD };
  density: DensityResult | null = null;
  /** 再構成関数の正規化をした値（今の density と同じしきい値・肺野の境界で計算したもの）。 */
  norm: { report: NormReport; energiesBefore: number[]; preview: NormPreview } | null = null;
  /** 断面内の画素の大きさ [mm]。ボリュームを Worker に渡している間・読み直す前も使えるように控える。 */
  pixelMm: number | null = null;
  /** 経時比較の基準にする記録（シリーズ UID）。null なら既定（今回と条件が同じ記録のうち検査日が最も古いもの）。 */
  baselineUid: string | null = null;
  /** 呼吸の相（利用者が選ぶ。null = 指定なし）と、呼気のしきい値の「未満・以下」。 */
  phase: Phase | null = null;
  expOperator: Operator = "<";
  /** 相を、利用者が選んだか保存した記録から戻したか（戻すのは 1 回だけ）。 */
  phaseSettled = false;
  /** 吸気・呼気の組の相手にする記録（シリーズ UID）。null なら既定（検査日が同じで組にできる記録がちょうど 1 つのとき）。 */
  partnerUid: string | null = null;
  tracheaAir: TracheaAir | null = null;
  conditions: Conditions = { ...EMPTY_CONDITIONS };
  conditionsRead = false;
  /** 利用者が指定した肺野の境界。null なら既定（両肺の上端〜下端の 3 等分）。 */
  zonesManual: ZoneBoundaries | null = null;
  /** 画面の MPR の位置。PDF・PNG の図も同じ位置を使う。 */
  position: Position | null = null;
  /** 計算中。ボリュームの配列は Worker へ渡しているので、この間は読めない。 */
  busy = false;
  running: Running | null = null;
  abort: AbortController | null = null;
  envOk = false;
  shown: string[] = [];
}

export class Session {
  constructor(readonly host: Viewer2DPluginHost, readonly target: ViewerTarget, readonly s: SeriesState = new SeriesState()) {}

  private ref() {
    return { studyUid: this.target.studyUid, seriesUid: this.target.seriesUid };
  }

  private async tags(): Promise<unknown> {
    const t = this.target;
    const url = `${t.apiBase}/api/studies/${encodeURIComponent(t.studyUid)}/series/${encodeURIComponent(t.seriesUid)}/instances/${encodeURIComponent(t.sopInstanceUid!)}/tags`;
    const res = await fetch(url);
    if (!res.ok) throw new Refusal("tags-unavailable", `HTTP ${res.status}`);
    return res.json();
  }

  async loadConditions(): Promise<void> {
    if (!this.target.sopInstanceUid) return;
    this.s.conditions = parseConditions(await this.tags());
    this.s.conditionsRead = true;
  }

  /** 画面の上のバーに出す患者・検査の情報。読むたびに取り直し、状態には残さない。 */
  async loadPatient(): Promise<PatientInfo> {
    if (!this.target.sopInstanceUid) throw new Refusal("tags-unavailable");
    return parsePatient(await this.tags());
  }

  /** パネルを開いた後にタイルの表示が別の検査へ変わっていたら、保存しない。 */
  private assertSameStudy(): void {
    const now = this.host.getTargets().find((x) => x.tileId === this.target.tileId);
    if (now && now.studyUid !== this.target.studyUid) throw new Refusal("tile-changed");
  }

  async ensureVolume(onProgress: Progress): Promise<PluginVolume> {
    if (this.s.busy) throw new Refusal("busy");
    if (this.s.volume && this.s.volume.data.length) return this.s.volume;
    if (String(this.target.modality).toUpperCase() !== "CT") throw new Refusal("not-ct");
    const v = await this.host.loadVolume(this.ref(), (a, b) => onProgress(b ? a / b : 0, "load"));
    if (!v) throw new Refusal("no-volume");
    // CT の RescaleType は省かれることがある（LIDC-IDRI など）。校正（傾き・切片）があり単位が空なら、CT の定義どおり HU。校正が無い（raw）ものは断る
    if (v.unit !== "HU" && v.unit !== "") throw new Refusal("not-hu", v.unit);
    if (!v.indexToWorld.every(Number.isFinite)) throw new Refusal("no-geometry");
    if (!isAxial(v)) throw new Refusal("not-axial");
    this.s.volume = v;
    this.s.pixelMm = v.spacing[0];
    return v;
  }

  cancel(): void {
    this.s.running?.cancel();
    this.s.abort?.abort();
  }

  private async work(task: Parameters<typeof runTask>[0], onProgress: Progress) {
    if (this.s.busy) throw new Refusal("busy");
    this.s.busy = true;
    const running = runTask(task, onProgress);
    this.s.running = running;
    try {
      const r = await running.result;
      if (this.s.volume) this.s.volume.data = r.data;
      if (r.type === "density") this.s.labels = r.labels;
      return r;
    } catch (e) {
      this.s.volume = null; // 渡した配列は戻らないので読み直す
      if (task.type === "density") this.s.labels = null;
      if (e instanceof Cancelled) throw new Refusal("cancelled");
      throw e;
    } finally {
      this.s.busy = false;
      this.s.running = null;
    }
  }

  private setLabels(labels: Uint8Array, method: Method, detail: string, flags: string[]): void {
    this.s.labels = labels;
    this.s.method = method;
    this.s.methodDetail = detail;
    this.s.flags = flags;
    this.s.confirmed = false;
    this.s.density = null;
    this.s.norm = null;
    this.s.zonesManual = null;
    this.s.position = null;
  }

  async segmentClassic(onProgress: Progress): Promise<void> {
    const v = await this.ensureVolume(onProgress);
    const r = await this.work({ type: "classic", data: v.data, grid: { dims: v.dims, indexToWorld: v.indexToWorld } }, onProgress);
    if (r.type !== "classic") throw new Error("unexpected");
    if (!r.ok) throw new Refusal(r.reason);
    this.setLabels(r.labels, "classic", `threshold ${r.thresholdHu.toFixed(0)} HU, connected components`, r.flags);
  }

  /** 肺葉と気道（外部の計算機）。環境が足りなければ、導入の案内を返す（画像は送らない）。 */
  async segmentLobes(airways: boolean, onProgress: Progress): Promise<EnvProblem | null> {
    if (String(this.target.modality).toUpperCase() !== "CT") throw new Refusal("not-ct");
    this.s.abort = new AbortController();
    const jobOpts = { onProgress: (p: number, m?: string) => onProgress(p, m ?? ""), signal: this.s.abort.signal };
    const run = async (script: string, withImage: boolean, timeoutSec: number) => {
      const r = await this.host.compute.runJob({ inputs: withImage ? [{ ...this.ref(), format: "npz" }] : [], script, timeoutSec }, jobOpts);
      if (!r.ok) throw new Refusal(r.cancelled ? "cancelled" : "compute-refused", r.error);
      return r;
    };
    if (!this.s.envOk) {
      const probe = await run(buildProbeScript(), false, 300);
      if (probe.status !== "ok") throw new Refusal("compute-failed", `${probe.errorName}: ${probe.errorValue}`);
      const raw = await probe.readFile("env.json");
      if (!raw) throw new Refusal("compute-failed", "env.json");
      const env = JSON.parse(new TextDecoder().decode(raw)) as { python: string; missing: string[]; problem: string | null };
      if (env.missing.length || env.problem) {
        return { python: env.python, packages: env.missing, command: env.missing.length ? installCommand(env.python, env.missing) : "", problem: env.problem };
      }
      this.s.envOk = true;
    }
    const r = await run(buildRunScript({ airways }), true, 6 * 3600);
    if (r.status !== "ok") {
      const missing = missingPackages(r.errorValue ?? "");
      if (missing) return { python: missing.python, packages: missing.names, command: installCommand(missing.python, missing.names), problem: null };
      throw new Refusal("compute-failed", `${r.errorName}: ${r.errorValue}`);
    }
    const [json, npy] = await Promise.all([r.readFile("labels.json"), r.readFile("labels.npy")]);
    if (!json || !npy) throw new Refusal("compute-failed", "no outputs");
    const summary = JSON.parse(new TextDecoder().decode(json));
    const parsed = parseNpyU8(npy);
    const v = await this.ensureVolume(onProgress);
    const labels = toVolumeOrder(parsed.data, parsed.shape, summary.geometry, v);
    if (!labels.some(isLung)) throw new Refusal("no-lung");
    this.setLabels(
      labels,
      "lobes-ai",
      `TotalSegmentator ${summary.version ?? TOTALSEG_VERSION} (total${summary.airways ? " + lung_vessels airways" : "; trachea only"}), ${summary.gpu ?? summary.device}`,
      summary.airways ? [] : ["bronchi-not-excluded"],
    );
    return null;
  }

  /** AI オーケストレータ（と、その先の提供側）が使えるか。呼び出しの確認は出ない（一覧を見るだけ）。 */
  async orchestratorAvailable(): Promise<boolean> {
    const plugins = (this.host as { plugins?: { listServices: (f?: { capability?: string }) => Promise<{ pluginId: string; compatible: boolean }[]> } }).plugins;
    if (!plugins) return false;
    try {
      return (await plugins.listServices({ capability: ORCH_CAPABILITY })).some((l) => l.pluginId === ORCH_ID && l.compatible);
    } catch {
      return false;
    }
  }

  /**
   * 肺葉を AI オーケストレータ経由で取る。マスクは提供側が ROI マネージャへ出すので、そこから既存の「読み込んだマスク」の経路で解析する。
   * 失敗は理由つきで止め、別の方法へ黙って切り替えない。画像を送る同意は、実際に送る提供側が出す。
   */
  async segmentLobesViaOrchestrator(onProgress: Progress): Promise<void> {
    if (String(this.target.modality).toUpperCase() !== "CT") throw new Refusal("not-ct");
    const plugins = (this.host as { plugins?: { callService: (id: string, svc: string, args?: Record<string, unknown>) => Promise<{ ok: boolean; error?: string; message?: string; data?: unknown }> } }).plugins;
    if (!plugins) throw new Refusal("orch-unavailable");
    const before = new Set(this.maskSegments().map((m) => m.segmentationId));
    onProgress(0.05, "orchestrator");
    const r = await plugins.callService(ORCH_ID, "run_capability", { capability: "segmentation.lung-lobes" });
    if (!r.ok) throw new Refusal(r.error === "cancelled" ? "cancelled" : "orch-call", r.error ?? "");
    const d = r.data as OrchestratorResult;
    if (!d || typeof d !== "object") throw new Refusal("orch-bad-result");
    if (d.ok === false) {
      const e = String(d.error ?? "");
      throw new Refusal(e === "declined" ? "cancelled" : e.startsWith("contract-violation") ? "orch-contract" : e === "no-provider" || e === "provider-not-available" ? "orch-no-provider" : e === "environment-missing" ? "orch-env" : "orch-failed", e);
    }
    if (d.ok !== true || !d.provenance || !Array.isArray(d.lobesPresent)) throw new Refusal("orch-bad-result");
    onProgress(0.6, "mask");
    // 今回の結果＝呼び出しで増えた分割だけを、名前から役に割り当てる（既存の ROI マネージャのマスクは混ぜない）
    const roles = new Map<string, number>();
    for (const m of this.maskSegments()) {
      if (before.has(m.segmentationId)) continue;
      const role = guessRole(m.segmentLabel ?? m.label ?? "");
      if (role) roles.set(`${m.segmentationId}:${m.segmentIndex}`, role);
    }
    if (roles.size === 0) throw new Refusal("orch-no-masks");
    const p = d.provenance;
    const missing = Array.isArray(d.lobesMissing) ? d.lobesMissing.map(String) : [];
    await this.importMasks(roles, onProgress, {
      method: "lobes-orch",
      detail: `${p.pluginId} ${p.pluginVersion} via ${ORCH_ID}; ${p.model}${p.modelVersion ? ` ${p.modelVersion}` : ""}${p.source ? ` (${p.source})` : ""}; contract ${p.contract}`,
      flags: ["bronchi-not-excluded", ...(missing.length ? [`lobes-missing:${missing.join(",")}`] : [])],
    });
  }

  maskSegments(): ViewerSegment[] {
    return this.host.listSegments(this.target.tileId);
  }

  /** タイルのスライス番号と、ボリュームの k の対応（患者座標で合わせる）。 */
  private async sliceToK(stackIndex: number, v: PluginVolume): Promise<number> {
    const p = await this.host.getPixelData(this.target.tileId, { sliceIndex: stackIndex });
    if (!p?.ipp || p.cols !== v.dims[0] || p.rows !== v.dims[1]) throw new Refusal("mask-grid-mismatch");
    const w = v.worldToIndex;
    const [i, j, k] = [0, 1, 2].map((r) => w[r * 4]! * p.ipp![0] + w[r * 4 + 1]! * p.ipp![1] + w[r * 4 + 2]! * p.ipp![2] + w[r * 4 + 3]!) as [number, number, number];
    const kk = Math.round(k);
    if (Math.abs(i) > 0.5 || Math.abs(j) > 0.5 || Math.abs(k - kk) * sliceSpacingMm(v) > 0.5 || kk < 0 || kk >= v.dims[2]) {
      throw new Refusal("mask-grid-mismatch");
    }
    return kk;
  }

  async currentSlice(): Promise<{ k: number; stackIndex: number }> {
    const v = await this.ensureVolume(() => {});
    const stackIndex = this.host.getTargets().find((t) => t.tileId === this.target.tileId)?.sliceIndex;
    if (stackIndex === undefined) throw new Refusal("tile-closed");
    return { k: await this.sliceToK(stackIndex, v), stackIndex };
  }

  /** タイルのスライス番号（0 始まり）とボリュームの k の対応: k = k0 + 番号 × dir。 */
  async stackMap(): Promise<{ k0: number; dir: 1 | -1 }> {
    const v = await this.ensureVolume(() => {});
    const k0 = await this.sliceToK(0, v);
    if (v.dims[2] < 2) return { k0, dir: 1 };
    const k1 = await this.sliceToK(1, v);
    return { k0, dir: k1 < k0 ? -1 : 1 };
  }

  /** ボリュームの k を、タイルのスライス番号（0 始まり）にする。 */
  async stackIndexOf(k: number): Promise<number> {
    const { k0, dir } = await this.stackMap();
    return (k - k0) * dir;
  }

  /** ROI マネージャのマスクを肺のラベルにする。roles は「segmentationId:segmentIndex」→ ラベル番号。 */
  async importMasks(roles: Map<string, number>, onProgress: Progress, as?: { method: Method; detail: string; flags: string[] }): Promise<void> {
    const v = await this.ensureVolume(onProgress);
    const [nx, ny, nz] = v.dims;
    const labels = new Uint8Array(nx * ny * nz);
    const chosen = this.maskSegments().filter((s) => roles.get(`${s.segmentationId}:${s.segmentIndex}`));
    const roleOf = (s: ViewerSegment) => roles.get(`${s.segmentationId}:${s.segmentIndex}`)!;
    // 気道はあとから上書きする
    chosen.sort((a, b) => Number(!isLung(roleOf(a))) - Number(!isLung(roleOf(b))));
    const kOf = new Map<number, number>();
    const names: string[] = [];
    let done = 0;
    for (const s of chosen) {
      const mask = await this.host.loadSegmentMask(this.target.tileId, s.segmentationId, s.segmentIndex);
      onProgress(++done / chosen.length, "mask");
      if (!mask) continue;
      if (mask.cols !== nx || mask.rows !== ny) throw new Refusal("mask-grid-mismatch");
      names.push(s.segmentLabel ?? s.label ?? `segment ${s.segmentIndex}`);
      for (const slice of mask.slices) {
        let k = kOf.get(slice.sliceIndex);
        if (k === undefined) kOf.set(slice.sliceIndex, (k = await this.sliceToK(slice.sliceIndex, v)));
        const off = k * nx * ny;
        for (let p = 0; p < nx * ny; p++) if (slice.data[p]) labels[off + p] = roleOf(s);
      }
    }
    if (!labels.some(isLung)) throw new Refusal("no-lung");
    this.setLabels(labels, as?.method ?? "imported", as?.detail ?? `masks: ${names.join(", ")}`, as?.flags ?? []);
  }

  private async runDensity(threshold: Threshold, onProgress: Progress) {
    if (!this.s.labels) throw new Refusal("not-segmented");
    const v = await this.ensureVolume(onProgress);
    const r = await this.work({ type: "density", data: v.data, labels: this.s.labels, grid: { dims: v.dims, indexToWorld: v.indexToWorld }, threshold, zones: this.s.zonesManual }, onProgress);
    if (r.type !== "density") throw new Error("unexpected");
    return r;
  }

  /** 計算するだけで、画面が持っている結果は変えない（別のしきい値を試す AI ツール用）。 */
  async preview(threshold: Threshold, onProgress: Progress): Promise<DensityResult> {
    return (await this.runDensity(threshold, onProgress)).density;
  }

  async measure(threshold: Threshold, onProgress: Progress): Promise<DensityResult> {
    const r = await this.runDensity(threshold, onProgress);
    this.s.threshold = { ...threshold };
    this.s.density = r.density;
    this.s.norm = null; // しきい値・肺野の境界が変わりうるので、正規化後の値は計算し直してもらう
    // 分岐部が分からない抽出では、気管とした所が気管とは限らないので使わない
    const carinaKnown = !this.s.flags.includes("no-carina") && !this.s.flags.includes("no-trachea");
    this.s.tracheaAir = carinaKnown ? r.tracheaAir : null;
    return r.density;
  }

  // ---- 再構成関数の正規化 ----------------------------------------------------

  async references(): Promise<NormReference[]> {
    return parseReferences(await this.host.loadSettings());
  }

  /** 他の設定は残して、基準の記録だけを書き換える。 */
  private async saveReferences(change: (list: NormReference[]) => NormReference[]): Promise<NormReference[]> {
    const settings = await this.host.loadSettings();
    const next = change(parseReferences(settings));
    const r = await this.host.saveSettings({ ...settings, [SETTINGS_KEY]: next });
    if (!r.ok) throw new Refusal("settings-failed", r.error ?? "");
    return next;
  }

  private grid(v: PluginVolume) {
    return { dims: v.dims, indexToWorld: v.indexToWorld };
  }

  /** この系列の帯の強さを測って、基準の記録に足す。 */
  async registerReference(name: string, onProgress: Progress): Promise<NormReference> {
    if (!this.s.labels || !this.s.density) throw new Refusal("not-measured");
    if (!name.trim()) throw new Refusal("norm-name-empty");
    if ((await this.references()).length >= MAX_REFERENCES) throw new Refusal("norm-full");
    const v = await this.ensureVolume(onProgress);
    const pixelMm = v.spacing[0];
    // 肺のラベルは写しを渡す（取り消しても抽出の結果を失わない）
    const r = await this.work({ type: "bands", data: v.data, labels: this.s.labels.slice(), grid: this.grid(v) }, onProgress);
    if (r.type !== "bands") throw new Error("unexpected");
    if (!r.energies) throw new Refusal("norm-flat-band");
    const ref = makeReference(name, r.energies, this.s.conditions, pixelMm, new Date());
    await this.saveReferences((list) => {
      if (list.length >= MAX_REFERENCES) throw new Refusal("norm-full");
      return [...list, ref];
    });
    return ref;
  }

  async renameReference(id: string, name: string): Promise<void> {
    const trimmed = name.trim().slice(0, NAME_MAX);
    if (!trimmed) throw new Refusal("norm-name-empty");
    await this.saveReferences((list) => list.map((x) => (x.id === id ? { ...x, name: trimmed } : x)));
  }

  async deleteReference(id: string): Promise<void> {
    await this.saveReferences((list) => list.filter((x) => x.id !== id));
  }

  /** 基準の記録と、この系列の条件の食い違い（空なら正規化できる）。 */
  referenceMismatches(ref: NormReference) {
    return referenceMismatches(ref, this.s.conditions, this.s.pixelMm ?? NaN);
  }

  /** 選んだ基準の記録に合わせて正規化し、%LAA と Perc15 を数え直す（原値は変えない）。 */
  async normalize(ref: NormReference, previewK: number, onProgress: Progress): Promise<void> {
    if (!this.s.labels || !this.s.density) throw new Refusal("not-measured");
    const v = await this.ensureVolume(onProgress);
    const mismatch = referenceMismatches(ref, this.s.conditions, v.spacing[0]);
    if (mismatch.length) throw new Refusal("norm-conditions", mismatch.join(","));
    const k = Math.min(v.dims[2] - 1, Math.max(0, Math.round(previewK)));
    const r = await this.work({
      type: "normalize", data: v.data, labels: this.s.labels.slice(), grid: this.grid(v), reference: ref.energies,
      threshold: this.s.threshold, zones: this.s.zonesManual, previewK: k,
    }, onProgress);
    if (r.type !== "normalize") throw new Error("unexpected");
    if (!r.ok) {
      this.s.norm = null;
      throw new Refusal(`norm-${r.reason}`);
    }
    const { name, energies, manufacturer, model, kernel, sliceThicknessMm, pixelMm } = ref;
    this.s.norm = {
      report: {
        method: NORM_METHOD,
        reference: { name, energies, manufacturer, model, kernel, sliceThicknessMm, pixelMm },
        iterations: r.iterations,
        regions: r.density.regions.map(({ id, laaPercent, perc15 }) => ({ id, laaPercent, perc15 })),
      },
      energiesBefore: r.energiesBefore,
      preview: r.preview,
    };
  }

  /** 肺野の境界を指定して指標だけ計算し直す（null で既定の 3 等分に戻す。抽出はやり直さない）。 */
  async setZones(zones: ZoneBoundaries | null, onProgress: Progress): Promise<DensityResult> {
    if (!this.s.labels) throw new Refusal("not-segmented");
    const v = await this.ensureVolume(onProgress);
    if (zones) {
      const extent = lungExtent(this.s.labels, v);
      if (!extent) throw new Refusal("no-lung");
      const check = checkBoundaries(zones, extent);
      if (check !== "ok") throw new Refusal(check);
    }
    const before = this.s.zonesManual;
    this.s.zonesManual = zones ? { ...zones, source: "manual" } : null;
    try {
      return await this.measure(this.s.threshold, onProgress);
    } catch (e) {
      this.s.zonesManual = before;
      throw e;
    }
  }

  /** 結果と、基準の記録があれば容量補正の値。 */
  async report(): Promise<Report> {
    const base = this.baseReport();
    const { current, baseline } = await this.history();
    const followup = current && baseline ? followupReport(current, baseline) : null;
    const { report: respiratory } = await this.pair();
    return { ...base, ...(followup ? { followup } : {}), ...(respiratory ? { respiratory } : {}) };
  }

  /** このシリーズの保存した記録に相があれば、それを今の相にする（利用者がまだ選んでいないときだけ）。 */
  async restorePhase(): Promise<void> {
    if (this.s.phaseSettled) return;
    const own = (await this.previousRecords()).find((r) => r.seriesUid === this.target.seriesUid);
    if (this.s.phaseSettled) return;
    this.s.phaseSettled = true;
    if (own?.phase) {
      this.s.phase = own.phase;
      this.s.expOperator = own.expOperator ?? "<";
    }
  }

  setPhase(phase: Phase | null): void {
    this.s.phase = phase;
    this.s.phaseSettled = true;
    this.s.partnerUid = null;
  }

  /**
   * 吸気・呼気の組。current = 今回の値（未保存を含む）、candidates = 反対の相の記録と、組にできない理由、
   * partner = 相手（選んだもの。無ければ既定）、report = 組の指標（組にできるときだけ）。
   */
  async pair(): Promise<{ current: SavedRecord | null; candidates: { record: SavedRecord; problems: string[] }[]; partner: SavedRecord | null; report: RespiratoryReport | null }> {
    const current = this.s.density && this.s.volume ? toRecord(this.baseReport(), this.target.studyDate, this.target.seriesUid, new Date().toISOString()) : null;
    if (!current || !current.phase) return { current, candidates: [], partner: null, report: null };
    const records = (await this.previousRecords()).sort((a, b) => String(a.studyDate ?? "").localeCompare(String(b.studyDate ?? "")));
    const list = partnerCandidates(records, current);
    const partner = list.find((r) => r.seriesUid === this.s.partnerUid) ?? defaultPartner(records, current);
    return { current, candidates: list.map((record) => ({ record, problems: partnerProblems(current, record) })), partner, report: partner ? respiratoryReport(current, partner) : null };
  }

  /** 保存した記録（検査日の順）、今回の値、基準の記録（選んだもの。無ければ既定）。 */
  async history(): Promise<{ records: SavedRecord[]; current: SavedRecord | null; baseline: SavedRecord | null }> {
    const records = (await this.previousRecords()).sort((a, b) => String(a.studyDate ?? "").localeCompare(String(b.studyDate ?? "")));
    const current = this.s.density && this.s.volume ? toRecord(this.baseReport(), this.target.studyDate, this.target.seriesUid, new Date().toISOString()) : null;
    const others = records.filter((r) => r.seriesUid !== this.target.seriesUid);
    const chosen = others.find((r) => r.seriesUid === this.s.baselineUid && volumeAdjust(r, r) !== null) ?? null;
    return { records, current, baseline: chosen ?? (current ? defaultBaseline(others, current) : null) };
  }

  private baseReport(): Report {
    if (!this.s.density || !this.s.volume) throw new Refusal("not-measured");
    return {
      density: this.s.density,
      ...(this.s.phase ? { phase: this.s.phase } : {}),
      expOperator: this.s.expOperator,
      ...(this.s.norm ? { normalized: this.s.norm.report } : {}),
      provenance: {
        pluginVersion: PLUGIN_VERSION,
        method: this.s.method,
        methodDetail: this.s.methodDetail,
        visuallyConfirmed: this.s.confirmed,
        voxelMm: this.s.volume.spacing,
      },
      conditions: this.s.conditions,
      warnings: this.s.conditionsRead ? warnings(this.s.conditions) : [],
      tracheaAir: this.s.tracheaAir,
    };
  }

  private lowAttenuationMask(): Uint8Array {
    const v = this.s.volume!;
    const labels = this.s.labels!;
    const out = new Uint8Array(labels.length);
    const { hu, operator } = this.s.threshold;
    for (let p = 0; p < labels.length; p++) {
      const x = v.data[p]!;
      if (isLung(labels[p]!) && (x < hu || (operator === "<=" && x === hu))) out[p] = 1;
    }
    return out;
  }

  private present(): number[] {
    const seen = new Uint8Array(256);
    for (const v of this.s.labels!) seen[v] = 1;
    return Array.from({ length: 255 }, (_, i) => i + 1).filter((i) => seen[i]);
  }

  /** 肺（肺葉・気道）と低吸収域を、ビューアの Mask として出す（保存はしない）。 */
  async showMasks(): Promise<void> {
    const v = this.s.volume;
    if (!v || !this.s.labels) throw new Refusal("not-segmented");
    for (const id of this.s.shown) this.host.removeLabelVolume(id);
    this.s.shown = [];
    const grid = { dims: v.dims, ipp: v.ipp, sliceStep: v.sliceStep };
    const show = async (data: Uint8Array, table: { value: number; label: string; color: [number, number, number] }[], label: string) => {
      const r = await this.host.showLabelVolume(this.target.tileId, { grid, data, table, label });
      if (!r.ok) throw new Refusal("show-failed", r.error);
      this.s.shown.push(r.segmentationId);
    };
    await show(this.s.labels, this.present().map((value) => ({ value, label: LABEL_NAMES[value]!, color: LABEL_COLORS[value]! })), "lung");
    if (this.s.density) {
      const low = this.lowAttenuationMask();
      if (low.includes(1)) await show(low, [{ value: 1, label: "low attenuation", color: [255, 70, 70] }], "low attenuation");
    }
  }

  async saveSeg(kind: "lung" | "laa"): Promise<SegmentationResult> {
    const v = this.s.volume;
    if (!v || !this.s.labels) throw new Refusal("not-segmented");
    const text = `${kind === "lung" ? "lung" : `low attenuation ${this.s.threshold.operator} ${this.s.threshold.hu} HU`} (research)`;
    return this.host.saveSegmentation({
      reference: this.ref(),
      grid: { dims: v.dims, spacing: v.spacing, ipp: v.ipp, iop: v.iop, sliceStep: v.sliceStep },
      seriesDescription: text,
      labels:
        kind === "lung"
          ? { data: this.s.labels, table: this.present().map((value) => ({ value, label: LABEL_NAMES[value]!, color: LABEL_COLORS[value]!, description: this.s.methodDetail.slice(0, 64) })) }
          : { data: this.lowAttenuationMask(), table: [{ value: 1, label: "low attenuation area", color: [255, 70, 70] }] },
    });
  }

  async saveSr(input: ReportInput = {}): Promise<SrResult> {
    const r = await this.report();
    this.assertSameStudy();
    return this.host.saveStructuredReport(this.target.tileId, {
      studyInstanceUid: this.target.studyUid,
      seriesDescription: "Lung density (research)",
      documentTitle: "CT lung low-attenuation analysis (research use only)",
      observerName: input.author?.trim() || undefined,
      groups: srGroups(r, this.target.seriesUid),
      findings: srFindings(r, input.findings),
    });
  }

  /** 画像を PNG の data URL にする。画素が正方でない画像は、実寸の縦横比に直し、十字線と肺野の境界を引く。 */
  private planePng(img: PlaneImage, plane: Plane, pos: Position): string {
    const v = this.s.volume!;
    const src = document.createElement("canvas");
    src.width = img.width;
    src.height = img.height;
    const image = src.getContext("2d")!.createImageData(img.width, img.height);
    image.data.set(img.rgba);
    src.getContext("2d")!.putImageData(image, 0, 0);
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = Math.round(img.height * img.aspect);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    drawGuides(ctx, planeMap(v), plane, pos, this.s.density?.zones ?? null, 1, img.aspect, img.width, img.height);
    return canvas.toDataURL("image/png");
  }

  /** いまの位置を通る Ax・Cor・Sag を、LAA と Gas Fraction のフュージョンで描く（PDF 用）。 */
  private planeImages(): NonNullable<ReportDocument["planeImages"]> {
    const v = this.s.volume!;
    const labels = this.s.labels!;
    const pos = this.s.position ?? lungRichestPosition(labels, v);
    const out: NonNullable<ReportDocument["planeImages"]> = { laa: {}, gas: {} };
    for (const kind of ["laa", "gas"] as const) {
      for (const plane of ["ax", "cor", "sag"] as const) {
        const index = plane === "ax" ? pos.k : plane === "cor" ? pos.j : pos.i;
        out[kind]![plane] = this.planePng(renderPlane(v.data, labels, v, plane, index, kind === "laa" ? this.s.threshold : null, kind, 0.6), plane, pos);
      }
    }
    return out;
  }

  /** 患者・検査の情報を載せた印刷用の PDF。患者の情報はここで読み、状態に残さない。 */
  private async renderReport(t: Tr, input: ReportInput): Promise<Uint8Array> {
    const report = await this.report();
    this.assertSameStudy();
    if (!this.target.sopInstanceUid) throw new Refusal("tags-unavailable");
    const html = reportHtml(t, {
      report,
      patient: parsePatient(await this.tags()),
      flags: this.s.flags,
      planeImages: this.planeImages(),
      findings: input.findings ?? "",
      author: input.author ?? "",
      createdAt: new Date().toLocaleString("sv-SE"),
    });
    const pdf = await this.host.renderPdf({ html, pageSize: "A4" });
    if (!pdf.ok) throw new Refusal(pdf.error === "desktop-only" ? "desktop-only" : "pdf-failed", pdf.error);
    return pdf.bytes;
  }

  async savePdf(t: Tr, input: ReportInput): Promise<SaveFileResult> {
    const bytes = await this.renderReport(t, input);
    return this.host.file.saveAs({ defaultName: "lung-density-report.pdf", bytes, filters: [{ name: "PDF", extensions: ["pdf"] }] });
  }

  /** 本体に Encapsulated PDF の保存の口があるか。 */
  canSaveDicomPdf(): boolean {
    return typeof this.host.saveEncapsulatedPdf === "function";
  }

  async saveDicomPdf(t: Tr, input: ReportInput): Promise<SrResult> {
    if (!this.canSaveDicomPdf()) throw new Refusal("no-dicom-pdf");
    const pdf = await this.renderReport(t, input);
    this.assertSameStudy();
    return this.host.saveEncapsulatedPdf(this.target.tileId, {
      studyInstanceUid: this.target.studyUid,
      pdf,
      documentTitle: "CT lung low-attenuation analysis report (research use only)",
      seriesDescription: "Lung density report",
    });
  }

  async saveCsv(): Promise<SaveFileResult> {
    const text = toCsv(await this.report());
    return this.host.file.saveAs({ defaultName: "lung-density.csv", bytes: new TextEncoder().encode(text), filters: [{ name: "CSV", extensions: ["csv"] }] });
  }

  /** 説明用の画像（フュージョン）: 同じ位置を通る Ax・Cor・Sag を横に並べる。患者の情報は入れない。 */
  async renderFusionFigure(t: Tr, mode: ViewMode, alpha: number, pos: Position): Promise<HTMLCanvasElement> {
    const v = this.s.volume;
    const labels = this.s.labels;
    if (!v || !labels || !this.s.density) throw new Refusal("not-measured");
    const m = planeMap(v);
    const cell = 512;
    const label = 22;
    const th = this.s.threshold;
    const planes = ["ax", "cor", "sag"] as const;
    const tiles = planes.map((plane) => {
      const index = plane === "ax" ? pos.k : plane === "cor" ? pos.j : pos.i;
      const img = renderPlane(v.data, labels, v, plane, index, th, mode, alpha);
      const scale = cell / img.width;
      return { plane, img, dh: Math.round(img.height * img.aspect * scale), scale };
    });
    const rowH = Math.max(...tiles.map((x) => x.dh));
    const canvas = document.createElement("canvas");
    canvas.width = cell * 3;
    canvas.height = rowH + 70;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const captions: Record<Plane, string> = { ax: `Ax ${pos.k + 1} / ${v.dims[2]}`, cor: t("Cor（冠状断）", "Cor (coronal)"), sag: t("Sag（矢状断）", "Sag (sagittal)") };
    tiles.forEach((x, n) => {
      const raw = document.createElement("canvas");
      raw.width = x.img.width;
      raw.height = x.img.height;
      const image = raw.getContext("2d")!.createImageData(x.img.width, x.img.height);
      image.data.set(x.img.rgba);
      raw.getContext("2d")!.putImageData(image, 0, 0);
      // 1 枚ずつ別のキャンバスに描いて、十字線と境界線を引いてから並べる
      const one = document.createElement("canvas");
      one.width = cell;
      one.height = x.dh;
      const c1 = one.getContext("2d")!;
      c1.drawImage(raw, 0, 0, cell, x.dh);
      drawGuides(c1, m, x.plane, pos, this.s.density?.zones ?? null, x.scale, x.img.aspect * x.scale, x.img.width, x.img.height);
      ctx.drawImage(one, n * cell, 0);
      ctx.fillStyle = "#fff";
      ctx.font = `${label - 4}px sans-serif`;
      ctx.fillText(captions[x.plane], n * cell + 6, label - 6);
    });
    const modeName: Record<string, [string, string]> = {
      plain: ["原画", "Original"], laa: [`低吸収域（${th.operator} ${th.hu} HU）`, `LAA (${th.operator} ${th.hu} HU)`],
      fusion: ["密度フュージョン（−1000〜−700 HU）", "Density fusion (-1000 to -700 HU)"], gas: ["Gas Fraction（1.00〜0.70、単位なし）", "Gas Fraction (1.00 to 0.70, unitless)"],
      outline: ["肺の輪郭", "Lung outline"],
    };
    const y = canvas.height - 50;
    ctx.fillStyle = "#fff";
    ctx.font = `${label - 2}px sans-serif`;
    ctx.fillText(t(...modeName[mode]!), 8, y);
    if (mode === "fusion" || mode === "gas") {
      // 左から右へ: 密度フュージョンは −1000 → −700 HU、Gas Fraction は 1.00 → 0.70
      const list = mode === "fusion" ? FUSION_STOPS : [...GAS_STOPS].reverse();
      const first = list[0]![0];
      const span = list[list.length - 1]![0] - first;
      const stops = list.map(([x, c]) => [(x - first) / span, c] as const);
      const grad = ctx.createLinearGradient(8, 0, 308, 0);
      for (const [pos2, c] of stops) grad.addColorStop(pos2, `rgb(${c.map(Math.round).join(",")})`);
      ctx.fillStyle = grad;
      ctx.fillRect(8, y + 8, 300, 10);
    }
    ctx.fillStyle = "#fff";
    ctx.fillText(t("研究用。診断には使いません。水色の線は 3 面の交わる位置、点線は肺野（上・中・下）の境界です。", "Research use only. Cyan lines mark where the three planes meet; dotted lines are the zone (upper / middle / lower) boundaries."), 8, canvas.height - 8);
    return canvas;
  }

  async saveFusionFigure(t: Tr, mode: ViewMode, alpha: number, pos: Position): Promise<SaveFileResult> {
    const canvas = await this.renderFusionFigure(t, mode, alpha, pos);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Refusal("png-failed");
    return this.host.file.saveAs({ defaultName: "lung-density-fusion.png", bytes: new Uint8Array(await blob.arrayBuffer()), filters: [{ name: "PNG", extensions: ["png"] }] });
  }

  private vrCache: { labels: Uint8Array; key: string; vol: Vr3d | null } | null = null;

  /** VR 用の粗い格子（抽出かしきい値が変わったときだけ作り直す）。肺が無ければ null。 */
  vr3d(): Vr3d | null {
    const v = this.s.volume;
    if (!v || !this.s.labels) throw new Refusal("not-segmented");
    const key = `${this.s.threshold.operator}${this.s.threshold.hu}`;
    if (this.vrCache && this.vrCache.labels === this.s.labels && this.vrCache.key === key) return this.vrCache.vol;
    const vol = buildVr3d(v.data, this.s.labels, { dims: v.dims, indexToWorld: v.indexToWorld }, this.s.threshold);
    this.vrCache = { labels: this.s.labels, key, vol };
    return vol;
  }

  async previousRecords(): Promise<SavedRecord[]> {
    return parseRecords((await this.host.loadStore(this.target.patientKey)).json);
  }

  async saveRecord(): Promise<void> {
    const doc = await this.host.loadStore(this.target.patientKey);
    const record = toRecord(this.baseReport(), this.target.studyDate, this.target.seriesUid, new Date().toISOString());
    const records = upsertRecord(parseRecords(doc.json), record);
    const r = await this.host.saveStore(JSON.stringify({ records }), { patientKey: this.target.patientKey, version: doc.version });
    if (!r.ok) throw new Refusal(r.conflict ? "store-conflict" : "store-failed", r.message);
  }

  async currentRecord(): Promise<SavedRecord> {
    return toRecord(this.baseReport(), this.target.studyDate, this.target.seriesUid, new Date().toISOString());
  }
}

const states = new Map<string, SeriesState>();

export function sessionFor(host: Viewer2DPluginHost, target: ViewerTarget): Session {
  let state = states.get(target.seriesUid);
  if (!state) states.set(target.seriesUid, (state = new SeriesState()));
  return new Session(host, target, state);
}

export function forgetStates(): void {
  states.clear();
}
