// Shared helpers for the ingest parsers. Pure functions — no browser globals —
// so they run unchanged in Node tests.
//
// Every parser turns a file into a flat list of blocks:
//   { type: "title",   text }
//   { type: "heading", level, text }        level 1 = top
//   { type: "para",    text }
//   { type: "list",    items: string[] }
//   { type: "table",   rows: string[][] }
// sections.js then folds the blocks into a section tree.

const CJK_CHAR = /[⺀-鿿豈-﫿　-〿＀-￯]/;

export function isCjk(ch) {
  return !!ch && CJK_CHAR.test(ch);
}

/**
 * PDFs (and some Word files) map ideographs to look-alike Kangxi radicals or
 * compatibility code points ("⽬" U+2F6C for "目"); fold them back so text
 * matches, searches and reads correctly. Leaves full-width punctuation alone.
 */
export function normalizeCjk(s) {
  return s.replace(/[\u2e80-\u2fdf\uf900-\ufaff]/g, (c) => c.normalize("NFKC"));
}

/** Collapse runs of spaces (incl. full-width / nbsp), keep line breaks, trim. */
export function cleanText(s) {
  return normalizeCjk(String(s))
    .replace(/[  -​　\t\f\v]+/g, " ")
    .replace(/ {2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** Join two wrapped lines: no space between CJK, de-hyphenate Latin words. */
export function joinLines(a, b) {
  if (!a) return b;
  if (!b) return a;
  const last = a[a.length - 1];
  const first = b[0];
  if (last === "-" && /[a-z]/i.test(a[a.length - 2] || "") && /[a-z]/i.test(first)) return a.slice(0, -1) + b;
  if (isCjk(last) || isCjk(first)) return a + b;
  return `${a} ${b}`;
}

/** Table-of-contents entry: text followed by a dot leader and a page number. */
export const TOC_LINE = /[.．·…]{3,}\s*\d{1,4}$/;

/** Bare page numbers: "12", "- 12 -", "第 3 页", "3 / 20", "Page 3 of 20". */
export const PAGE_NUMBER_LINE = /^(?:[-–—\s]*\d{1,4}[-–—\s]*|第\s*\d{1,4}\s*页(?:\s*[,，/／]?\s*共\s*\d{1,4}\s*页)?|\d{1,4}\s*[/／]\s*\d{1,4}|page\s*\d{1,4}(?:\s*of\s*\d{1,4})?)$/i;

const NUMBERED = [
  { re: /^第[一二三四五六七八九十百零〇\d]{1,4}[章篇部](?:分)?/, kind: "chapter" },
  { re: /^第[一二三四五六七八九十百零〇\d]{1,4}节/, kind: "section" },
  { re: /^[一二三四五六七八九十]{1,3}\s*[、.．]/, kind: "cn" },
  { re: /^[（(]\s*[一二三四五六七八九十]{1,3}\s*[）)]/, kind: "cn-paren" },
  { re: /^\d{1,2}(?:[.．]\d{1,2}){1,4}(?![\d.．])[.．]?/, kind: "num-multi" },
  { re: /^\d{1,2}\s*[、.．](?![\d.．])/, kind: "num-1" },
];

/**
 * Does a standalone line look like a numbered heading ("一、背景", "1.2 范围",
 * "第三章 …")? Returns { kind, rest } or null. `kind` identifies the numbering
 * style so levelAssigner() can nest mixed styles.
 */
export function numberedHeading(line) {
  const text = line.trim();
  if (!text || text.length > 60) return null;
  const bracket = /^【([^】]{1,24})】$/.exec(text);
  if (bracket) return { kind: "bracket", rest: bracket[1] };

  for (const { re, kind } of NUMBERED) {
    const m = re.exec(text);
    if (!m) continue;
    const rest = text.slice(m[0].length).trim();
    if (!rest || rest.length > 40) return null;
    if (/[。；;，,！!？?]$/.test(rest) || rest.includes("。")) return null; // a sentence, not a heading
    if (kind === "num-multi") {
      if (/^[万千百亿元%‰倍]/.test(rest)) return null; // "3.5 万元" is an amount, not "3.5 节"
      return { kind: `num-${m[0].replace(/[.．]$/, "").split(/[.．]/).length}`, rest };
    }
    if (kind === "num-1" && rest.length > 24) return null; // long "1. …" lines are list items
    return { kind, rest };
  }
  return null;
}

/**
 * Assigns heading levels to numbering styles in order of appearance, the way a
 * reader infers nesting: "一、" → 1, then "（一）" → 2, then "1." → 3; meeting
 * "二、" again pops back to 1. Numeric styles nest by their segment count.
 */
export function levelAssigner() {
  const stack = [];
  const numDepth = (k) => (k && k.startsWith("num-") ? Number(k.slice(4)) : 0);
  return (kind) => {
    const depth = numDepth(kind);
    if (depth) {
      while (stack.length && numDepth(stack[stack.length - 1]) >= depth) stack.pop();
      stack.push(kind);
    } else {
      const i = stack.indexOf(kind);
      if (i >= 0) stack.length = i + 1;
      else stack.push(kind);
    }
    return Math.min(stack.length, 6);
  };
}

/** Merge consecutive single-item list blocks into one list block; drop empties. */
export function tidyBlocks(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.type === "list") {
      const items = b.items.map(cleanText).filter(Boolean);
      if (!items.length) continue;
      const prev = out[out.length - 1];
      if (prev && prev.type === "list") prev.items.push(...items);
      else out.push({ type: "list", items });
    } else if (b.type === "table") {
      const rows = b.rows.map((r) => r.map(cleanText)).filter((r) => r.some(Boolean));
      if (!rows.length) continue;
      const cols = Math.max(...rows.map((r) => r.length));
      if (rows.length === 1 && cols === 1) out.push({ type: "para", text: rows[0][0] }); // one-cell "callout" tables
      else out.push({ type: "table", rows: rows.map((r) => [...r, ...Array(cols - r.length).fill("")]) });
    } else {
      const text = cleanText(b.text || "");
      if (text) out.push({ ...b, text });
    }
  }
  return out;
}
