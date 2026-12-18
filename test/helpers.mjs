// Node-side wiring for the browser parsers: JSZip and xmldom stand in for the
// browser's global JSZip and DOMParser; pdf.js runs without a worker.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { parseDocx } from "../bundle/lib/ingest/docx.js";
import { parsePdf } from "../bundle/lib/ingest/pdf.js";
import { decodeText, parseMarkdown, parsePlainText } from "../bundle/lib/ingest/text.js";
import { buildDocument, flattenSections } from "../bundle/lib/ingest/sections.js";

export const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const CMAP_URL = fileURLToPath(new URL("../node_modules/pdfjs-dist/cmaps/", import.meta.url));

export async function parseFile(path, fileName = path.split("/").pop()) {
  const bytes = readFileSync(path);
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const ext = fileName.split(".").pop().toLowerCase();
  let blocks, warnings = [];
  if (ext === "docx") ({ blocks, warnings } = await parseDocx(buf, { JSZip, DOMParser }));
  else if (ext === "pdf") ({ blocks, warnings } = await parsePdf(buf, pdfjs, { cMapUrl: CMAP_URL }));
  else {
    const { text } = decodeText(buf);
    blocks = ext === "md" ? parseMarkdown(text) : parsePlainText(text);
  }
  return { blocks, doc: buildDocument(blocks, { fileId: "f", fileName, warnings }) };
}

/** Compact outline for assertions: "  1.1 现状问题 [12]" */
export function outline(doc) {
  return flattenSections(doc.sections).map((s) => `${"  ".repeat(s.depth - 1)}${s.title}${s.noise ? " (noise)" : ""}`);
}
export { flattenSections };
