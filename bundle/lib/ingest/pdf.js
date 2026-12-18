// PDF parser on pdf.js (injected). Text only — no rendering, no OCR.
//
// pdf.js gives positioned text runs; we rebuild lines, drop running headers,
// footers and page numbers, then find headings from the PDF outline
// (bookmarks) when it has one, else from font size and numbering.
import { PAGE_NUMBER_LINE, TOC_LINE, joinLines, levelAssigner, normalizeCjk, numberedHeading, tidyBlocks } from "./common.js";

export const MAX_PAGES = 150;

/**
 * @param {ArrayBuffer} buf
 * @param {any} pdfjs  the pdf.js module (GlobalWorkerOptions already set in the browser)
 * @param {{ cMapUrl?: string }} opts
 */
export async function parsePdf(buf, pdfjs, { cMapUrl } = {}) {
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    cMapUrl,
    cMapPacked: true,
    useWasm: false, // CSP has no 'wasm-unsafe-eval'; wasm only speeds up image decoding
    useSystemFonts: false,
    disableFontFace: true,
    isOffscreenCanvasSupported: false,
    stopAtErrors: false,
    verbosity: 0,
  });

  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    if (err?.name === "PasswordException") throw new Error("PDF 已加密，请先去掉密码再上传");
    throw new Error("无法打开：不是有效的 PDF 文件");
  }

  try {
    const warnings = [];
    const total = pdf.numPages;
    const count = Math.min(total, MAX_PAGES);
    if (total > MAX_PAGES) warnings.push(`PDF 共 ${total} 页，仅解析前 ${MAX_PAGES} 页`);

    const pages = [];
    for (let n = 1; n <= count; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      pages.push(itemsToLines(content.items, n));
      page.cleanup();
    }

    let outline = null;
    try {
      outline = flattenOutline(await pdf.getOutline());
    } catch { /* no bookmarks */ }

    const chars = pages.flat().reduce((sum, l) => sum + l.text.length, 0);
    if (chars < 20 * count) {
      throw new Error("未识别到文字：可能是扫描件或图片 PDF（暂不支持 OCR）");
    }
    return { blocks: linesToBlocks(pages, outline), warnings };
  } finally {
    await task.destroy();
  }
}

/** pdf.js outline tree → [{ title, depth }] in reading order. */
export function flattenOutline(items, depth = 1, out = []) {
  for (const it of items || []) {
    if (it?.title?.trim()) out.push({ title: it.title.trim(), depth });
    flattenOutline(it.items, depth + 1, out);
  }
  return out;
}

/**
 * Group text runs into lines.
 * @returns {{ text, size, x, y, right, page }[]} top-to-bottom
 */
export function itemsToLines(items, page) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (typeof it.str !== "string") continue; // marked-content markers
    const [a, b, , d, x, y] = it.transform;
    const size = Math.round(Math.hypot(b, d) * 10) / 10 || Math.round(Math.hypot(a, b) * 10) / 10 || 0;
    if (it.str.trim()) {
      const sameLine = cur && Math.abs(y - cur.y) <= Math.max(size, cur.size) * 0.5 && x >= cur.x - 1;
      if (!sameLine) {
        cur = { text: "", size, x, y, right: x, page, chars: 0, sizeChars: new Map() };
        lines.push(cur);
      }
      const gap = x - cur.right;
      const last = cur.text[cur.text.length - 1];
      if (cur.text && gap > size * 0.25 && last !== " " && !/^\s/.test(it.str)) {
        // a wide gap (table columns) or a gap after numbering ("3." + "里程碑") stays a space, even between CJK
        cur.text = gap > size * 1.0 || /[\d.．、:：]$/.test(cur.text) ? `${cur.text} ${it.str}` : joinLines(cur.text, it.str);
      }
      else cur.text += it.str;
      cur.right = Math.max(cur.right, x + (it.width || 0));
      cur.sizeChars.set(size, (cur.sizeChars.get(size) || 0) + it.str.length);
    }
    if (it.hasEOL) cur = null;
  }
  return lines
    .map((l) => ({
      text: normalizeCjk(l.text).replace(/\s+/g, " ").trim(),
      size: [...l.sizeChars.entries()].sort((p, q) => q[1] - p[1])[0][0], // dominant size
      x: l.x,
      y: l.y,
      right: l.right,
      page: l.page,
    }))
    .filter((l) => l.text);
}

const norm = (s) => s.replace(/\s+/g, "").replace(/\d+/g, "#").toLowerCase();
const squash = (s) => s.replace(/\s+/g, "").toLowerCase();

/** Lines repeated at the top/bottom of most pages (running headers/footers). */
function runningLines(pages) {
  if (pages.length < 3) return new Set();
  const counts = new Map();
  for (const lines of pages) {
    const sorted = [...lines].sort((p, q) => q.y - p.y);
    const edge = new Set([...sorted.slice(0, 2), ...sorted.slice(-2)].map((l) => norm(l.text)));
    edge.forEach((k) => counts.set(k, (counts.get(k) || 0) + 1));
  }
  const min = Math.max(3, Math.ceil(pages.length * 0.5));
  return new Set([...counts].filter(([, c]) => c >= min).map(([k]) => k));
}

/** Most common text size, weighted by characters (the body size). */
function bodySize(lines) {
  const weight = new Map();
  for (const l of lines) {
    const k = Math.round(l.size * 2) / 2;
    weight.set(k, (weight.get(k) || 0) + l.text.length);
  }
  return [...weight].sort((p, q) => q[1] - p[1])[0]?.[0] || 10;
}

const BULLET = /^(?:[•·●○■□◆◇▪▶►\-–*]|[（(]\d{1,2}[）)]|\d{1,2}[)）]|\d{1,2}\s*[.．、](?![\d.．])|[①-⑳])\s*/;
const SENTENCE_END = /[。！？!?；;：:]$/;

/**
 * @param {ReturnType<typeof itemsToLines>[]} pages
 * @param {{ title: string, depth: number }[] | null} outline
 */
export function linesToBlocks(pages, outline) {
  const running = runningLines(pages);
  const lines = pages.flat().filter((l) => !running.has(norm(l.text)) && !PAGE_NUMBER_LINE.test(l.text) && !TOC_LINE.test(l.text));
  if (!lines.length) return [];

  const body = bodySize(lines);
  const level = levelAssigner();
  const rightEdge = percentile(lines.filter((l) => Math.abs(l.size - body) < 0.6).map((l) => l.right), 0.9);

  // Outline mode: trust the author's bookmarks when most of them can be found.
  const outlineByText = new Map((outline || []).map((o) => [squash(o.title), o.depth]));
  const outlineHits = outline?.length >= 2 ? lines.filter((l) => outlineByText.has(squash(l.text))).length : 0;
  const useOutline = outlineHits >= Math.max(2, (outline?.length || 0) * 0.5);

  // Title: the biggest line on page 1, clearly above body size.
  const firstPage = lines.filter((l) => l.page === lines[0].page);
  const biggest = firstPage.reduce((m, l) => (l.size > m.size ? l : m), firstPage[0]);
  const titleLine = biggest.size >= body * 1.4 && biggest.text.length <= 60 ? biggest : null;

  // Heading sizes rank by size (bigger = higher level), whatever order they
  // first appear in; numbered body-size headings nest below the smallest one.
  const isBig = (l) => l !== titleLine && l.size >= body * 1.15 && l.text.length <= 60 && !SENTENCE_END.test(l.text);
  const sizeRanks = [...new Set(lines.filter(isBig).map((l) => Math.round(l.size)))].sort((x, y) => y - x).slice(0, 4);
  const sizeLevel = (l) => {
    const r = sizeRanks.indexOf(Math.round(l.size));
    return r >= 0 ? r + 1 : sizeRanks.length;
  };
  const NUM1 = /^\d{1,2}\s*[、.．](?![\d.．])/;

  const blocks = [];
  let para = null; // { block, last }
  const flush = () => {
    if (para) blocks.push(para.block);
    para = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prev = lines[i - 1];

    if (line === titleLine) {
      flush();
      let text = line.text;
      while (lines[i + 1] && lines[i + 1].page === line.page && Math.abs(lines[i + 1].size - line.size) < 0.3) text = joinLines(text, lines[++i].text);
      blocks.push({ type: "title", text });
      continue;
    }

    let headingLevel = 0;
    if (useOutline) {
      const depth = outlineByText.get(squash(line.text));
      if (depth) headingLevel = depth;
    } else {
      const numbered = numberedHeading(line.text);
      const standalone = !para || SENTENCE_END.test(para.last.text) || para.last.right < rightEdge * 0.85;
      // "1. xxx" lines next to each other are an ordered list, not headings
      const inRun = numbered?.kind === "num-1" && [lines[i - 1], lines[i + 1]].some((l) => l && l.page === line.page && Math.abs(l.size - line.size) < 0.5 && NUM1.test(l.text));
      if (isBig(line)) headingLevel = sizeLevel(line);
      else if (numbered && !inRun && line.size >= body * 0.95 && standalone) headingLevel = Math.min(6, sizeRanks.length + level(numbered.kind));
    }
    if (headingLevel) {
      flush();
      let text = line.text;
      // a heading wrapped onto a second line of the same size
      while (!useOutline && lines[i + 1] && lines[i + 1].page === line.page && Math.abs(lines[i + 1].size - line.size) < 0.3 && line.size >= body * 1.15 && !numberedHeading(lines[i + 1].text) && line.y - lines[i + 1].y < line.size * 1.8) {
        text = joinLines(text, lines[++i].text);
      }
      blocks.push({ type: "heading", level: headingLevel, text });
      continue;
    }

    if (BULLET.test(line.text)) {
      flush();
      para = { block: { type: "list", items: [line.text.replace(BULLET, "")] }, last: line };
      continue;
    }

    const continues =
      para &&
      prev === para.last &&
      line.page === prev.page &&
      prev.y - line.y < Math.max(line.size, prev.size) * 1.9 &&
      Math.abs(line.size - prev.size) < 1 &&
      prev.right >= rightEdge * 0.85; // a short line ends its paragraph (or list item)
    const crossesPage = para && prev === para.last && line.page === prev.page + 1 && !SENTENCE_END.test(prev.text) && prev.right >= rightEdge * 0.85 && Math.abs(line.size - prev.size) < 1;

    if (continues || crossesPage) {
      const blk = para.block;
      if (blk.type === "list") blk.items[blk.items.length - 1] = joinLines(blk.items[blk.items.length - 1], line.text);
      else blk.text = joinLines(blk.text, line.text);
      para.last = line;
    } else {
      flush();
      para = { block: { type: "para", text: line.text }, last: line };
    }
  }
  flush();
  return tidyBlocks(blocks);
}

function percentile(values, p) {
  if (!values.length) return Infinity;
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}
