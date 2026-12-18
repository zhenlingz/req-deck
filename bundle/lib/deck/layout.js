// Layout engine: slide + theme → positioned primitives in inches on a 16:9
// (13.333 × 7.5 in) canvas. The HTML preview and the .pptx exporter both draw
// these primitives, so what users edit is what they download.
//
// Text fitting uses deterministic width estimates (CJK = 1 em, Latin ≈ 0.55
// em) instead of measuring real fonts, so preview, export and Node tests all
// agree regardless of which fonts are installed.
//
// Primitives:
//   { type: "rect",    x, y, w, h, fill, alpha?, radius? (corner, inches), line? }
//   { type: "ellipse", x, y, w, h, fill }
//   { type: "line",    x, y, w, color, weight }            (horizontal)
//   { type: "arrow",   x, y, w, h, fill }                  (right arrow)
//   { type: "text",    x, y, w, h, text, size, color, bold?, align, valign, lh }
//   { type: "table",   x, y, w, colW[], rowH[], columns[], rows[][], size, ... }
import { PLACEHOLDER } from "./schema.js";

export const SLIDE_W = 13.333;
export const SLIDE_H = 7.5;
const M = 0.6; // side margin
const BODY = { x: M, y: 1.6, w: SLIDE_W - 2 * M, h: 5.15 }; // below the title, above the footer
const WIDTH_SAFETY = 1.06; // real fonts vary; leave slack so the preview never wraps more than we planned

// ── Text metrics ─────────────────────────────────────────────

function charEm(ch) {
  if (/[⺀-鿿豈-﫿　-〿＀-￯]/.test(ch)) return 1;
  if (/[A-Z]/.test(ch)) return 0.66;
  if (/[a-z]/.test(ch)) return 0.53;
  if (/[0-9]/.test(ch)) return 0.56;
  if (ch === " ") return 0.28;
  return 0.42;
}

/** Number of lines `text` needs at `size` pt in a box `width` inches wide. */
export function countLines(text, size, width) {
  const max = (width * 72) / size / WIDTH_SAFETY; // in em
  let lines = 0;
  for (const para of String(text).split("\n")) {
    lines += 1;
    let used = 0;
    // break opportunities: before each CJK char, after spaces in Latin runs
    for (const token of para.match(/[⺀-鿿豈-﫿　-〿＀-￯]|[^\s⺀-鿿豈-﫿　-〿＀-￯]+\s*|\s+/g) || []) {
      let w = 0;
      for (const ch of token) w += charEm(ch);
      if (used + w <= max || used === 0) {
        if (w > max && used === 0) { // a single very long word: hard-wrap it
          lines += Math.ceil(w / max) - 1;
          used = w % max;
        } else used += w;
      } else {
        lines += 1;
        used = w > max ? w % max : w;
      }
    }
  }
  return lines;
}

/** Height in inches of `lines` lines. */
const linesHeight = (lines, size, lh) => (lines * size * lh) / 72;

/**
 * Largest font size in [min, max] at which `text` fits the box.
 * @returns {{ size: number, lines: number, overflow: boolean }}
 */
export function fitText(text, w, h, max, min, lh = 1.25) {
  for (let size = max; size >= min; size -= 1) {
    const lines = countLines(text, size, w);
    if (linesHeight(lines, size, lh) <= h) return { size, lines, overflow: false };
  }
  return { size: min, lines: countLines(text, min, w), overflow: true };
}

// ── Builders ─────────────────────────────────────────────────

class Canvas {
  constructor(theme) {
    this.t = theme;
    this.items = [];
    this.warnings = [];
  }
  rect(x, y, w, h, fill, extra = {}) { this.items.push({ type: "rect", x, y, w, h, fill, ...extra }); }
  ellipse(x, y, w, h, fill) { this.items.push({ type: "ellipse", x, y, w, h, fill }); }
  line(x, y, w, color, weight = 1) { this.items.push({ type: "line", x, y, w, color, weight }); }
  arrow(x, y, w, h, fill) { this.items.push({ type: "arrow", x, y, w, h, fill }); }
  /** Fit and place text; records a warning when it cannot fit at `min`. */
  text(text, x, y, w, h, { max = 18, min = 12, color = this.t.text, bold = false, align = "left", valign = "top", lh = 1.25, what = "" } = {}) {
    const value = text || "";
    const fit = fitText(value || " ", w, h, max, min, lh);
    if (fit.overflow && what) this.warnings.push(`${what}内容过多，可能超出版面`);
    this.items.push({ type: "text", x, y, w, h, text: value, size: fit.size, color, bold, align, valign, lh, placeholder: value === PLACEHOLDER || value.includes(PLACEHOLDER) });
    return fit;
  }
}

function titleBar(c, slide) {
  c.rect(M, 0.62, 0.09, 0.56, c.t.primary);
  c.text(slide.title || PLACEHOLDER, M + 0.28, 0.42, SLIDE_W - 2 * M - 0.28, 0.96, { max: 28, min: 20, bold: true, valign: "middle", lh: 1.2, what: "标题" });
}

// Sources are not printed on the slide: they stay in the editor's 来源 field and the speaker notes.
function footer(c, slide, ctx) {
  c.text(String(ctx.index + 1), SLIDE_W - M - 1, 7.0, 1, 0.3, { max: 10, min: 10, color: c.t.muted, align: "right", valign: "middle" });
}

/** Short content sits a little below the title instead of hugging it: 30% of the spare room. */
const settle = (blockH) => BODY.y + Math.max(0, (BODY.h - blockH) * 0.3);

const listHeight = (points, size, w, gap, lh = 1.3) => points.reduce((sum, p) => sum + linesHeight(countLines(p, size, w), size, lh), 0) + gap * (points.length - 1);

/** Bullet list in a box: shared font size, square markers. Returns used height. */
function bulletList(c, points, box, { max = 22, min = 13, gap = 0.26, color = c.t.text, marker = c.t.primary, what = "要点", settleIn = false } = {}) {
  const lh = 1.3;
  const textW = box.w - 0.4;
  let size = max;
  const heightAt = (s) => listHeight(points, s, textW, gap, lh);
  while (size > min && heightAt(size) > box.h) size -= 1;
  if (heightAt(size) > box.h) c.warnings.push(`${what}内容过多，可能超出版面`);
  let y = settleIn ? box.y + Math.max(0, (box.h - heightAt(size)) * 0.3) : box.y;
  for (const p of points) {
    const h = linesHeight(countLines(p, size, textW), size, lh);
    const lineH = (size * lh) / 72;
    const sq = Math.min(0.13, size / 140);
    c.rect(box.x + 0.06, y + (lineH - sq) / 2, sq, sq, marker);
    c.items.push({ type: "text", x: box.x + 0.4, y, w: textW, h, text: p, size, color, bold: false, align: "left", valign: "top", lh, placeholder: p.includes(PLACEHOLDER) });
    y += h + gap;
  }
  return y - gap - box.y;
}

// ── Layouts ──────────────────────────────────────────────────

const LAYOUT_FNS = {
  cover(c, s, ctx) {
    const t = c.t;
    c.rect(SLIDE_W - 1.9, 0, 1.9, SLIDE_H, t.coverText, { alpha: 0.06 });
    c.rect(SLIDE_W - 1.2, 0, 1.2, SLIDE_H, t.coverText, { alpha: 0.05 });
    c.text(s.title || ctx.deck.title || PLACEHOLDER, 0.9, 1.6, 10.6, 2.2, { max: 40, min: 28, bold: true, color: t.coverText, valign: "bottom", lh: 1.2, what: "封面标题" });
    c.rect(0.9, 4.0, 1.4, 0.07, t.coverAccent);
    if (s.subtitle) c.text(s.subtitle, 0.9, 4.25, 10.6, 1.0, { max: 20, min: 14, color: t.coverText, what: "副标题" });
    const meta = [ctx.deck.meta?.presenter, ctx.deck.meta?.department, ctx.deck.meta?.date].filter(Boolean).join("　|　");
    if (meta) c.text(meta, 0.9, 6.15, 10.6, 0.5, { max: 14, min: 12, color: t.coverText, valign: "middle" });
  },

  closing(c, s, ctx) {
    const t = c.t;
    c.rect(0, SLIDE_H - 0.5, SLIDE_W, 0.5, t.coverText, { alpha: 0.06 });
    c.text(s.title || "谢谢", 0.9, 2.0, SLIDE_W - 1.8, 1.8, { max: 44, min: 30, bold: true, color: t.coverText, align: "center", valign: "bottom", lh: 1.2, what: "结束页标题" });
    c.rect(SLIDE_W / 2 - 0.7, 4.0, 1.4, 0.07, t.coverAccent);
    if (s.subtitle) c.text(s.subtitle, 0.9, 4.25, SLIDE_W - 1.8, 0.9, { max: 20, min: 14, color: t.coverText, align: "center", what: "副标题" });
    const meta = [ctx.deck.meta?.presenter, ctx.deck.meta?.department].filter(Boolean).join("　|　");
    if (meta) c.text(meta, 0.9, 5.9, SLIDE_W - 1.8, 0.5, { max: 14, min: 12, color: t.coverText, align: "center", valign: "middle" });
  },

  summary(c, s, ctx) {
    const t = c.t;
    titleBar(c, s);
    const top = BODY.y;
    c.rect(M, top, BODY.w, 1.25, t.primarySoft);
    c.rect(M, top, 0.1, 1.25, t.primary);
    c.text(s.conclusion || PLACEHOLDER, M + 0.4, top + 0.08, BODY.w - 0.7, 1.09, { max: 22, min: 15, bold: true, color: t.primary, valign: "middle", lh: 1.3, what: "核心结论" });

    const hasAsk = !!s.ask;
    const py = top + 1.5;
    const ph = hasAsk ? 2.3 : BODY.y + BODY.h - py;
    const n = s.points.length;
    const gap = 0.3;
    const cw = (BODY.w - gap * (n - 1)) / n;
    s.points.forEach((p, i) => {
      const x = M + i * (cw + gap);
      c.rect(x, py, cw, ph, t.surface, { radius: 0.06 });
      c.text(String(i + 1).padStart(2, "0"), x + 0.3, py + 0.22, 1.2, 0.6, { max: 24, min: 24, bold: true, color: t.accent, valign: "middle" });
      c.text(p, x + 0.3, py + 0.9, cw - 0.6, ph - 1.1, { max: 18, min: 12, lh: 1.35, what: `要点 ${i + 1} ` });
    });

    if (hasAsk) {
      const ay = py + ph + 0.3;
      const ah = BODY.y + BODY.h - ay;
      c.rect(M, ay, BODY.w, ah, t.bg, { line: { color: t.primary, weight: 1.25 } });
      c.text(ctx.deck?.audience === "review" ? "需要确认" : "需要决策", M + 0.3, ay, 1.6, ah, { max: 16, min: 16, bold: true, color: t.primary, valign: "middle" });
      c.text(s.ask, M + 2.0, ay, BODY.w - 2.3, ah, { max: 18, min: 12, valign: "middle", lh: 1.3, what: "决策事项" });
    }
  },

  bullets(c, s) {
    titleBar(c, s);
    const few = s.points.length <= 3;
    bulletList(c, s.points, { x: M + 0.1, y: BODY.y + 0.2, w: BODY.w - 0.1, h: BODY.h - 0.2 }, { max: few ? 24 : 22, gap: few ? 0.45 : 0.3, settleIn: true });
  },

  cards(c, s) {
    const t = c.t;
    titleBar(c, s);
    const n = s.cards.length;
    const cols = n <= 3 ? n : n === 4 ? 2 : 3;
    const rows = Math.ceil(n / cols);
    const gap = 0.3;
    const cw = (BODY.w - gap * (cols - 1)) / cols;
    const room = (BODY.h - gap * (rows - 1)) / rows;
    const need = Math.max(...s.cards.map((cd) => (cd.d ? linesHeight(countLines(cd.d, 16, cw - 0.6), 16, 1.35) : 0)));
    const ch = Math.min(room, Math.max(2.3, 1.35 + need + 0.35)); // no tall empty cards
    const y0 = settle(rows * ch + (rows - 1) * gap);
    const lastRow = rows - 1;
    const inLast = n - lastRow * cols; // cards in the last row
    s.cards.forEach((card, i) => {
      const row = Math.floor(i / cols);
      const shift = row === lastRow ? ((cols - inLast) * (cw + gap)) / 2 : 0; // centre a short last row
      const x = M + shift + (i % cols) * (cw + gap);
      const y = y0 + row * (ch + gap);
      c.rect(x, y, cw, ch, t.surface, { radius: 0.05 });
      c.rect(x, y, cw, 0.07, t.primary);
      c.text(card.h || PLACEHOLDER, x + 0.3, y + 0.28, cw - 0.6, 0.65, { max: 20, min: 14, bold: true, valign: "middle", lh: 1.2, what: `卡片 ${i + 1} 标题` });
      if (card.d) c.text(card.d, x + 0.3, y + 1.0, cw - 0.6, ch - 1.2, { max: 16, min: 11, color: t.muted, lh: 1.35, what: `卡片 ${i + 1} ` });
    });
  },

  stats(c, s) {
    const t = c.t;
    titleBar(c, s);
    const n = s.stats.length;
    const cw = BODY.w / n;
    const top = BODY.y + (s.note ? 0.35 : 0.75);
    s.stats.forEach((st, i) => { // each number's source goes to the speaker notes, not the slide
      const x = M + i * cw;
      if (i > 0) c.rect(x, top + 0.2, 0.02, 2.9, t.line);
      c.text(st.value || PLACEHOLDER, x + 0.2, top, cw - 0.4, 1.4, { max: 54, min: 28, bold: true, color: t.primary, align: "center", valign: "bottom", lh: 1.1, what: `数字 ${i + 1} ` });
      c.text(st.label, x + 0.3, top + 1.55, cw - 0.6, 0.95, { max: 18, min: 13, align: "center", lh: 1.3, what: `数字 ${i + 1} 说明` });
    });
    if (s.note) {
      const ny = BODY.y + BODY.h - 1.05;
      c.rect(M, ny, BODY.w, 1.05, t.surface, { radius: 0.06 });
      c.text(s.note, M + 0.35, ny, BODY.w - 0.7, 1.05, { max: 16, min: 12, valign: "middle", lh: 1.3, what: "说明" });
    }
  },

  table(c, s) {
    const t = c.t;
    titleBar(c, s);
    const cols = s.columns.length;
    const all = [s.columns, ...s.rows];
    // column widths ∝ longest content (clamped), summing to the body width
    const weights = s.columns.map((_, j) => Math.min(3, Math.max(1, Math.max(...all.map((r) => (r[j] || "").length)) / 8)));
    const total = weights.reduce((a, b) => a + b, 0);
    const colW = weights.map((wt) => (BODY.w * wt) / total);
    const pad = 0.12;
    const lh = 1.25;
    const rowHeights = (size) => all.map((r, i) => {
      const sz = i === 0 ? size + 1 : size;
      const lines = Math.max(...r.map((cell, j) => countLines(cell || " ", sz, colW[j] - 2 * pad)));
      return Math.max(0.62, linesHeight(lines, sz, lh) + 2 * pad);
    });
    let size = 17; // few rows read better large; shrinks to 11 as rows grow
    while (size > 11 && rowHeights(size).reduce((a, b) => a + b, 0) > BODY.h) size -= 1;
    const rowH = rowHeights(size);
    if (rowH.reduce((a, b) => a + b, 0) > BODY.h) c.warnings.push("表格内容过多，可能超出版面");
    // Short tables: grow body rows (up to 1.1 in each) toward 85% of the body height.
    const spare = BODY.h * 0.85 - rowH.reduce((a, b) => a + b, 0);
    if (spare > 0 && s.rows.length) {
      const grow = spare / s.rows.length;
      for (let i = 1; i < rowH.length; i++) rowH[i] = Math.max(rowH[i], Math.min(1.1, rowH[i] + grow));
    }
    c.items.push({
      type: "table", x: M, y: settle(rowH.reduce((a, b) => a + b, 0)), w: BODY.w, colW, rowH, columns: s.columns, rows: s.rows, size, lh, pad, cols,
      headerFill: t.primary, headerColor: t.onPrimary, color: t.text, stripe: t.surface, bg: t.bg, line: t.line,
    });
  },

  process(c, s) {
    const t = c.t;
    titleBar(c, s);
    const n = s.steps.length;
    const cw = BODY.w / n;
    const d = 0.8;
    const descNeed = Math.max(0, ...s.steps.map((st) => (st.d ? linesHeight(countLines(st.d, 15, cw - 0.4), 15, 1.35) : 0)));
    const cy = settle(1.95 + descNeed + 0.2);
    c.line(M + cw / 2, cy + d / 2, cw * (n - 1), t.line, 2);
    s.steps.forEach((st, i) => {
      const cx = M + i * cw + cw / 2;
      c.ellipse(cx - d / 2, cy, d, d, i === n - 1 ? t.accent : t.primary);
      c.text(String(i + 1), cx - d / 2, cy, d, d, { max: 22, min: 22, bold: true, color: t.onPrimary, align: "center", valign: "middle", lh: 1 });
      c.text(st.h || PLACEHOLDER, M + i * cw + 0.15, cy + 1.05, cw - 0.3, 0.8, { max: 20, min: 13, bold: true, align: "center", valign: "middle", lh: 1.2, what: `步骤 ${i + 1} 标题` });
      if (st.d) c.text(st.d, M + i * cw + 0.2, cy + 1.95, cw - 0.4, BODY.y + BODY.h - cy - 2.0, { max: 15, min: 11, color: t.muted, align: "center", lh: 1.35, what: `步骤 ${i + 1} ` });
    });
  },

  "two-column"(c, s) {
    const t = c.t;
    titleBar(c, s);
    const gap = 0.75;
    const pw = (BODY.w - gap) / 2;
    const sides = [
      { x: M, data: s.left, headFill: t.line, headColor: t.text },
      { x: M + pw + gap, data: s.right, headFill: t.primary, headColor: t.onPrimary },
    ];
    const need = Math.max(...sides.map((sd) => listHeight(sd.data.points, 18, pw - 0.9, 0.24)));
    const bodyH = Math.min(BODY.h - 0.7, Math.max(2.4, need + 0.7)); // panel height follows content
    const y0 = settle(0.7 + bodyH);
    for (const side of sides) {
      c.rect(side.x, y0, pw, 0.7, side.headFill);
      c.text(side.data.h || PLACEHOLDER, side.x + 0.2, y0, pw - 0.4, 0.7, { max: 20, min: 14, bold: true, color: side.headColor, align: "center", valign: "middle", lh: 1.2 });
      c.rect(side.x, y0 + 0.7, pw, bodyH, t.surface);
      bulletList(c, side.data.points, { x: side.x + 0.3, y: y0 + 1.0, w: pw - 0.5, h: bodyH - 0.55 }, { max: 18, min: 12, gap: 0.24, what: `「${side.data.h}」` });
    }
    c.arrow(M + pw + 0.15, y0 + 0.7 + bodyH / 2 - 0.25, gap - 0.3, 0.5, t.accent);
  },
};

/**
 * @param {object} slide  normalised slide
 * @param {object} theme  from themes.js
 * @param {{ index: number, total: number, deck: object }} ctx
 * @returns {{ bg: string, items: object[], warnings: string[] }}
 */
export function layoutSlide(slide, theme, ctx) {
  const c = new Canvas(theme);
  const dark = slide.layout === "cover" || slide.layout === "closing";
  (LAYOUT_FNS[slide.layout] || LAYOUT_FNS.bullets)(c, slide, ctx);
  if (!dark) footer(c, slide, ctx);
  return { bg: dark ? theme.coverBg : theme.bg, items: c.items, warnings: [...new Set(c.warnings)] };
}
