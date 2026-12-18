// Folds parser blocks into a section tree, estimates tokens per section and
// flags boilerplate (TOC, revision history…) so it starts unselected.
import { estimateTokens } from "../files.js";

/** Boilerplate section titles, matched after numbering is stripped. */
const NOISE_TITLE =
  /^(目\s*录|contents|table of contents|修订(记录|历史|说明)|版本(记录|历史|信息|说明|控制)|变更(记录|历史)|文档(历史|信息|控制|说明|修订)|revision history|document (history|control)|审批(记录|页)?|签字页?|签署页|致\s*谢|参考文献)$/i;

const NUMBER_PREFIX = /^(第[一二三四五六七八九十百零〇\d]{1,4}[章节篇部]分?|[一二三四五六七八九十]{1,3}\s*[、.．]|[（(]\s*[一二三四五六七八九十\d]{1,3}\s*[）)]|\d{1,2}(?:[.．]\d{1,2})*[、.．]?)\s*/;

export function stripNumbering(title) {
  return title.replace(NUMBER_PREFIX, "").trim() || title.trim();
}

export function isNoiseTitle(title) {
  return NOISE_TITLE.test(stripNumbering(title).replace(/\s+/g, " "));
}

/** Render one block as compact Markdown-ish text (what the LLM will later read). */
export function renderBlock(block) {
  switch (block.type) {
    case "para":
      return block.text;
    case "list":
      return block.items.map((item) => `- ${item}`).join("\n");
    case "table": {
      const cell = (c) => c.replace(/\n+/g, " / ").replace(/\|/g, "\\|");
      const [head, ...body] = block.rows;
      return [
        `| ${head.map(cell).join(" | ")} |`,
        `|${head.map(() => " --- ").join("|")}|`,
        ...body.map((r) => `| ${r.map(cell).join(" | ")} |`),
      ].join("\n");
    }
    default:
      return block.text || "";
  }
}

/** The section's own body (excluding children). */
export function sectionBody(section) {
  return section.blocks.map(renderBlock).join("\n\n");
}

/** Depth-first list of every section. */
export function flattenSections(sections) {
  const out = [];
  const walk = (list) => list.forEach((s) => { out.push(s); walk(s.children); });
  walk(sections);
  return out;
}

const CHUNK_TOKENS = 1500;

const DECIMAL = /^(\d{1,2}(?:[.．]\d{1,2}){0,5})[.．、]?(?=\s|[^\d.．%])/;

/**
 * Authors often style "3 功能需求" and "3.1 …" with the same heading level.
 * When most headings carry decimal numbering, the numbering is the truth:
 * "3" → 1, "3.1" → 2, "3.1.2" → 3. Unnumbered headings keep their relative level.
 */
export function reconcileNumbering(blocks) {
  const headings = blocks.filter((b) => b.type === "heading");
  const nums = headings.map((h) => DECIMAL.exec(h.text));
  const depths = nums.filter(Boolean).map((m) => m[1].split(/[.．]/).length);
  if (headings.length < 3 || depths.length < headings.length * 0.6) return blocks;
  const shift = Math.min(...depths) - 1;
  const minStyle = Math.min(...headings.map((h) => h.level));
  headings.forEach((h, i) => {
    h.level = nums[i] ? nums[i][1].split(/[.．]/).length - shift : Math.max(1, h.level - minStyle + 1);
  });
  return blocks;
}

/**
 * @param {object[]} blocks  output of a parser (after tidyBlocks)
 * @param {{ fileId: string, fileName: string, warnings?: string[] }} meta
 * @returns {{ title: string, sections: object[], stats: object, warnings: string[] }}
 */
export function buildDocument(blocks, { fileId, fileName, warnings = [] }) {
  blocks = [...blocks];
  let title = "";

  // 1. Document title: an explicit title block, else a lone top heading
  //    ("# 文档名" followed only by deeper headings).
  const titleIdx = blocks.findIndex((b) => b.type === "title");
  if (titleIdx >= 0) {
    title = blocks[titleIdx].text;
    blocks.splice(titleIdx, 1);
    blocks.filter((b) => b.type === "title").forEach((b) => { b.type = "para"; }); // extra titles become text
    const first = blocks.find((b) => b.type === "heading");
    const squash = (s) => s.replace(/\s+/g, "");
    if (first && squash(first.text) === squash(title)) blocks.splice(blocks.indexOf(first), 1); // title repeated as H1
  } else {
    const first = blocks.find((b) => b.type === "heading");
    if (first && blocks.filter((b) => b.type === "heading" && b.level <= first.level).length === 1 && blocks.some((b) => b.type === "heading" && b !== first)) {
      title = first.text;
      blocks.splice(blocks.indexOf(first), 1);
    }
  }
  if (!title) title = fileName.replace(/\.[^.]+$/, "");

  reconcileNumbering(blocks);

  // 2. Fold into a tree.
  let counter = 0;
  const makeNode = (heading, depth) => ({ id: `${fileId}:${++counter}`, title: heading, depth, blocks: [], children: [], ownTokens: 0, totalTokens: 0, noise: false });
  const roots = [];
  const stack = []; // { level, node }
  let preamble = null;
  const hasHeadings = blocks.some((b) => b.type === "heading");

  if (hasHeadings) {
    for (const b of blocks) {
      if (b.type === "heading") {
        while (stack.length && stack[stack.length - 1].level >= b.level) stack.pop();
        const node = makeNode(b.text, stack.length + 1);
        (stack.length ? stack[stack.length - 1].node.children : roots).push(node);
        stack.push({ level: b.level, node });
      } else if (stack.length) {
        stack[stack.length - 1].node.blocks.push(b);
      } else {
        if (!preamble) roots.push((preamble = makeNode("开头部分", 1)));
        preamble.blocks.push(b);
      }
    }
  } else if (blocks.length) {
    // 3. No headings: cut into ~1.5k-token parts so users can still pick.
    let part = null;
    let partTokens = 0;
    for (const b of blocks) {
      const t = estimateTokens(renderBlock(b));
      if (!part || partTokens + t > CHUNK_TOKENS) {
        part = makeNode("", 1);
        roots.push(part);
        partTokens = 0;
      }
      part.blocks.push(b);
      partTokens += t;
    }
    if (roots.length === 1) roots[0].title = "全文";
    else roots.forEach((p, i) => { p.title = `第 ${i + 1} 部分：${snippet(p.blocks)}`; });
    if (roots.length > 1) warnings.push("未识别到章节标题，已按长度自动分段");
  }

  // 4. Tokens + noise flags.
  const measure = (node, inheritedNoise) => {
    node.noise = inheritedNoise || isNoiseTitle(node.title);
    node.ownTokens = estimateTokens(node.title) + estimateTokens(sectionBody(node));
    node.totalTokens = node.ownTokens + node.children.reduce((sum, c) => sum + measure(c, node.noise), 0);
    return node.totalTokens;
  };
  roots.forEach((r) => measure(r, false));

  const all = flattenSections(roots);
  const stats = {
    sections: all.length,
    tokens: roots.reduce((sum, r) => sum + r.totalTokens, 0),
    tables: blocks.filter((b) => b.type === "table").length,
    headings: blocks.filter((b) => b.type === "heading").length,
  };
  return { title, sections: roots, stats, warnings };
}

function snippet(blocks) {
  const text = blocks.map(renderBlock).join(" ").replace(/\s+/g, " ").trim();
  return text.length > 16 ? `${text.slice(0, 16)}…` : text;
}
