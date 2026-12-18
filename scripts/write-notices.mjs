// Writes bundle/vendor/THIRD_PARTY_NOTICES.txt from the licenses of vendored packages.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const packages = [
  { name: "pptxgenjs", files: ["LICENSE"], note: "bundle/vendor/pptxgen.bundle.js (includes JSZip, MIT OR GPL-3.0-or-later — used under MIT)" },
  { name: "jszip", files: ["LICENSE.markdown", "LICENSE"], note: "bundled inside pptxgen.bundle.js" },
  { name: "pdfjs-dist", files: ["LICENSE"], note: "bundle/vendor/pdfjs/ (pdf.min.mjs, pdf.worker.min.mjs, cmaps/)" },
];

let out = "Third-party software bundled with 需求汇报 PPT 助手\n\n";
for (const pkg of packages) {
  const meta = JSON.parse(readFileSync(`node_modules/${pkg.name}/package.json`, "utf8"));
  const file = pkg.files.map((f) => `node_modules/${pkg.name}/${f}`).find(existsSync);
  out += `${"=".repeat(72)}\n${pkg.name} ${meta.version} — ${meta.license}\n${pkg.note}\n${"=".repeat(72)}\n\n`;
  out += file ? readFileSync(file, "utf8").trim() + "\n\n" : "(license text not found in package)\n\n";
}
writeFileSync("bundle/vendor/THIRD_PARTY_NOTICES.txt", out);
console.log("wrote bundle/vendor/THIRD_PARTY_NOTICES.txt");
