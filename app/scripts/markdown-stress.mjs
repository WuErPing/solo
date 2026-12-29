// Usage: node app/scripts/markdown-stress.mjs output/preview-test
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const directory = process.argv[2];
if (!directory) throw new Error("Choose an empty fixture directory");
await mkdir(directory, { recursive: true });
const save = (name, contents) => writeFile(join(directory, name), contents, { flag: "wx" });
const dots = Array.from({ length: 5000 }, (_, i) => {
  const x = (i % 100) * 8 + 4;
  const y = Math.floor(i / 100) * 8 + 4;
  const color = y < 190 + Math.sin(x / 77) * 98 ? "#008874" : "#6866d6";
  return '<circle cx="' + x + '" cy="' + y + '" r="3" fill="' + color + '"/>';
});
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="800" viewBox="0 0 800 400">';
await save("dots.svg", svg + dots.join("") + "</svg>");
await save("simple.svg", svg + '<rect width="800" height="400" fill="#addfea"/>' +
  '<circle cx="400" cy="200" r="140" fill="#395ee0"/></svg>');

for (const count of [100, 500, 1000]) {
  const rows = Array.from({ length: count }, (_, index) => {
    const i = index + 1;
    return "$$ \\frac{x_{" + i + "}}{" + count + "} + \\sum_{k=1}^{" + i + "} k^2 $$";
  });
  await save("math-" + count + ".md", ["# Solo · " + count, "Start", ...rows, "End " + count].join("\n\n"));
}

await save("figures.md", [
  "# Solo · Figures",
  "Inline $x^2+y^2=z^2$ and invalid $\\frac{$.",
  "$$ \\frac{a}{b} + \\int_0^1 x^2 \\,dx $$",
  "$$ " + Array.from({ length: 22 }, (_, i) => "x_{" + i + "}").join("+") + " $$",
  "![5000 dots](dots.svg)",
  "![Simple](simple.svg)",
  "```mermaid\nflowchart LR\nA[Preview] --> B[OK]\n```",
  "End figures",
].join("\n\n"));
