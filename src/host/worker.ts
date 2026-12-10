/**
 * 重い計算を Worker で走らせる。ui.js に埋め込んだコードを Blob URL から起動する。
 * 中止すると Worker ごと捨てるので、渡した配列は戻らない（呼び出し側は読み直す）。
 */
import { handle, type Task, type TaskResult, transferables } from "../worker/handle";

declare const __WORKER_SOURCE__: string | undefined;

export interface Running {
  result: Promise<TaskResult>;
  cancel: () => void;
}

export class Cancelled extends Error {
  constructor() {
    super("cancelled");
  }
}

export function runTask(task: Task, onProgress: (f: number, stage: string) => void): Running {
  const source = typeof __WORKER_SOURCE__ === "string" ? __WORKER_SOURCE__ : null;
  if (!source) {
    // テスト環境（Worker をビルドしない）
    return { result: Promise.resolve().then(() => handle(task, onProgress)), cancel: () => {} };
  }
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const worker = new Worker(url);
  let reject: (e: Error) => void = () => {};
  const done = () => {
    worker.terminate();
    URL.revokeObjectURL(url);
  };
  const result = new Promise<TaskResult>((resolve, fail) => {
    reject = fail;
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.kind === "progress") onProgress(m.fraction, m.stage);
      else {
        done();
        if (m.kind === "result") resolve(m.result);
        else fail(new Error(m.message));
      }
    };
    worker.onerror = (e) => {
      done();
      fail(new Error(`worker: ${e.message || "起動できません"}`));
    };
    worker.postMessage(task, transferables(task));
  });
  return {
    result,
    cancel: () => {
      done();
      reject(new Cancelled());
    },
  };
}
