/** DOM を組む小道具。背景と文字の色は必ず組で指定する（本体の配色に依存させない）。 */
export const COLORS = { bg: "#11161d", panel: "#1b232d", text: "#e8eef4", muted: "#a9b7c6", line: "#3a4756", accent: "#4ea1ff", warn: "#ffd479", error: "#ff9b9b" };

export type Props = Record<string, unknown> & { testid?: string; style?: string };

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Node | string | null)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === "testid") e.dataset.testid = String(v);
    else if (k === "style") e.style.cssText += String(v);
    else (e as unknown as Record<string, unknown>)[k] = v;
  }
  for (const c of children) if (c !== null) e.append(c);
  return e;
}

const control = `background:${COLORS.panel};color:${COLORS.text};border:1px solid ${COLORS.line};border-radius:4px;padding:4px 8px;font:inherit`;

export const button = (label: string, testid: string, onClick: () => void): HTMLButtonElement =>
  el("button", { type: "button", testid, textContent: label, style: `${control};cursor:pointer`, onclick: onClick });

export const input = (props: Props): HTMLInputElement => el("input", { ...props, style: `${control};${props.style ?? ""}` });

export function select(testid: string, options: [string, string][], value: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = el("select", { testid, style: control }, ...options.map(([v, label]) => el("option", { value: v, textContent: label })));
  s.value = value;
  s.onchange = () => onChange(s.value);
  return s;
}

export function table(testid: string, head: string[], rows: string[][]): HTMLTableElement {
  const cell = `border:1px solid ${COLORS.line};padding:2px 8px`;
  return el(
    "table",
    { testid, style: "border-collapse:collapse;font-size:12px" },
    el("tr", {}, ...head.map((h) => el("th", { textContent: h, style: `${cell};text-align:left;color:${COLORS.muted}` }))),
    ...rows.map((r) => el("tr", {}, ...r.map((v, i) => el("td", { textContent: v, style: `${cell}${i ? ";text-align:right" : ""}` })))),
  );
}

export const row = (...children: (Node | string | null)[]): HTMLDivElement =>
  el("div", { style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap" }, ...children);

export const note = (text: string, color = COLORS.muted, testid?: string): HTMLDivElement =>
  el("div", { testid, textContent: text, style: `color:${color};font-size:12px;line-height:1.5` });
