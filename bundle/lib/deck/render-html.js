// Draws layout primitives as absolutely positioned HTML at 96 px per inch
// (1280 × 720 for a 16:9 slide); callers scale it with CSS. Text goes through
// textContent only.
import { h } from "../dom.js";
import { SLIDE_H, SLIDE_W, layoutSlide } from "./layout.js";

const PX = 96;
const px = (inches) => `${(inches * PX).toFixed(2)}px`;
const pt = (points) => `${((points * PX) / 72).toFixed(2)}px`;
const hex = (c) => `#${c}`;
const rgba = (c, a) => `rgba(${parseInt(c.slice(0, 2), 16)}, ${parseInt(c.slice(2, 4), 16)}, ${parseInt(c.slice(4, 6), 16)}, ${a})`;
const box = (it) => `left:${px(it.x)};top:${px(it.y)};width:${px(it.w)};height:${px(it.h)};`;

export const SLIDE_PX = { w: SLIDE_W * PX, h: SLIDE_H * PX };

function draw(it, theme) {
  switch (it.type) {
    case "rect": {
      const radius = it.radius ? `border-radius:${px(it.radius)};` : ""; // corner radius in inches, as pptxgenjs rectRadius
      const line = it.line ? `box-shadow:inset 0 0 0 ${pt(it.line.weight)} ${hex(it.line.color)};` : "";
      const fill = it.alpha !== undefined ? rgba(it.fill, it.alpha) : hex(it.fill);
      return h("div", { class: "s-shape", style: `${box(it)}background:${fill};${radius}${line}` });
    }
    case "ellipse":
      return h("div", { class: "s-shape", style: `${box(it)}background:${hex(it.fill)};border-radius:50%;` });
    case "line":
      return h("div", { class: "s-shape", style: `left:${px(it.x)};top:${px(it.y)};width:${px(it.w)};height:${pt(it.weight)};margin-top:-${pt(it.weight / 2)};background:${hex(it.color)};` });
    case "arrow":
      return h("div", { class: "s-shape s-arrow", style: `${box(it)}background:${hex(it.fill)};` });
    case "text":
      return h(
        "div",
        {
          class: `s-text v-${it.valign}${it.placeholder ? " s-placeholder" : ""}`,
          style: `${box(it)}font-size:${pt(it.size)};line-height:${it.lh};color:${hex(it.color)};text-align:${it.align};font-weight:${it.bold ? 700 : 400};`,
        },
        h("span", {}, it.text),
      );
    case "table": {
      const cell = (text, i, header) =>
        h(
          header ? "th" : "td",
          {
            class: text.includes("[待补充]") ? "s-placeholder" : null,
            style: `padding:0 ${px(it.pad)};font-size:${pt(header ? it.size + 1 : it.size)};line-height:${it.lh};` +
              (header ? `background:${hex(it.headerFill)};color:${hex(it.headerColor)};` : `background:${hex(i % 2 ? it.stripe : it.bg)};color:${hex(it.color)};`) +
              `border:1px solid ${hex(it.line)};`,
          },
          text,
        );
      return h(
        "table",
        { class: "s-table", style: `left:${px(it.x)};top:${px(it.y)};width:${px(it.w)};` },
        h("colgroup", {}, it.colW.map((w) => h("col", { style: `width:${px(w)}` }))),
        h("thead", {}, h("tr", { style: `height:${px(it.rowH[0])}` }, it.columns.map((c) => cell(c, 0, true)))),
        h("tbody", {}, it.rows.map((r, i) => h("tr", { style: `height:${px(it.rowH[i + 1])}` }, r.map((c) => cell(c, i, false))))),
      );
    }
    default:
      return null;
  }
}

/**
 * Render one slide as a 1280 × 720 element (unscaled).
 * @returns {{ el: HTMLElement, warnings: string[] }}
 */
export function renderSlide(slide, theme, ctx) {
  const { bg, items, warnings } = layoutSlide(slide, theme, ctx);
  const el = h(
    "div",
    { class: "s-slide", style: `width:${px(SLIDE_W)};height:${px(SLIDE_H)};background:${hex(bg)};` },
    items.map((it) => draw(it, theme)),
  );
  return { el, warnings };
}

/** Wrap a rendered slide so it scales to `width` CSS pixels. */
export function scaledSlide(slide, theme, ctx, width) {
  const { el, warnings } = renderSlide(slide, theme, ctx);
  const scale = width / SLIDE_PX.w;
  el.style.transform = `scale(${scale})`;
  const frame = h("div", { class: "s-frame", style: `width:${width}px;height:${(SLIDE_PX.h * scale).toFixed(2)}px;` }, el);
  return { el: frame, warnings };
}
