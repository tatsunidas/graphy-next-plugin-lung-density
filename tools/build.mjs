/**
 * ui.js を 1 ファイルにまとめる。GRAPHY-Next は plugin.json と ui.js だけを配るので、
 * Web Worker のコードは先に 1 本にまとめ、文字列として ui.js に埋め込む（実行時に Blob URL から起動する）。
 */
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync("plugin.json", "utf8"));
const common = { bundle: true, target: "es2022", platform: "browser", write: false, minify: false, legalComments: "inline" };

const worker = await build({ ...common, entryPoints: ["src/worker/densityWorker.ts"], format: "iife" });

const ui = await build({
  ...common,
  entryPoints: ["src/ui.ts"],
  format: "esm",
  splitting: false,
  define: {
    __PLUGIN_VERSION__: JSON.stringify(manifest.version),
    __WORKER_SOURCE__: JSON.stringify(worker.outputFiles[0].text),
  },
  banner: {
    js:
      `/* ${manifest.id} v${manifest.version} — CT lung density for GRAPHY-Next (MIT)\n` +
      ` * ${manifest.homepage}\n` +
      ` * 研究・教育用。診断機器ではない。 Research use only.\n` +
      ` * tools/build.mjs が src/ から生成する。直接編集しないこと。 */`,
  },
});

writeFileSync("ui.js", ui.outputFiles[0].text);
console.log(`ui.js ${(ui.outputFiles[0].contents.byteLength / 1024).toFixed(1)} KB`);
