// Step 4: slide editor — thumbnails, live preview, per-layout form, themes,
// page operations and .pptx export. Edits never re-render the form itself,
// so the cursor stays put while typing.
import { h } from "./dom.js";
import { LAYOUTS, PLACEHOLDER, blankSlide, convertSlide, newId, normalizeSlide } from "./deck/schema.js";
import { THEMES, getTheme } from "./deck/themes.js";
import { SLIDE_PX, renderSlide } from "./deck/render-html.js";
import { downloadPptx } from "./deck/export-pptx.js";
import { slideHints } from "./deck/lint.js";

const THUMB_W = 150;

const lines = (v) => v.split("\n").map((l) => l.trim()).filter(Boolean);
const cells = (line) => line.split(/\s*[|｜]\s*/);
const pairText = (items) => items.map((i) => (i.d ? `${i.h}：${i.d}` : i.h)).join("\n");

/** A frame that scales a 1280×720 slide to its own width. */
function scaledFrame(className) {
  const frame = h("div", { class: `s-frame ${className}` });
  const fit = () => {
    const inner = frame.firstElementChild;
    if (inner) inner.style.transform = `scale(${frame.clientWidth / SLIDE_PX.w})`;
  };
  new ResizeObserver(fit).observe(frame);
  frame.mount = (el) => { frame.replaceChildren(el); fit(); };
  return frame;
}

/**
 * @param {object} app  { state, rerender(), notify(kind, text),
 *   readOnly?: boolean            — AI is writing; look but don't touch
 *   isPending?(id): boolean       — page not written yet
 *   checkNumbers?(slide): string[] — numbers not found in the cited sections
 *   sourcesOf?(slide): Array<{label, text}> — cited sections, for "查看原文"
 *   onChange?(): void              — the deck changed (auto-save) }
 * @returns {HTMLElement}
 */
export function editorView(app) {
  const { state, readOnly = false } = app;
  const isPending = (s) => app.isPending?.(s.id) ?? false;
  const numbersOf = (s) => (isPending(s) ? [] : app.checkNumbers?.(s) ?? []);
  const deck = state.deck;
  const ed = (state.editor ??= { current: 0 });
  ed.current = Math.min(ed.current, deck.slides.length - 1);
  const theme = () => getTheme(deck.theme);
  const ctx = (i) => ({ index: i, total: deck.slides.length, deck });
  const touch = () => { deck.updatedAt = new Date().toISOString(); app.onChange?.(); };

  // ── preview + thumbnails ──
  const main = scaledFrame("main-preview");
  const warnBox = h("div", { class: "slide-warnings" });
  const thumbs = h("ol", { class: "thumbs" });

  const thumb = (s, i) => {
    const frame = scaledFrame("thumb-frame");
    frame.style.width = `${THUMB_W}px`;
    const { el, warnings } = renderSlide(s, theme(), ctx(i));
    frame.mount(el);
    const pending = isPending(s);
    const issues = pending ? [] : [...warnings, ...numbersOf(s).map((n) => `数字待核对：${n}`)];
    if (pending) frame.append(h("span", { class: "pending-mask" }, readOnly ? "撰写中…" : "未生成"));
    return h(
      "li",
      { class: `thumb${i === ed.current ? " active" : ""}${pending ? " pending" : ""}` },
      h("button", { class: "thumb-btn", "aria-label": `第 ${i + 1} 页：${s.title || LAYOUTS[s.layout].label}${pending ? "（未生成）" : ""}`, onclick: () => select(i) },
        h("span", { class: "thumb-num" }, String(i + 1)),
        frame,
        issues.length ? h("span", { class: "thumb-flag", title: issues.join("\n") }, "!") : null,
      ),
    );
  };

  const drawThumbs = () => thumbs.replaceChildren(...deck.slides.map(thumb));
  const sourceBox = h("div", { class: "source-box" });
  const drawMain = () => {
    const s = deck.slides[ed.current];
    const { el, warnings } = renderSlide(s, theme(), ctx(ed.current));
    main.mount(el);
    if (isPending(s)) {
      main.append(h("span", { class: "pending-mask big" }, readOnly ? "AI 正在撰写这一页…" : "这一页还没有生成"));
      warnBox.replaceChildren();
      sourceBox.replaceChildren();
      return;
    }
    const numbers = numbersOf(s);
    // Native replaceChildren() prints a null argument as the text "null", so no conditional children here.
    warnBox.replaceChildren(
      ...warnings.map((w) => h("div", { class: "notice warn" }, w)),
      ...(numbers.length ? [h("div", { class: "notice warn" }, `数字核对：${numbers.join("、")} 未在引用的原文中找到，请对照原文确认。`)] : []),
      ...slideHints(s, deck).map((t) => h("div", { class: "notice" }, t)),
    );
    const docs = app.sourcesOf?.(s) ?? [];
    sourceBox.replaceChildren(
      ...(docs.length
        ? [h("details", { class: "sources" },
            h("summary", {}, `查看原文（${docs.length} 个章节）`),
            docs.map((d) => h("div", { class: "source-doc" }, h("strong", {}, d.label), h("pre", {}, d.text))))]
        : []),
    );
  };
  const refreshCurrent = () => {
    drawMain();
    const li = thumbs.children[ed.current];
    if (li) li.replaceWith(thumb(deck.slides[ed.current], ed.current));
    updatePlaceholderCount();
  };
  const select = (i) => { ed.current = i; app.rerender(); };

  // ── deck toolbar ──
  const placeholderNote = h("span", { class: "muted" });
  const updatePlaceholderCount = () => {
    const done = deck.slides.filter((s) => !isPending(s));
    const n = JSON.stringify(done).split(PLACEHOLDER).length - 1;
    const nums = done.reduce((sum, s) => sum + numbersOf(s).length, 0);
    placeholderNote.textContent = [n ? `${n} 处「${PLACEHOLDER}」` : "", nums ? `${nums} 个数字待核对` : ""].filter(Boolean).join(" · ");
  };
  const exportBtn = h("button", {
    class: "btn primary",
    disabled: readOnly,
    onclick: async () => {
      exportBtn.disabled = true;
      try {
        const name = await downloadPptx(deck);
        app.notify("ok", `已导出「${name}」，请查看浏览器下载。`);
      } catch (err) {
        console.error("[req-deck] export failed", err);
        app.notify("err", `导出失败：${err.message}`);
      } finally {
        exportBtn.disabled = false;
      }
    },
  }, "导出 PPT");

  const toolbar = h(
    "div",
    { class: "editor-toolbar" },
    h("div", { class: "theme-picker", role: "radiogroup", "aria-label": "主题" },
      Object.values(THEMES).map((t) =>
        h("button", {
          class: `swatch${deck.theme === t.id ? " active" : ""}`,
          role: "radio",
          "aria-checked": String(deck.theme === t.id),
          title: t.name,
          style: `--sw-a:#${t.coverBg};--sw-b:#${t.accent};`,
          onclick: () => { deck.theme = t.id; touch(); app.rerender(); },
        }, h("span", { class: "visually-hidden" }, t.name)),
      ),
      h("span", { class: "muted" }, theme().name),
    ),
    placeholderNote,
    exportBtn,
  );

  // ── page operations ──
  const move = (delta) => {
    const i = ed.current;
    const j = i + delta;
    if (j < 0 || j >= deck.slides.length) return;
    [deck.slides[i], deck.slides[j]] = [deck.slides[j], deck.slides[i]];
    ed.current = j;
    touch();
    app.rerender();
  };
  const duplicate = () => {
    deck.slides.splice(ed.current + 1, 0, { ...structuredClone(deck.slides[ed.current]), id: newId() });
    ed.current += 1;
    touch();
    app.rerender();
  };
  const remove = () => {
    if (deck.slides.length <= 1) return;
    deck.slides.splice(ed.current, 1);
    ed.current = Math.max(0, ed.current - 1);
    touch();
    app.rerender();
  };
  const add = () => {
    deck.slides.splice(ed.current + 1, 0, blankSlide("bullets"));
    ed.current += 1;
    touch();
    app.rerender();
  };

  const pageOps = h(
    "div",
    { class: "page-ops" },
    h("span", { class: "muted" }, `第 ${ed.current + 1} / ${deck.slides.length} 页`),
    h("button", { class: "btn small-btn", disabled: readOnly || ed.current === 0, onclick: () => move(-1) }, "上移"),
    h("button", { class: "btn small-btn", disabled: readOnly || ed.current === deck.slides.length - 1, onclick: () => move(1) }, "下移"),
    h("button", { class: "btn small-btn", disabled: readOnly, onclick: duplicate }, "复制"),
    h("button", { class: "btn small-btn danger", disabled: readOnly || deck.slides.length <= 1, onclick: remove }, "删除"),
  );

  // ── form for the current slide ──
  const form = slideForm(deck, ed.current, readOnly || isPending(deck.slides[ed.current]), {
    onEdit: (slide) => { deck.slides[ed.current] = slide; touch(); refreshCurrent(); },
    onLayout: (layout) => { deck.slides[ed.current] = convertSlide(deck.slides[ed.current], layout); touch(); app.rerender(); },
    onMeta: () => { touch(); drawThumbs(); drawMain(); },
  });

  drawThumbs();
  drawMain();
  updatePlaceholderCount();
  queueMicrotask(() => thumbs.children[ed.current]?.scrollIntoView({ block: "nearest" }));

  return h(
    "section",
    { class: "editor" },
    toolbar,
    h(
      "div",
      { class: "editor-body" },
      h("aside", { class: "thumb-col" }, thumbs, h("button", { class: "btn add-slide", disabled: readOnly, onclick: add }, "＋ 新增一页")),
      h("div", { class: "editor-main" }, main, warnBox, sourceBox, pageOps, form),
    ),
  );
}

// ── per-layout form ──────────────────────────────────────────

function field(label, control, hint) {
  return h("label", { class: "field" }, h("span", { class: "field-label" }, label), control, hint ? h("span", { class: "field-hint" }, hint) : null);
}

function slideForm(deck, index, locked, { onEdit, onLayout, onMeta }) {
  const s = deck.slides[index];
  const inputs = {}; // name → element
  const input = (name, value, attrs = {}) => (inputs[name] = h("input", { type: "text", value: value ?? "", ...attrs }));
  const area = (name, value, rows = 4) => {
    const el = h("textarea", { rows });
    el.value = value ?? "";
    return (inputs[name] = el);
  };
  const v = (name) => inputs[name]?.value ?? "";

  // read the form back into a slide
  const collect = () => {
    const base = { id: s.id, layout: s.layout, title: v("title"), notes: v("notes"), sources: v("sources").split(/[；;]/).map((x) => x.trim()).filter(Boolean), refs: s.refs };
    switch (s.layout) {
      case "cover":
      case "closing":
        return { ...base, subtitle: v("subtitle") };
      case "summary":
        return { ...base, conclusion: v("conclusion"), points: lines(v("points")), ask: v("ask") };
      case "bullets":
        return { ...base, points: lines(v("points")) };
      case "cards":
        return { ...base, cards: lines(v("items")) };
      case "process":
        return { ...base, steps: lines(v("items")) };
      case "stats":
        return { ...base, stats: lines(v("stats")).map((l) => { const [value, label, source] = cells(l); return { value, label, source }; }), note: v("note") };
      case "table":
        return { ...base, columns: cells(v("columns")), rows: lines(v("rows")).map(cells) };
      case "two-column":
        return { ...base, left: { h: v("leftH"), points: lines(v("left")) }, right: { h: v("rightH"), points: lines(v("right")) } };
      default:
        return base;
    }
  };

  const fields = [
    field("版式", h("select", { onchange: (e) => onLayout(e.target.value) }, Object.entries(LAYOUTS).map(([k, l]) => h("option", { value: k, selected: k === s.layout }, l.label))), "换版式会尽量保留现有内容"),
    field(s.layout === "cover" ? "汇报标题" : "页面标题", input("title", s.title), s.layout === "cover" || s.layout === "closing" ? null : "建议写成结论句，如「规则引擎是一期重点」"),
  ];
  const max = LAYOUTS[s.layout].max;
  switch (s.layout) {
    case "cover": {
      fields.push(field("副标题", input("subtitle", s.subtitle)));
      const meta = (key, label) => {
        const el = h("input", { type: "text", value: deck.meta[key] || "", oninput: (e) => { deck.meta[key] = e.target.value.trim(); onMeta(); } });
        return field(label, el);
      };
      fields.push(h("div", { class: "field-grid" }, meta("presenter", "汇报人"), meta("department", "部门"), meta("date", "日期")));
      break;
    }
    case "closing":
      fields.push(field("副标题", input("subtitle", s.subtitle)));
      break;
    case "summary":
      fields.push(field("核心结论", area("conclusion", s.conclusion, 2)));
      fields.push(field("要点", area("points", s.points.join("\n"), 3), `每行一条，最多 ${max} 条`));
      fields.push(field("需要的决策", input("ask", s.ask), "留空则不显示决策栏"));
      break;
    case "bullets":
      fields.push(field("要点", area("points", s.points.join("\n"), 5), `每行一条，最多 ${max} 条`));
      break;
    case "cards":
      fields.push(field("卡片", area("items", pairText(s.cards), 5), `每行一张：标题：说明，最多 ${max} 张`));
      break;
    case "process":
      fields.push(field("步骤", area("items", pairText(s.steps), 5), `每行一步：标题：说明，最多 ${max} 步`));
      break;
    case "stats":
      fields.push(field("数字", area("stats", s.stats.map((x) => [x.value, x.label, x.source].filter((p, k) => p || k < 2).join(" | ")).join("\n"), 4), `每行一个：数值 | 说明 | 来源，最多 ${max} 个`));
      fields.push(field("补充说明", input("note", s.note)));
      break;
    case "table":
      fields.push(field("表头", input("columns", s.columns.join(" | ")), `用 | 分隔，最多 ${LAYOUTS.table.maxCols} 列`));
      fields.push(field("表格行", area("rows", s.rows.map((r) => r.join(" | ")).join("\n"), 5), `每行一条，用 | 分隔单元格，最多 ${LAYOUTS.table.maxRows} 行`));
      break;
    case "two-column":
      fields.push(h("div", { class: "field-grid two" },
        h("div", {}, field("左栏标题", input("leftH", s.left.h)), field("左栏要点", area("left", s.left.points.join("\n"), 4))),
        h("div", {}, field("右栏标题", input("rightH", s.right.h)), field("右栏要点", area("right", s.right.points.join("\n"), 4)))));
      break;
    default:
      break;
  }
  fields.push(field("来源", input("sources", (s.sources || []).join("；")), "不显示在页面上，导出时写入演讲者备注；多个用；分隔"));
  fields.push(field("讲稿备注", area("notes", s.notes, 3), "导出到 PPT 的演讲者备注"));

  const form = h("form", { class: "slide-form", onsubmit: (e) => e.preventDefault() }, h("fieldset", { disabled: locked }, fields));
  form.addEventListener("input", (e) => {
    if (e.target.tagName === "SELECT" || e.target.closest(".field-grid:not(.two)")) return; // layout select / deck meta handle themselves
    onEdit(normalizeSlide(collect()));
  });
  return form;
}
