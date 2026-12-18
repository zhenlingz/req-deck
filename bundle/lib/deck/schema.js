// Deck schema: the single source of truth for preview, editing and export.
// normalize*() accepts loose input (user edits now, AI output from M4) and
// returns a well-formed deck: known layouts only, counts clamped, strings only.
import { DEFAULT_THEME, THEMES } from "./themes.js";

export const SCHEMA_VERSION = 1;
export const PLACEHOLDER = "[待补充]";

/** Layout catalogue: label for the UI and item-count limits. */
export const LAYOUTS = {
  cover: { label: "封面" },
  summary: { label: "一页摘要", min: 2, max: 3 },
  bullets: { label: "要点", min: 1, max: 6 },
  cards: { label: "卡片 / 全景", min: 2, max: 6 },
  stats: { label: "关键数字", min: 1, max: 4 },
  table: { label: "表格", maxRows: 6, maxCols: 5 },
  process: { label: "流程", min: 2, max: 6 },
  "two-column": { label: "对比", min: 1, max: 5 },
  closing: { label: "结束页" },
};

const MAX_TEXT = 300; // hard cap per string; layout handles fitting

const str = (v) => (v === undefined || v === null ? "" : String(v)).replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
const strs = (v, max) => (Array.isArray(v) ? v : []).map(str).filter(Boolean).slice(0, max);
const pair = (v) => (typeof v === "string" ? splitPair(v) : { h: str(v?.h ?? v?.title), d: str(v?.d ?? v?.desc ?? v?.text) });

export const newId = () => Math.random().toString(36).slice(2, 10);

/** "数据接入：实时 + 离线" → { h: "数据接入", d: "实时 + 离线" } */
export function splitPair(text) {
  const t = str(text);
  const m = /^(.{1,16}?)[：:]\s*(.+)$/.exec(t);
  return m ? { h: m[1], d: m[2] } : { h: t, d: "" };
}
const joinPair = ({ h, d }) => (h && d ? `${h}：${d}` : h || d);

function padTo(list, min, make) {
  const out = [...list];
  while (out.length < min) out.push(make(out.length));
  return out;
}

/** Normalise one slide. Unknown layouts become bullets. */
export function normalizeSlide(raw = {}) {
  const layout = LAYOUTS[raw.layout] ? raw.layout : "bullets";
  const L = LAYOUTS[layout];
  const base = {
    id: str(raw.id) || newId(),
    layout,
    title: str(raw.title),
    notes: (raw.notes === undefined || raw.notes === null ? "" : String(raw.notes)).trim().slice(0, 2000),
    sources: strs(raw.sources, 6),
    refs: strs(raw.refs, 8), // section refs (F1-3) the content came from; used for number checks
  };
  switch (layout) {
    case "cover":
      return { ...base, subtitle: str(raw.subtitle) };
    case "closing":
      return { ...base, title: base.title || "谢谢", subtitle: str(raw.subtitle) };
    case "summary":
      return {
        ...base,
        conclusion: str(raw.conclusion),
        points: padTo(strs(raw.points, L.max), L.min, () => PLACEHOLDER),
        ask: str(raw.ask),
      };
    case "bullets":
      return { ...base, points: padTo(strs(raw.points, L.max), L.min, () => PLACEHOLDER) };
    case "cards":
      return { ...base, cards: padTo((raw.cards || []).map(pair).filter((c) => c.h || c.d).slice(0, L.max), L.min, () => ({ h: PLACEHOLDER, d: "" })) };
    case "process":
      return { ...base, steps: padTo((raw.steps || []).map(pair).filter((c) => c.h || c.d).slice(0, L.max), L.min, () => ({ h: PLACEHOLDER, d: "" })) };
    case "stats":
      return {
        ...base,
        stats: padTo(
          (raw.stats || []).map((s) => ({ value: str(s?.value), label: str(s?.label), source: str(s?.source) })).filter((s) => s.value || s.label).slice(0, L.max),
          L.min,
          () => ({ value: PLACEHOLDER, label: "", source: "" }),
        ),
        note: str(raw.note),
      };
    case "table": {
      let columns = strs(raw.columns, L.maxCols);
      let rows = (Array.isArray(raw.rows) ? raw.rows : []).filter(Array.isArray).map((r) => r.slice(0, L.maxCols).map(str)).filter((r) => r.some(Boolean));
      if (!columns.length && rows.length) [columns, ...rows] = rows; // header given as the first row
      if (!columns.length) columns = ["项目", "说明"];
      const width = columns.length;
      rows = rows.slice(0, L.maxRows).map((r) => [...r, ...Array(width).fill("")].slice(0, width));
      return { ...base, columns, rows: rows.length ? rows : [columns.map(() => PLACEHOLDER)] };
    }
    case "two-column": {
      const side = (v, fallback) => ({ h: str(v?.h ?? v?.title) || fallback, points: padTo(strs(v?.points, L.max), L.min, () => PLACEHOLDER) });
      return { ...base, left: side(raw.left, "现状"), right: side(raw.right, "目标") };
    }
    default:
      return base;
  }
}

export function normalizeDeck(raw = {}) {
  const slides = (Array.isArray(raw.slides) ? raw.slides : []).slice(0, 40).map(normalizeSlide);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: str(raw.id) || newId(),
    title: str(raw.title) || slides.find((s) => s.layout === "cover")?.title || "需求汇报",
    audience: raw.audience === "review" ? "review" : "leader",
    theme: THEMES[raw.theme] ? raw.theme : DEFAULT_THEME,
    meta: { presenter: str(raw.meta?.presenter), department: str(raw.meta?.department), date: str(raw.meta?.date) },
    slides,
    updatedAt: str(raw.updatedAt) || new Date().toISOString(),
  };
}

/** Content of any slide as generic { h, d } items, for layout switching. */
function itemsOf(s) {
  switch (s.layout) {
    case "bullets":
    case "summary":
      return s.points.map(splitPair);
    case "cards":
      return s.cards;
    case "process":
      return s.steps;
    case "stats":
      return s.stats.map((x) => ({ h: x.value, d: x.label }));
    case "two-column":
      return [...s.left.points, ...s.right.points].map(splitPair);
    case "table":
      return s.rows.map((r) => ({ h: r[0], d: r.slice(1).filter(Boolean).join("；") }));
    default:
      return s.subtitle ? [{ h: s.subtitle, d: "" }] : [];
  }
}

/** Switch a slide's layout, carrying its content over as well as possible. */
export function convertSlide(slide, to) {
  if (slide.layout === to) return slide;
  const items = itemsOf(slide).filter((i) => (i.h || i.d) && i.h !== PLACEHOLDER);
  const common = { id: slide.id, layout: to, title: slide.title, notes: slide.notes, sources: slide.sources, refs: slide.refs };
  const half = Math.ceil(items.length / 2);
  switch (to) {
    case "bullets":
      return normalizeSlide({ ...common, points: items.map(joinPair) });
    case "summary":
      return normalizeSlide({ ...common, conclusion: slide.conclusion || "", points: items.slice(0, 3).map(joinPair), ask: slide.ask || "" });
    case "cards":
      return normalizeSlide({ ...common, cards: items });
    case "process":
      return normalizeSlide({ ...common, steps: items });
    case "stats":
      return normalizeSlide({ ...common, stats: items.map(({ h, d }) => ({ value: h, label: d })) });
    case "table":
      if (slide.layout === "table") return slide;
      return normalizeSlide({ ...common, columns: ["项目", "说明"], rows: items.map(({ h, d }) => [h, d]) });
    case "two-column":
      return normalizeSlide({ ...common, left: { h: "现状", points: items.slice(0, half).map(joinPair) }, right: { h: "目标", points: items.slice(half).map(joinPair) } });
    case "cover":
      return normalizeSlide({ ...common, subtitle: items[0] ? joinPair(items[0]) : "" });
    case "closing":
      return normalizeSlide({ ...common, title: slide.layout === "cover" ? "谢谢" : slide.title || "谢谢", subtitle: "欢迎提问与讨论" });
    default:
      return normalizeSlide(common);
  }
}

/** A fresh slide for "add page". */
export function blankSlide(layout = "bullets") {
  return normalizeSlide({ layout, title: layout === "closing" ? "谢谢" : "新页面标题" });
}
