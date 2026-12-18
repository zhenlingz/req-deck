// Draws the same layout primitives with pptxgenjs → editable .pptx
// (real text boxes and tables, speaker notes with sources).
// PptxGenJS is injected: the browser global, or the npm module in Node tests.
import { layoutSlide } from "./layout.js";
import { getTheme } from "./themes.js";

const NO_LINE = { type: "none" };

function drawItem(pptx, slide, it, font) {
  switch (it.type) {
    case "rect":
      slide.addShape(it.radius ? pptx.ShapeType.roundRect : pptx.ShapeType.rect, {
        x: it.x, y: it.y, w: it.w, h: it.h,
        fill: { color: it.fill, ...(it.alpha !== undefined ? { transparency: Math.round((1 - it.alpha) * 100) } : {}) },
        line: it.line ? { color: it.line.color, width: it.line.weight } : NO_LINE,
        ...(it.radius ? { rectRadius: it.radius } : {}),
      });
      break;
    case "ellipse":
      slide.addShape(pptx.ShapeType.ellipse, { x: it.x, y: it.y, w: it.w, h: it.h, fill: { color: it.fill }, line: NO_LINE });
      break;
    case "line":
      slide.addShape(pptx.ShapeType.line, { x: it.x, y: it.y, w: it.w, h: 0, line: { color: it.color, width: it.weight } });
      break;
    case "arrow":
      slide.addShape(pptx.ShapeType.rightArrow, { x: it.x, y: it.y, w: it.w, h: it.h, fill: { color: it.fill }, line: NO_LINE });
      break;
    case "text":
      slide.addText(it.text, {
        x: it.x, y: it.y, w: it.w, h: it.h,
        fontFace: font, fontSize: it.size, color: it.color, bold: !!it.bold,
        align: it.align, valign: it.valign, margin: 0, wrap: true, fit: "none", lang: "zh-CN",
        lineSpacing: Math.round(it.size * it.lh * 10) / 10, // exact spacing = the preview's line-height
      });
      break;
    case "table": {
      const cell = (text, i, header) => ({
        text,
        options: header
          ? { bold: true, color: it.headerColor, fill: { color: it.headerFill }, fontSize: it.size + 1 }
          : { color: it.color, fill: { color: i % 2 ? it.stripe : it.bg }, fontSize: it.size },
      });
      const rows = [it.columns.map((c) => cell(c, 0, true)), ...it.rows.map((r, i) => r.map((c) => cell(c, i, false)))];
      slide.addTable(rows, {
        x: it.x, y: it.y, w: it.w, colW: it.colW, rowH: it.rowH,
        fontFace: font, valign: "middle", margin: [0, it.pad, 0, it.pad], lang: "zh-CN",
        border: { type: "solid", pt: 0.75, color: it.line },
      });
      break;
    }
    default:
      break;
  }
}

/** Speaker notes: the script plus where each claim comes from (sources are not printed on the slide). */
export function notesFor(slide) {
  const parts = [];
  if (slide.notes) parts.push(slide.notes);
  const sources = [...new Set([...(slide.sources || []), ...(slide.stats || []).map((st) => st.source)].filter(Boolean))];
  if (sources.length) parts.push(`来源：${sources.join("；")}`);
  return parts.join("\n\n");
}

/**
 * Build a presentation from a normalised deck.
 * @returns {{ pptx: any, warnings: { index: number, warnings: string[] }[] }}
 */
export function buildPptx(deck, PptxGenJS) {
  const theme = getTheme(deck.theme);
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE"; // 13.333 × 7.5 in, the same canvas as layout.js
  pptx.title = deck.title;
  if (deck.meta?.presenter) pptx.author = deck.meta.presenter;
  if (deck.meta?.department) pptx.company = deck.meta.department;
  pptx.subject = "需求汇报";

  const warnings = [];
  deck.slides.forEach((s, index) => {
    const { bg, items, warnings: w } = layoutSlide(s, theme, { index, total: deck.slides.length, deck });
    const slide = pptx.addSlide();
    slide.background = { color: bg };
    items.forEach((it) => drawItem(pptx, slide, it, theme.font));
    const notes = notesFor(s);
    if (notes) slide.addNotes(notes);
    if (w.length) warnings.push({ index, warnings: w });
  });
  return { pptx, warnings };
}

/** A safe download name from the deck title. */
export function fileNameFor(deck) {
  const base = (deck.title || "需求汇报").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return `${base || "需求汇报"}.pptx`;
}

/** Browser: build and download. Resolves to the file name. */
export async function downloadPptx(deck) {
  if (typeof globalThis.PptxGenJS !== "function") throw new Error("导出组件未加载，请刷新窗口后重试");
  const { pptx } = buildPptx(deck, globalThis.PptxGenJS);
  const fileName = fileNameFor(deck);
  await pptx.writeFile({ fileName });
  return fileName;
}
