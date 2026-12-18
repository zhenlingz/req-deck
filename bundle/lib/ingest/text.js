// Markdown and plain-text parsers, plus charset detection for .txt/.md bytes.
import { TOC_LINE, joinLines, levelAssigner, numberedHeading, tidyBlocks } from "./common.js";

/**
 * Decode text bytes: honour a BOM, try strict UTF-8, fall back to GB18030
 * (common for Chinese .txt saved on Windows).
 * @param {ArrayBuffer|Uint8Array} buf
 * @returns {{ text: string, encoding: string }}
 */
export function decodeText(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8" };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    return { text: new TextDecoder("gb18030").decode(bytes), encoding: "gb18030" };
  }
}

const BULLET = /^\s*(?:[-*+•·●○■□◆◇▪▶►]|\d{1,2}[.)）]|[（(]\d{1,2}[）)]|[①-⑳])\s*/;

/** Strip inline Markdown: images, links, emphasis, code ticks, HTML tags. */
function inlineMd(s) {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^*])\*(?!\s)([^*]+)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!|])/g, "$1");
}

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const splitRow = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => inlineMd(c.trim()));

export function parseMarkdown(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let para = "";
  let listItem = null; // current list block (continuation lines append to the last item)
  const flush = () => {
    if (para) blocks.push({ type: "para", text: para });
    para = "";
    listItem = null;
  };

  let i = 0;
  if (lines[0] && /^---\s*$/.test(lines[0])) { // YAML front matter
    const end = lines.findIndex((l, j) => j > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) i = end + 1;
  }

  for (; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1] ?? "";

    if (/^\s*(```|~~~)/.test(line)) { // fenced code: keep as one paragraph
      flush();
      const fence = line.trim().slice(0, 3);
      const body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) body.push(lines[i]);
      if (body.join("").trim()) blocks.push({ type: "para", text: body.join("\n") });
      continue;
    }
    if (/^\s*<!--/.test(line)) { // HTML comment
      while (i < lines.length && !lines[i].includes("-->")) i++;
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    if (TOC_LINE.test(line.trim())) continue;

    const atx = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (atx) {
      flush();
      blocks.push({ type: "heading", level: atx[1].length, text: inlineMd(atx[2]) });
      continue;
    }
    if (!listItem && para === "" && /^\s{0,3}(=+|-+)\s*$/.test(next) && !BULLET.test(line)) { // setext
      flush();
      blocks.push({ type: "heading", level: next.trim()[0] === "=" ? 1 : 2, text: inlineMd(line.trim()) });
      i++;
      continue;
    }
    if (line.includes("|") && TABLE_RULE.test(next)) {
      flush();
      const rows = [splitRow(line)];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(splitRow(lines[i]));
      i--;
      blocks.push({ type: "table", rows });
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); continue; } // horizontal rule

    const content = inlineMd(line.replace(/^\s*>\s?/, ""));
    const bullet = /^\s*([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(content);
    if (bullet) {
      if (para) { blocks.push({ type: "para", text: para }); para = ""; }
      if (!listItem) blocks.push((listItem = { type: "list", items: [] }));
      listItem.items.push(bullet[2].trim());
      continue;
    }
    if (listItem && /^\s{2,}\S/.test(line)) { // indented continuation of a list item
      const items = listItem.items;
      items[items.length - 1] = joinLines(items[items.length - 1], content.trim());
      continue;
    }
    listItem = null;
    para = joinLines(para, content.trim());
  }
  flush();
  return tidyBlocks(blocks);
}

/**
 * Plain text: paragraphs are separated by blank lines; standalone short lines
 * with numbering ("一、背景", "1.2 范围", "【目标】") become headings.
 */
export function parsePlainText(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  const level = levelAssigner();
  let para = "";
  const flush = () => {
    if (para) blocks.push({ type: "para", text: para });
    para = "";
  };

  const firstIdx = lines.findIndex((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) { flush(); continue; }
    if (TOC_LINE.test(line)) continue;

    const heading = numberedHeading(line);
    if (i === firstIdx && !heading && line.length <= 40 && !(lines[i + 1] ?? "").trim() && !/[。；;，,]$/.test(line)) {
      blocks.push({ type: "title", text: line }); // a short first line on its own is the document title
      continue;
    }
    // "1. xxx" is ambiguous: a heading when it stands alone, a list item when
    // its neighbours are numbered the same way.
    const NUM1 = /^\d{1,2}\s*[、.．](?![\d.．])/;
    const inNumberedRun = heading?.kind === "num-1" && (NUM1.test((lines[i - 1] ?? "").trim()) || NUM1.test((lines[i + 1] ?? "").trim()));
    if (heading && !inNumberedRun) {
      flush();
      blocks.push({ type: "heading", level: level(heading.kind), text: line });
      continue;
    }
    if (BULLET.test(line)) {
      flush();
      blocks.push({ type: "list", items: [line.replace(BULLET, "")] });
      continue;
    }
    para = joinLines(para, line);
  }
  flush();
  return tidyBlocks(blocks);
}
