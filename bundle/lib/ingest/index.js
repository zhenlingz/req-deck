// Browser entry point for local file parsing. Nothing here calls the network
// except loading our own vendored pdf.js files (same origin).
import { extOf } from "../files.js";
import { buildDocument } from "./sections.js";
import { decodeText, parseMarkdown, parsePlainText } from "./text.js";
import { parseDocx } from "./docx.js";
import { parsePdf } from "./pdf.js";

const PDFJS_URL = new URL("../../vendor/pdfjs/pdf.min.mjs", import.meta.url).href;
const PDF_WORKER_URL = new URL("../../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
const CMAP_URL = new URL("../../vendor/pdfjs/cmaps/", import.meta.url).href;

let pdfjsPromise = null;
function loadPdfjs() {
  pdfjsPromise ??= import(PDFJS_URL).then((mod) => {
    mod.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL;
    return mod;
  });
  return pdfjsPromise;
}

/**
 * Parse one picked File into a section tree.
 * @param {File} file
 * @param {string} fileId
 * @returns {Promise<{ title, sections, stats, warnings }>}
 */
export async function ingestFile(file, fileId) {
  const ext = extOf(file.name);
  const buf = await file.arrayBuffer();
  let blocks;
  let warnings = [];

  if (ext === "docx") {
    if (typeof globalThis.JSZip !== "function") throw new Error("解析组件未加载，请刷新窗口后重试");
    ({ blocks, warnings } = await parseDocx(buf, { JSZip: globalThis.JSZip, DOMParser: globalThis.DOMParser }));
  } else if (ext === "pdf") {
    let pdfjs;
    try {
      pdfjs = await loadPdfjs();
    } catch (err) {
      pdfjsPromise = null;
      console.error("[req-deck] pdf.js failed to load", err);
      throw new Error("PDF 解析组件加载失败，请刷新窗口后重试");
    }
    ({ blocks, warnings } = await parsePdf(buf, pdfjs, { cMapUrl: CMAP_URL }));
  } else if (ext === "md" || ext === "txt") {
    const { text } = decodeText(buf);
    blocks = ext === "md" ? parseMarkdown(text) : parsePlainText(text);
  } else {
    throw new Error("暂不支持该格式");
  }

  if (!blocks.length) throw new Error("没有读到任何文字内容");
  return buildDocument(blocks, { fileId, fileName: file.name, warnings });
}
