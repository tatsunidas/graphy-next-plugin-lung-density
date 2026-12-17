import type { PluginHost, Viewer2DPluginHost } from "../graphy-plugin";
import { openPanel } from "./ui/panel";
import { translator } from "./ui/text";

export { aiTools } from "./ai/tools";

export function activate(host: PluginHost): void {
  const h = host as Viewer2DPluginHost;
  const t = translator(h.locale);
  const target = h.getTargets?.().find((x) => x.kind === "image");
  if (!target) {
    h.notify(t("肺野の低吸収域: CT の画像のタイルを選んでから開いてください。", "Lung density: select a CT image tile first."));
    return;
  }
  if (typeof h.loadSegmentMask !== "function" || typeof h.listSegments !== "function") {
    h.notify(t("肺野の低吸収域: この GRAPHY-Next では使えません。本体を 0.6.8 以降に更新してください。", "Lung density: requires GRAPHY-Next 0.6.8 or later."));
    return;
  }
  const win = h.openWindow({ title: t("肺野の低吸収域（研究用）", "Lung low-attenuation (research)"), width: 1280, height: 900 });
  openPanel(h, target, win);
}
