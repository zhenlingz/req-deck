// Plan → outline → write. The model plans the deck once (AI #1) and writes
// the body pages once (AI #2, streamed). Cover, summary, open-questions and
// closing pages are filled locally from the plan, so they cost nothing.
import { LAYOUTS, PLACEHOLDER, newId, normalizeDeck, normalizeSlide } from "../deck/schema.js";
import { docsFor, labelsFor } from "./context.js";
import { ObjectStream, extractJson } from "./json.js";
import { AiError } from "./client.js";
import { PLAN_MAX_TOKENS, WRITE_SYSTEM_PROMPT, planSystemPrompt, planUserPrompt, writeMaxTokens, writeUserPrompt } from "./prompts.js";

const OUTLINE_LAYOUTS = ["cover", "summary", "bullets", "cards", "stats", "table", "process", "two-column", "closing"];
const LOCAL_KINDS = new Set(["cover", "closing", "questions"]);

const str = (v, max = 200) => (v === undefined || v === null ? "" : String(v)).replace(/\s+/g, " ").trim().slice(0, max);
const list = (v) => (Array.isArray(v) ? v : []);

// ── Plan ─────────────────────────────────────────────────────

/** Make a model plan safe to show and edit: known layouts and refs only, counts capped. */
export function normalizePlan(raw, { refs = new Set(), audience = "leader" } = {}) {
  const ref = (r) => (refs.has(str(r)) ? str(r) : "");
  const refList = (v) => [...new Set(list(v).map(ref).filter(Boolean))].slice(0, 6);
  const title = str(raw?.title, 40) || "需求汇报";

  const outline = [];
  for (const s of list(raw?.slides).slice(0, 30)) {
    const layout = OUTLINE_LAYOUTS.includes(s?.layout) ? s.layout : "bullets";
    const slideTitle = str(s?.title, 60);
    if (layout === "cover" || layout === "closing") continue; // re-added below, exactly once
    if (/^目录$|待澄清|待确认问题/.test(slideTitle) && !list(s?.sources).length) continue; // generated locally
    outline.push({ id: newId(), layout, title: slideTitle || PLACEHOLDER, brief: str(s?.brief, 100), sources: refList(s?.sources) });
  }
  outline.unshift({ id: newId(), layout: "cover", kind: "cover", title, brief: "", sources: [] });
  outline.push({ id: newId(), layout: "closing", kind: "closing", title: "谢谢", brief: "", sources: [] });

  return {
    audience,
    title,
    subtitle: str(raw?.subtitle, 60),
    summary: {
      conclusion: str(raw?.summary?.conclusion, 80),
      points: list(raw?.summary?.points).map((p) => str(p, 80)).filter(Boolean).slice(0, 3),
      ask: str(raw?.summary?.ask, 60),
    },
    keyNumbers: list(raw?.keyNumbers)
      .map((k) => ({ value: str(k?.value, 20), label: str(k?.label, 30), source: ref(k?.source) }))
      .filter((k) => k.value)
      .slice(0, 6),
    openQuestions: list(raw?.openQuestions)
      .map((q) => ({ id: newId(), q: str(q?.q ?? q?.question, 80), source: ref(q?.source), type: ["missing", "vague", "conflict"].includes(q?.type) ? q.type : "missing", include: audience === "review" }))
      .filter((q) => q.q)
      .slice(0, 8),
    outline,
  };
}

/** Pages the model plans: review decks get the open-questions page from the app, so it is not in the model's budget. */
export const plannedPages = (audience, pages) => (audience === "review" ? pages - 1 : pages);

/** Prompts and token estimate for the planning call (shown before sending). */
export function planRequest({ settings, pages, context, fileCount }) {
  const planned = plannedPages(settings.audience, pages);
  const system = planSystemPrompt({ audience: settings.audience, pages: planned });
  const user = planUserPrompt({ ...settings, pages: planned, context, fileCount });
  return { system, user, maxTokens: PLAN_MAX_TOKENS, temperature: 0.3, feature: "plan" };
}

/** AI #1. @returns {Promise<{plan, repaired, truncated}>} */
export async function planDeck(ai, { settings, pages, context, fileCount }) {
  const res = await ai.complete(planRequest({ settings, pages, context, fileCount }));
  const parsed = extractJson(res.text);
  if (!parsed || !list(parsed.value.slides).length) {
    throw new AiError("parse", res.stopReason === "maxTokens" ? "大纲太长被截断，请减少勾选的内容或缩短汇报时长后重试。" : "AI 返回的大纲格式有误，请重试。");
  }
  const plan = normalizePlan(parsed.value, { refs: new Set(context.byRef.keys()), audience: settings.audience });
  return { plan, repaired: parsed.repaired, truncated: res.stopReason === "maxTokens" };
}

// ── Deck skeleton ────────────────────────────────────────────

const today = () => {
  const d = new Date();
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
};

/** Final page list: outline + an open-questions page (when any is ticked) before the closing page. */
export function pagesOf(plan) {
  const pages = plan.outline.filter((o) => o.kind !== "questions");
  const picked = plan.openQuestions.filter((q) => q.include);
  if (picked.length) {
    const closing = pages.findIndex((o) => o.kind === "closing");
    pages.splice(closing < 0 ? pages.length : closing, 0, { id: "questions", layout: "table", kind: "questions", title: `待澄清问题（${picked.length} 项）`, brief: "", sources: [...new Set(picked.map((q) => q.source).filter(Boolean))] });
  }
  return pages.map((p, i) => ({ ...p, i }));
}

const isLocal = (page, plan) => LOCAL_KINDS.has(page.kind) || (page.layout === "summary" && !!plan.summary.conclusion);

/** Final pages, and the subset the model has to write. */
export function splitPages(plan) {
  const pages = pagesOf(plan);
  return { pages, toWrite: pages.filter((p) => !isLocal(p, plan)) };
}

/** Closing subtitle: end on the ask instead of a bare "thank you". */
export function closingLine(plan, audience) {
  const ask = plan.summary?.ask?.replace(/^请(?=.)/, "");
  if (ask) return `${audience === "review" ? "需要会上确认" : "需要您决定"}：${ask}`;
  return audience === "review" ? "欢迎提出意见" : "欢迎提问与讨论";
}

/** A slide the app can fill without AI, or null. */
function localSlide(page, plan, context, audience) {
  const base = { layout: page.layout, title: page.title, refs: page.sources, sources: labelsFor(context, page.sources) };
  if (page.kind === "cover") return normalizeSlide({ layout: "cover", title: plan.title, subtitle: plan.subtitle });
  if (page.kind === "closing") return normalizeSlide({ layout: "closing", title: "谢谢", subtitle: closingLine(plan, audience) });
  if (page.kind === "questions") {
    const picked = plan.openQuestions.filter((q) => q.include).slice(0, 6);
    return normalizeSlide({
      ...base,
      layout: "table",
      columns: ["待澄清问题", "出处"],
      rows: picked.map((q) => [q.q, labelsFor(context, [q.source])[0] || "—"]),
      notes: "逐条确认负责人和答复时间；会后同步结论。",
    });
  }
  if (page.layout === "summary" && plan.summary.conclusion) {
    const notes = audience === "review"
      ? "开场先说这次评审想达成什么结论，再列出会上要逐项确认的事，请大家带着这几个问题听后面的内容。"
      : "开场先讲结论，再用三个要点支撑，最后提出需要的决策。";
    return normalizeSlide({ ...base, ...plan.summary, notes });
  }
  return null;
}

/** Placeholder for a page the model has not written yet. */
const pendingSlide = (page, context) => normalizeSlide({ layout: page.layout, title: page.title, refs: page.sources, sources: labelsFor(context, page.sources) });

/**
 * Build the deck for a confirmed outline: local pages filled, AI pages pending.
 * @returns {{ deck, toWrite: object[] }}  toWrite = pages for AI #2, with i = slide index
 */
export function deckSkeleton(plan, { context, settings, meta = {}, theme } = {}) {
  const { pages, toWrite } = splitPages(plan);
  const slides = pages.map((p) => {
    const slide = (isLocal(p, plan) && localSlide(p, plan, context, settings.audience)) || pendingSlide(p, context);
    return { ...slide, id: p.id === "questions" ? newId() : p.id };
  });
  const deck = normalizeDeck({
    title: plan.title,
    audience: settings.audience,
    theme,
    meta: { presenter: meta.presenter || "", department: meta.department || "", date: meta.date || today() },
    slides,
  });
  deck.slides.forEach((s, i) => { s.id = slides[i].id; });
  return { deck, toWrite };
}

// ── Write ────────────────────────────────────────────────────

/** Turn one model line into a slide for page `page`. */
export function slideFromLine(line, page, context) {
  const layout = LAYOUTS[line.layout] && !["cover", "closing"].includes(line.layout) ? line.layout : page.layout;
  const known = (r) => context.byRef.has(r);
  const refs = [...new Set([...list(line.sources).map((r) => str(r)).filter(known), ...page.sources])].slice(0, 8);
  const stats = list(line.stats).map((s) => ({ ...s, source: labelsFor(context, [str(s?.source)])[0] || "" }));
  return normalizeSlide({ ...line, id: page.id, layout, title: page.title || str(line.title, 60) /* the outline title was confirmed by the user */, stats, refs, sources: labelsFor(context, refs) });
}

/** Prompts for writing `pages` (subset of the outline). */
export function writeRequest({ plan, settings, pages, context }) {
  const docs = docsFor(context, pages.flatMap((p) => p.sources));
  return {
    system: WRITE_SYSTEM_PROMPT,
    user: writeUserPrompt({ plan, audience: settings.audience, pages, docs }),
    maxTokens: writeMaxTokens(pages.length),
    temperature: 0.5,
    feature: "write",
    extra: { pages: pages.map((p) => p.i) },
  };
}

/**
 * AI #2, streamed. Calls onSlide(index, slide) as each page arrives.
 * @returns {Promise<{ written: number[], missing: number[], stopReason, error?, dropped }>}
 */
export async function writeSlides(ai, { plan, settings, pages, context, onSlide, signal }) {
  const byIndex = new Map(pages.map((p) => [p.i, p]));
  const remaining = [...pages];
  const written = [];
  const scanner = new ObjectStream();
  let dropped = 0;

  const accept = (line) => {
    const idx = Number(line?.i);
    const page = byIndex.get(idx) ?? (Number.isInteger(idx) ? null : remaining[0]); // tolerate a missing "i"
    if (!page || !remaining.includes(page)) { dropped++; return; }
    remaining.splice(remaining.indexOf(page), 1);
    written.push(page.i);
    onSlide(page.i, slideFromLine(line, page, context));
  };

  const res = await ai.stream(writeRequest({ plan, settings, pages, context }), (delta) => scanner.push(delta).forEach(accept), signal);
  return { written, missing: remaining.map((p) => p.i), stopReason: res.stopReason, error: res.error, dropped: dropped + scanner.bad };
}
