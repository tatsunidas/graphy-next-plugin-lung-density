import { handle, type Task, transferables } from "./handle";

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Task>) => void) | null;
  postMessage: (m: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = (e) => {
  try {
    const result = handle(e.data, (fraction, stage) => scope.postMessage({ kind: "progress", fraction, stage }));
    scope.postMessage({ kind: "result", result }, transferables(result));
  } catch (err) {
    scope.postMessage({ kind: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
