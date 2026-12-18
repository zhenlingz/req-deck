// .docx parser: reads word/document.xml and word/styles.xml with JSZip and
// DOMParser (both injected so Node tests can supply their own).
//
// Headings come from outline levels (paragraph or style, following basedOn),
// then from heading-like style names — so custom corporate templates
// ("一级标题" with an outline level) work, not only built-in "Heading 1".
import { cleanText, tidyBlocks } from "./common.js";

const MAX_HEADING_CHARS = 100; // a "heading" longer than this is mis-styled body text

/** Elements whose text never belongs in the reading flow. */
const SKIP = new Set([
  "pPr", "rPr", "tblPr", "tcPr", "trPr", "sectPr", "del", "moveFrom", "delText", "instrText",
  "Fallback", "drawing", "pict", "object", "txbxContent", "footnoteReference", "endnoteReference",
  "commentReference", "annotationRef", "bookmarkStart", "bookmarkEnd", "proofErr", "lastRenderedPageBreak",
]);

const kids = (el) => Array.from(el.childNodes).filter((n) => n.nodeType === 1);
const child = (el, name) => kids(el).find((n) => n.localName === name);
/** Attribute by local name, whatever prefix the producer used for the w: namespace. */
const attr = (el, name) => {
  if (!el) return null;
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes.item(i);
    if (a.localName === name) return a.value;
  }
  return null;
};
const all = (root, local) => Array.from(root.getElementsByTagNameNS("*", local));

function parseXml(DOMParser, xml, what) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error(`Word 文件的${what}已损坏`);
  return doc;
}

/** styleId → { name, basedOn, outline (0-based or null), type } */
function readStyles(doc) {
  const styles = new Map();
  if (!doc) return styles;
  for (const s of Array.from(all(doc, "style"))) {
    const id = attr(s, "styleId");
    if (!id) continue;
    const pPr = child(s, "pPr");
    const lvl = pPr && child(pPr, "outlineLvl");
    styles.set(id, {
      name: (attr(child(s, "name"), "val") || id).trim(),
      basedOn: attr(child(s, "basedOn"), "val"),
      outline: lvl ? Number(attr(lvl, "val")) : null,
    });
  }
  return styles;
}

function styleOutline(styles, id) {
  for (let hop = 0; id && hop < 12; hop++) { // follow basedOn, guard against cycles
    const s = styles.get(id);
    if (!s) return null;
    if (s.outline !== null && !Number.isNaN(s.outline)) return s.outline;
    id = s.basedOn;
  }
  return null;
}

/** Visible text of a paragraph (or any run container). */
function textOf(el) {
  let out = "";
  for (const n of kids(el)) {
    const name = n.localName;
    if (SKIP.has(name)) continue;
    if (name === "t") out += n.textContent;
    else if (name === "tab" || name === "ptab") out += " ";
    else if (name === "br" || name === "cr") out += "\n";
    else if (name === "noBreakHyphen") out += "-";
    else if (name === "AlternateContent") { const choice = child(n, "Choice"); if (choice) out += textOf(choice); }
    else out += textOf(n);
  }
  return out;
}

/**
 * @param {ArrayBuffer} buf
 * @param {{ JSZip: any, DOMParser: any }} deps
 * @returns {Promise<{ blocks: object[], warnings: string[] }>}
 */
export async function parseDocx(buf, { JSZip, DOMParser }) {
  let zip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch {
    throw new Error("无法打开：不是有效的 Word（.docx）文件，或文件已加密");
  }
  const docFile = zip.file("word/document.xml");
  if (!docFile) throw new Error("无法打开：文件中没有正文（可能是旧版 .doc 改了扩展名）");

  const doc = parseXml(DOMParser, await docFile.async("string"), "正文");
  const stylesFile = zip.file("word/styles.xml");
  const styles = readStyles(stylesFile ? parseXml(DOMParser, await stylesFile.async("string"), "样式表") : null);

  const body = all(doc, "body")[0];
  if (!body) throw new Error("无法读取：正文为空");

  const blocks = [];
  const warnings = [];
  let images = 0;
  let tocSkipped = false;

  const paragraph = (p) => {
    images += all(p, "drawing").length + all(p, "pict").length;
    const pPr = child(p, "pPr");
    const styleId = attr(pPr && child(pPr, "pStyle"), "val");
    const style = styleId ? styles.get(styleId) : null;
    const name = style?.name || "";
    if (/^toc\s*\d|^目录\s*\d|^toc heading$/i.test(name)) { tocSkipped = true; return; }

    const text = cleanText(textOf(p));
    if (!text) return;

    if (/^(title|标题)$/i.test(name)) return blocks.push({ type: "title", text });
    if (/^(subtitle|副标题)$/i.test(name)) return blocks.push({ type: "para", text });

    const direct = pPr && child(pPr, "outlineLvl");
    let outline = direct ? Number(attr(direct, "val")) : styleOutline(styles, styleId);
    if (outline === null || Number.isNaN(outline)) {
      const m = /^(?:heading|标题)\s*(\d)$/i.exec(name);
      outline = m ? Number(m[1]) - 1 : 9;
    }
    if (outline >= 0 && outline <= 8 && text.length <= MAX_HEADING_CHARS) {
      return blocks.push({ type: "heading", level: outline + 1, text: text.replace(/\n/g, " ") });
    }
    if (pPr && child(pPr, "numPr")) return blocks.push({ type: "list", items: [text] });
    if (/list|列表/i.test(name)) return blocks.push({ type: "list", items: [text] });
    blocks.push({ type: "para", text });
  };

  const cellText = (tc) => {
    const parts = [];
    for (const n of kids(tc)) {
      if (n.localName === "p") parts.push(cleanText(textOf(n)));
      else if (n.localName === "tbl") parts.push(...tableRows(n).map((r) => r.filter(Boolean).join("；")));
      else if (n.localName === "sdt") { const c = child(n, "sdtContent"); if (c) parts.push(cellText(c)); }
    }
    return parts.filter(Boolean).join("\n");
  };

  const tableRows = (tbl) => {
    images += all(tbl, "drawing").length;
    const rows = [];
    const rowEls = [];
    const collectRows = (el) => kids(el).forEach((n) => {
      if (n.localName === "tr") rowEls.push(n);
      else if (n.localName === "sdt" || n.localName === "sdtContent" || n.localName === "customXml") collectRows(n);
    });
    collectRows(tbl);
    for (const tr of rowEls) {
      const row = [];
      for (const tc of kids(tr).filter((n) => n.localName === "tc")) {
        const tcPr = child(tc, "tcPr");
        const vMerge = tcPr && child(tcPr, "vMerge");
        const merged = vMerge && (attr(vMerge, "val") ?? "continue") === "continue";
        row.push(merged ? "" : cellText(tc));
        const span = Number(attr(tcPr && child(tcPr, "gridSpan"), "val") || 1);
        for (let k = 1; k < span; k++) row.push("");
      }
      rows.push(row);
    }
    return rows;
  };

  const walk = (el) => {
    for (const n of kids(el)) {
      switch (n.localName) {
        case "p": paragraph(n); break;
        case "tbl": blocks.push({ type: "table", rows: tableRows(n) }); break;
        case "sdt": {
          const gallery = all(n, "docPartGallery")[0];
          if (gallery && /table of contents/i.test(attr(gallery, "val") || "")) { tocSkipped = true; break; }
          const content = child(n, "sdtContent");
          if (content) walk(content);
          break;
        }
        case "customXml": case "smartTag": case "ins": case "moveTo": walk(n); break;
        case "AlternateContent": { const choice = child(n, "Choice"); if (choice) walk(choice); break; }
        default: break;
      }
    }
  };
  walk(body);

  if (images) warnings.push(`文档含 ${images} 张图片或图表，其中的文字不会被识别`);
  if (tocSkipped) warnings.push("已跳过自动目录");
  return { blocks: tidyBlocks(blocks), warnings };
}
