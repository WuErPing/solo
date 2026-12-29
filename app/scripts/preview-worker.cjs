// Build the offline renderer from the same sources that unit tests exercise.
// The generated module is a string, so Metro never evaluates MathJax in Hermes.
const path = require("node:path");
const fs = require("node:fs");
const { buildSync } = require("esbuild");

function buildPreviewWorker() {
  const { outputFiles } = buildSync({
    absWorkingDir: path.resolve(__dirname, ".."),
    entryPoints: ["src/components/preview-worker.ts"],
    alias: { "#default-font/svg/default.js": "@mathjax/mathjax-tex-font/js/svg/default.js" },
    bundle: true,
    platform: "browser",
    target: "es2020",
    minify: true,
    globalName: "SoloRenderer",
    write: false,
  });
  return outputFiles[0].text;
}

function preparePreviewWorker() {
  const target = path.resolve(__dirname, "../.generated/preview-worker.js");
  const source = "module.exports = " + JSON.stringify(buildPreviewWorker()) + ";\n";
  if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === source) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = target + "." + process.pid;
  fs.writeFileSync(temp, source);
  fs.renameSync(temp, target);
}

module.exports = { buildPreviewWorker, preparePreviewWorker };
