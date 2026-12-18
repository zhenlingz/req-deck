// 需求汇报 PPT 助手 — app shell.
// M2: local parsing → section tree → pick sections + audience.
// M3: slide editor + .pptx export.
// M4: plan (AI #1) → outline review → streamed writing (AI #2) → number check.
// M6: generated decks auto-save to anna.storage (deck only, never the source text).
import { h, formatBytes } from "./lib/dom.js";
import { applyColorMode, connectHost } from "./lib/host.js";
import { ACCEPT_ATTR, ACCEPTED, LIMITS, screenFiles, makeEntry } from "./lib/files.js";
import { ingestFile } from "./lib/ingest/index.js";
import { flattenSections, sectionBody } from "./lib/ingest/sections.js";
import { editorView } from "./lib/editor.js";
import { LAYOUTS, newId } from "./lib/deck/schema.js";
import { buildContext, labelsFor } from "./lib/ai/context.js";
import { AiError, createAi, toAiError } from "./lib/ai/client.js";
import { createDemoLlm, demoContext } from "./lib/ai/demo.js";
import { estimate } from "./lib/ai/prompts.js";
import { deckSkeleton, pagesOf, planDeck, planRequest, splitPages, writeRequest, writeSlides } from "./lib/ai/pipeline.js";
import { uncheckedNumbers } from "./lib/verify.js";
import { MAX_WORKS, createWorks } from "./lib/works.js";
import { titleHint } from "./lib/deck/lint.js";

const STEPS = [
  { id: 1, label: "上传材料" },
  { id: 2, label: "内容与对象" },
  { id: 3, label: "确认大纲" },
  { id: 4, label: "编辑导出" },
];

const AUDIENCES = {
  leader: { label: "向领导汇报", goal: "争取决策", desc: "结论先行：价值、投入、风险，以及需要拍板的事项" },
  review: { label: "需求评审会", goal: "对齐范围", desc: "完整覆盖：范围、流程、规则、验收标准和待澄清问题" },
};
const MINUTES = [5, 10, 15, 20, 30];

/** Selected-content budget (estimated tokens sent to the planner in M4). */
const SOFT_LIMIT = 12000;
const HARD_LIMIT = 30000;

const state = {
  step: 1,
  host: null,
  files: [], // see makeEntry(); status parsing → ready | error
  selected: new Set(), // section ids whose own content is included
  notices: [], // { kind: "warn"|"err"|"ok", text }
  settings: { audience: "leader", minutes: 10 }, // may be prefilled by entry_payload
  ai: null, // createAi(anna.llm)
  aiBlocked: null, // "disabled" (dev --no-llm) | "standalone" (no host): offer demo output instead
  demo: false, // current plan/deck came from the demo model
  planning: null, // { startedAt, demo } while AI #1 runs
  planError: null,
  plan: null, // normalizePlan() + signature of the inputs it was made from
  context: null, // buildContext() the plan was made from (refs → section text)
  deck: null, // see deck/schema.js
  run: null, // writing state: { status, total, done, pending: Set<slideId>, error, reason }
  editor: null, // { current }
  usage: { calls: 0, cu: 0, cuKnown: false, tokens: 0 },
  works: null, // createWorks(anna.storage)
  savedWorks: [], // index entries, newest first: { id, title, audience, slides, savedAt }
  deckPlan: null, // the plan object the open deck was written from (same object → same saved work)
  deckContext: null, // the sections the open deck was written from; null for a reopened work (source text is never saved)
};

const $view = document.getElementById("view");
const $stepper = document.getElementById("stepper");
const $hostStatus = document.getElementById("host-status");
const $usage = document.getElementById("usage-status");
const $save = document.getElementById("save-status");
const $toast = document.getElementById("toast");

let toastTimer = 0;
function notify(kind, text) {
  $toast.className = `toast notice ${kind}`;
  $toast.textContent = text;
  $toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $toast.hidden = true; }, 5000);
}

// ── Derived state ────────────────────────────────────────────

const readyFiles = () => state.files.filter((f) => f.status === "ready");
const isParsing = () => state.files.some((f) => f.status === "parsing");
const allSections = () => readyFiles().flatMap((f) => flattenSections(f.doc.sections));
const selectedSections = () => allSections().filter((s) => state.selected.has(s.id));
const selectedTokens = () => selectedSections().reduce((n, s) => n + s.ownTokens, 0);

function canEnter(step) {
  if (step <= 1) return true;
  if (step === 2) return readyFiles().length > 0 && !isParsing();
  if (step === 3) return (canEnter(2) && selectedTokens() > 0 && selectedTokens() <= HARD_LIMIT) || !!state.plan;
  if (step === 4) return !!state.deck;
  return false;
}

/**
 * Rough page count for the chosen audience and duration: cover and closing
 * included, and for review decks the open-questions page too. About 1.5 min
 * per content page for leaders, a little faster for reviews.
 */
function pagesFor({ audience, minutes }) {
  return audience === "leader"
    ? Math.max(6, Math.min(20, Math.round(minutes * 0.6) + 2))
    : Math.max(7, Math.min(24, Math.round(minutes * 0.7) + 3));
}

// ── Rendering ────────────────────────────────────────────────

function render() {
  while (state.step > 1 && !canEnter(state.step)) state.step--; // e.g. a file was removed
  renderStepper();
  const scroll = $view.scrollTop;
  $view.replaceChildren(VIEWS[state.step]());
  $view.classList.toggle("wide", state.step >= 3);
  $view.scrollTop = scroll;
  renderUsage();
}

function renderUsage() {
  const u = state.usage;
  $usage.textContent = u.calls
    ? `本次会话 AI 调用 ${u.calls} 次${u.cuKnown ? ` · 消耗 ${Math.round(u.cu * 100) / 100} CU` : ""}${u.tokens ? ` · 约 ${u.tokens.toLocaleString()} tokens` : ""}`
    : "本次会话 AI 消耗：0";
  if (state.aiBlocked === "quota") $usage.textContent += " · AI 额度已用完";
}

function recordUsage(u) {
  if (u.model === "demo") return;
  state.usage.calls++;
  if (u.cu !== null) {
    state.usage.cu += u.cu;
    state.usage.cuKnown = true;
  }
  state.usage.tokens += u.inputTokens + u.outputTokens;
  renderUsage();
}

// planning timer
setInterval(() => {
  const el = document.querySelector(".elapsed[data-since]");
  if (el) el.textContent = `已用 ${Math.round((Date.now() - Number(el.dataset.since)) / 1000)} 秒`;
}, 1000);

function renderStepper() {
  $stepper.replaceChildren(
    ...STEPS.map((s) =>
      h(
        "button",
        {
          class: `step ${s.id === state.step ? "active" : ""} ${s.id < state.step ? "done" : ""}`,
          "aria-current": s.id === state.step ? "step" : null,
          disabled: s.id !== state.step && !canEnter(s.id),
          onclick: () => goTo(s.id),
        },
        h("span", { class: "num" }, s.id < state.step ? "✓" : s.id),
        h("span", { class: "label" }, s.label),
      ),
    ),
  );
}

function goTo(step) {
  if (!canEnter(step)) return;
  state.step = step;
  render();
  $view.scrollTop = 0;
}

function noticeList() {
  return state.notices.map((n) => h("div", { class: `notice ${n.kind}` }, n.text));
}

// ── Saved works (auto-save) ──────────────────────────────────

const pad2 = (n) => String(n).padStart(2, "0");
const clock = (iso) => { const d = new Date(iso); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${clock(iso)}`; };

/** Save the open deck soon. Demo decks are sample content and are not saved. */
function autosave() {
  if (!state.works?.available || !state.deck || state.demo) return;
  state.works.schedule(() => (state.demo ? null : state.deck));
}

function renderSave(status, detail) {
  $save.hidden = false;
  $save.className = "save-status muted";
  if (status === "saving") $save.textContent = "正在保存…";
  else if (status === "saved") {
    state.savedWorks = [detail, ...state.savedWorks.filter((w) => w.id !== detail.id)].slice(0, MAX_WORKS);
    $save.textContent = `已自动保存 ${clock(detail.savedAt)}`;
  } else {
    $save.className = "save-status warn-text";
    $save.textContent = "自动保存失败，请先导出 PPT 留底";
  }
}

async function loadWorks() {
  try {
    state.savedWorks = (await state.works.list()).slice(0, MAX_WORKS);
  } catch (err) {
    console.warn("[req-deck] could not list saved works", err?.code || err?.message || err);
    state.savedWorks = [];
  }
  render();
}

async function openWork(id) {
  if (state.deck?.id === id) return goTo(4);
  state.works.flush();
  let deck = null;
  try {
    deck = await state.works.load(id);
  } catch (err) {
    console.warn("[req-deck] could not load a saved work", err?.code || err?.message || err);
  }
  if (!deck) {
    notify("err", "读取这个作品失败，可能已被删除，请稍后重试。");
    return;
  }
  Object.assign(state, { deck, deckPlan: null, deckContext: null, run: null, demo: false, editor: { current: 0 }, step: 4 });
  render();
  $view.scrollTop = 0;
}

async function deleteWork(id) {
  if (state.deck?.id === id) {
    state.works.schedule(() => null); // drop a save that is still waiting
    Object.assign(state, { deck: null, deckPlan: null, deckContext: null, run: null });
  }
  try {
    await state.works.remove(id);
    state.savedWorks = state.savedWorks.filter((w) => w.id !== id);
    notify("ok", "作品已删除。");
  } catch (err) {
    console.warn("[req-deck] delete failed", err?.code || err?.message || err);
    notify("err", "删除失败，请稍后重试。");
  }
  render();
}

function worksPanel() {
  if (!state.savedWorks.length) return null;
  const writing = state.run?.status === "running";
  const item = (w) => {
    const open = state.deck?.id === w.id;
    return h(
      "li",
      { class: "file-item work-item" },
      h("span", { class: "file-badge" }, "PPT"),
      h(
        "div",
        { class: "file-info" },
        h("span", { class: "file-name", title: w.title }, w.title),
        h("span", { class: "file-meta" }, [AUDIENCES[w.audience]?.label, `${w.slides} 页`, when(w.savedAt) && `保存于 ${when(w.savedAt)}`, open && "当前打开"].filter(Boolean).join(" · ")),
      ),
      h(
        "div",
        { class: "work-ops" },
        h("button", { class: "btn small-btn", disabled: writing && !open, title: writing && !open ? "AI 撰写完成后再打开其他作品" : null, onclick: () => openWork(w.id) }, open ? "继续编辑" : "打开"),
        open && writing ? null : confirmButton("删除", "再点一次删除", () => deleteWork(w.id), "btn small-btn danger"),
      ),
    );
  };
  return h(
    "section",
    { class: "panel" },
    h("h2", {}, "最近的作品"),
    h("p", { class: "lead" }, "生成的 PPT 会自动保存在你的 Anna 账号里。只保存 PPT 内容，不保存上传的文件和原文。"),
    h("ul", { class: "file-list" }, state.savedWorks.slice(0, 8).map(item)),
  );
}

// ── Step 1: upload + local parsing ───────────────────────────

function viewUpload() {
  const input = h("input", {
    type: "file",
    multiple: true,
    accept: ACCEPT_ATTR,
    class: "visually-hidden",
    id: "file-input",
    onchange: (e) => {
      addFiles([...e.target.files]);
      e.target.value = "";
    },
  });

  const zone = h(
    "label",
    { class: "dropzone", for: "file-input" },
    h("strong", {}, "拖拽文件到这里，或点击选择"),
    h("span", {}, "需求文档、会议纪要、方案材料都可以"),
    h("span", { class: "hint" }, `支持 ${Object.values(ACCEPTED).map((a) => a.label).join(" / ")} · 最多 ${LIMITS.maxFiles} 个 · 单个 ≤ 20 MB · 文件只在本地解析，不会上传`),
  );
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("over");
    addFiles([...e.dataTransfer.files]);
  });

  const list = h("ul", { class: "file-list" }, state.files.map(fileItem));
  const next = h(
    "button",
    { class: "btn primary", disabled: !canEnter(2), onclick: () => goTo(2) },
    isParsing() ? "正在解析…" : "下一步：选择内容与汇报对象",
  );

  const upload = h(
    "section",
    { class: "panel" },
    h("h2", {}, "上传汇报材料"),
    h("p", { class: "lead" }, "把要汇报的需求相关文件放进来。文件在你的浏览器里解析成章节，下一步再选择哪些内容参与生成。"),
    input,
    zone,
    list,
    noticeList(),
    h("div", { class: "actions" }, next),
  );
  const works = worksPanel();
  return works ? h("div", { class: "stack" }, upload, works) : upload;
}

function fileItem(f) {
  let meta;
  if (f.status === "parsing") meta = h("span", { class: "file-meta" }, h("span", { class: "spinner", "aria-hidden": "true" }), `${formatBytes(f.size)} · 解析中…`);
  else if (f.status === "error") meta = h("span", { class: "file-meta err" }, `${formatBytes(f.size)} · ${f.error}`);
  else meta = h("span", { class: "file-meta" }, `${formatBytes(f.size)} · ${f.doc.stats.sections} 个章节 · 约 ${f.doc.stats.tokens.toLocaleString()} tokens`);

  return h(
    "li",
    { class: `file-item ${f.status}` },
    h("span", { class: "file-badge" }, f.ext),
    h(
      "div",
      { class: "file-info" },
      h("span", { class: "file-name", title: f.name }, f.name),
      meta,
      f.doc?.warnings.length ? h("span", { class: "file-warn" }, f.doc.warnings.join("；")) : null,
    ),
    h("button", { class: "file-remove", title: "移除", "aria-label": `移除 ${f.name}`, onclick: () => removeFile(f.id) }, "×"),
  );
}

async function addFiles(picked) {
  const { accepted, rejected } = screenFiles(picked, state.files);
  state.notices = rejected.map((r) => ({ kind: "warn", text: `「${r.name}」未添加：${r.reason}` }));
  const entries = accepted.map(makeEntry);
  state.files.push(...entries);
  render();

  for (const entry of entries) {
    try {
      const doc = await ingestFile(entry.file, entry.id);
      if (!state.files.includes(entry)) continue; // removed while parsing
      entry.doc = doc;
      entry.status = "ready";
      flattenSections(doc.sections).forEach((s) => { if (!s.noise) state.selected.add(s.id); });
    } catch (err) {
      console.warn(`[req-deck] parse failed: ${entry.name}`, err);
      entry.status = "error";
      entry.error = err?.message || "解析失败";
    }
    render();
  }
}

function removeFile(id) {
  const entry = state.files.find((f) => f.id === id);
  if (entry?.doc) flattenSections(entry.doc.sections).forEach((s) => state.selected.delete(s.id));
  state.files = state.files.filter((f) => f.id !== id);
  state.notices = [];
  render();
}

// ── Step 2: content + audience ───────────────────────────────

function viewSettings() {
  const summary = h("div", { class: "selection-summary" });
  const next = h("button", { class: "btn primary", onclick: () => goTo(3) }, state.plan ? "下一步：查看大纲" : "下一步：生成大纲");
  const boxes = new Map(); // section id → checkbox
  const fileTotals = new Map(); // file id → element showing selected tokens

  const refresh = () => {
    for (const f of readyFiles()) {
      for (const s of flattenSections(f.doc.sections)) {
        const box = boxes.get(s.id);
        const ids = [s, ...flattenSections(s.children)].map((x) => x.id);
        const on = ids.filter((id) => state.selected.has(id)).length;
        box.checked = on === ids.length;
        box.indeterminate = on > 0 && on < ids.length;
      }
      const picked = flattenSections(f.doc.sections).filter((s) => state.selected.has(s.id)).reduce((n, s) => n + s.ownTokens, 0);
      fileTotals.get(f.id).textContent = `已选约 ${picked.toLocaleString()} / ${f.doc.stats.tokens.toLocaleString()} tokens`;
    }
    const count = selectedSections().length;
    const tokens = selectedTokens();
    let note = null;
    if (!tokens) note = h("div", { class: "notice err" }, "请至少勾选一个章节。");
    else if (tokens > HARD_LIMIT) note = h("div", { class: "notice err" }, `所选内容约 ${tokens.toLocaleString()} tokens，超过单次生成上限（${HARD_LIMIT.toLocaleString()}）。请只保留与本次汇报相关的章节。`);
    else if (tokens > SOFT_LIMIT) note = h("div", { class: "notice warn" }, "所选内容较多，生成会更慢、消耗更多额度。建议只保留与本次汇报直接相关的章节。");
    summary.replaceChildren(
      ...[
        h("strong", {}, `已选 ${count} 个章节 · 约 ${tokens.toLocaleString()} tokens`),
        h("span", { class: "muted" }, "只有勾选的内容会在生成时发送给 AI"),
        note,
      ].filter(Boolean),
    );
    next.disabled = !canEnter(3);
    renderStepper();
  };

  const toggle = (section, on) => {
    [section, ...flattenSections(section.children)].forEach((s) => (on ? state.selected.add(s.id) : state.selected.delete(s.id)));
    refresh();
  };
  const setFile = (f, on) => {
    flattenSections(f.doc.sections).forEach((s) => (on ? state.selected.add(s.id) : state.selected.delete(s.id)));
    refresh();
  };

  const row = (s) => {
    const box = h("input", { type: "checkbox", "aria-label": s.title, onchange: (e) => toggle(s, e.target.checked) });
    boxes.set(s.id, box);
    const body = sectionBody(s);
    const preview = h("div", { class: "section-preview", hidden: true }, body.length > 400 ? `${body.slice(0, 400)}…` : body || "（本节没有正文，内容在子章节中）");
    const tokens = s.children.length ? s.totalTokens : s.ownTokens;
    return h(
      "li",
      { class: `section-row${s.noise ? " noise" : ""}`, style: `--depth:${s.depth - 1}` },
      h(
        "div",
        { class: "section-line" },
        h("label", { class: "section-title" }, box, h("span", {}, s.title)),
        s.noise && s.depth === 1 ? h("span", { class: "tag" }, "默认排除") : null,
        h("span", { class: "section-tokens" }, `约 ${tokens.toLocaleString()}`),
        h("button", { class: "btn link small", "aria-expanded": "false", onclick: (e) => { preview.hidden = !preview.hidden; e.target.setAttribute("aria-expanded", String(!preview.hidden)); e.target.textContent = preview.hidden ? "预览" : "收起"; } }, "预览"),
      ),
      preview,
    );
  };

  const fileGroups = readyFiles().map((f) => {
    const total = h("span", { class: "muted" });
    fileTotals.set(f.id, total);
    return h(
      "div",
      { class: "file-group" },
      h(
        "div",
        { class: "file-group-head" },
        h("div", { class: "file-group-title" }, h("span", { class: "file-badge" }, f.ext), h("strong", { title: f.name }, f.doc.title)),
        total,
        h("div", { class: "file-group-actions" }, h("button", { class: "btn link small", onclick: () => setFile(f, true) }, "全选"), h("button", { class: "btn link small", onclick: () => setFile(f, false) }, "清空")),
      ),
      h("ul", { class: "section-tree" }, flattenSections(f.doc.sections).map(row)),
    );
  });

  const failed = state.files.filter((f) => f.status === "error");

  const view = h(
    "div",
    { class: "stack" },
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "向谁汇报"),
      h("p", { class: "lead" }, "汇报对象决定 PPT 的叙事顺序和详略。"),
      h(
        "div",
        { class: "choice-grid", role: "radiogroup", "aria-label": "汇报对象" },
        Object.entries(AUDIENCES).map(([key, a]) =>
          h(
            "label",
            { class: `choice${state.settings.audience === key ? " selected" : ""}` },
            h("input", {
              type: "radio",
              name: "audience",
              value: key,
              checked: state.settings.audience === key,
              onchange: () => { state.settings.audience = key; render(); },
            }),
            h("span", { class: "choice-title" }, a.label, h("span", { class: "choice-goal" }, a.goal)),
            h("span", { class: "choice-desc" }, a.desc),
          ),
        ),
      ),
      h(
        "div",
        { class: "field-row" },
        h("label", { for: "minutes" }, "汇报时长"),
        h(
          "select",
          { id: "minutes", onchange: (e) => { state.settings.minutes = Number(e.target.value); render(); } },
          MINUTES.map((m) => h("option", { value: m, selected: m === state.settings.minutes }, `${m} 分钟`)),
        ),
        h("span", { class: "muted" }, `预计约 ${pagesFor(state.settings)} 页`),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "选择参与生成的内容"),
      h("p", { class: "lead" }, "勾选与本次汇报相关的章节。目录、修订记录等已默认排除。"),
      failed.length ? h("div", { class: "notice warn" }, `${failed.map((f) => `「${f.name}」`).join("、")}解析失败，已跳过。`) : null,
      fileGroups,
      summary,
      h("div", { class: "actions" }, h("button", { class: "btn", onclick: () => goTo(1) }, "上一步"), next),
    ),
  );
  queueMicrotask(refresh);
  return view;
}

// ── Step 3: plan (AI #1) + outline review ────────────────────

const signatureOf = (context) => `${context.signature}|${state.settings.audience}|${state.settings.minutes}`;
const demoAi = () => createAi(createDemoLlm(), {});
/** The material the current plan was written from: the demo's fictional source for demo output, else the user's selection. */
const planSource = () => (state.demo ? demoContext() : state.context);
const isBlocked = () => state.aiBlocked === "disabled" || state.aiBlocked === "standalone";
/** The last real call said the quota is used up: offer the demo next to "retry" (retrying costs nothing while it is). */
const outOfQuota = () => state.aiBlocked === "quota";
const BLOCKING = new Set(["disabled", "standalone", "quota"]);

/** A button that needs a second click, for actions that spend quota again (no confirm() in the sandbox). */
function confirmButton(label, confirmLabel, onConfirm, cls = "btn") {
  const b = h("button", {
    class: cls,
    onclick: () => {
      if (b.dataset.armed) return onConfirm();
      b.dataset.armed = "1";
      b.textContent = confirmLabel;
      b.classList.add("armed");
      setTimeout(() => {
        if (!b.isConnected) return;
        delete b.dataset.armed;
        b.textContent = label;
        b.classList.remove("armed");
      }, 5000);
    },
  }, label);
  return b;
}

function viewOutline() {
  if (state.plan && !state.planning) return viewPlanReview();
  return viewPlanStart();
}

function viewPlanStart() {
  const a = AUDIENCES[state.settings.audience];
  const context = buildContext(readyFiles(), state.selected);
  const pages = pagesFor(state.settings);
  const req = planRequest({ settings: state.settings, pages, context, fileCount: readyFiles().length });
  const inTokens = estimate(req.system, req.user);
  const outTokens = 500 + 150 * pages;

  let body;
  if (state.planning) {
    body = h("div", { class: "working" }, h("span", { class: "spinner", "aria-hidden": "true" }), h("span", {}, state.planning.demo ? "正在载入示例结果…" : "AI 正在阅读材料并规划大纲，通常需要 20–60 秒…"), h("span", { class: "muted elapsed", "data-since": state.planning.startedAt }));
  } else {
    body = h(
      "div",
      { class: "stack-sm" },
      state.planError ? h("div", { class: `notice ${isBlocked() || outOfQuota() ? "warn" : "err"}` }, state.planError.message) : null,
      h("div", { class: "estimate" }, `本次规划会调用 1 次 AI：发送约 ${inTokens.toLocaleString()} tokens，返回约 ${outTokens.toLocaleString()} tokens。实际消耗以 Anna 计费为准。`),
    );
  }

  const actions = [h("button", { class: "btn", disabled: !!state.planning, onclick: () => goTo(2) }, "上一步")];
  const demoButton = h("button", { class: "btn primary", disabled: !!state.planning, onclick: () => runPlan({ demo: true }) }, "载入示例结果（不消耗额度）");
  if (isBlocked()) actions.push(demoButton);
  else if (outOfQuota()) actions.push(h("button", { class: "btn", disabled: !!state.planning, onclick: () => runPlan() }, "重试"), demoButton);
  else actions.push(h("button", { class: "btn primary", disabled: !!state.planning, onclick: () => runPlan() }, state.planError ? "重试" : "生成大纲"));

  return h(
    "section",
    { class: "panel" },
    h("h2", {}, "生成大纲"),
    h("p", { class: "lead" }, "AI 会通读你勾选的内容，给出一页摘要、关键数字、待澄清问题和每页大纲。你确认大纲后，才会撰写正文。"),
    h(
      "ul",
      { class: "facts" },
      h("li", {}, `汇报对象：${a.label}（${a.goal}）`),
      h("li", {}, `汇报时长：${state.settings.minutes} 分钟，约 ${pages} 页`),
      h("li", {}, `发送给 AI 的内容：${context.docs.length} 个章节，约 ${context.tokens.toLocaleString()} tokens`),
    ),
    body,
    isBlocked() || outOfQuota() ? h("p", { class: "muted" }, "示例结果基于虚构文件生成，与当前上传的文件无关。") : null,
    h("div", { class: "actions" }, actions),
  );
}

async function runPlan({ demo = false } = {}) {
  const context = buildContext(readyFiles(), state.selected);
  const pages = pagesFor(state.settings);
  state.planning = { startedAt: Date.now(), demo };
  state.planError = null;
  render();
  try {
    // Demo output cites the fictional source, so its refs are checked against that, not the upload.
    const { plan, truncated } = demo
      ? await planDeck(demoAi(), { settings: state.settings, pages, context: demoContext(), fileCount: 1 })
      : await planDeck(state.ai, { settings: state.settings, pages, context, fileCount: readyFiles().length });
    plan.signature = signatureOf(context);
    state.plan = plan;
    state.context = context;
    state.demo = demo;
    if (!demo && outOfQuota()) state.aiBlocked = null; // the quota is back
    if (truncated) notify("warn", "大纲输出达到长度上限，末尾可能不完整，请检查后再撰写。");
  } catch (err) {
    console.warn("[req-deck] plan failed", err);
    state.planError = err instanceof AiError ? err : toAiError(err);
    if (BLOCKING.has(state.planError.kind)) state.aiBlocked = state.planError.kind;
  } finally {
    state.planning = null;
    render();
  }
}

function viewPlanReview() {
  const plan = state.plan;
  const stale = plan.signature !== signatureOf(buildContext(readyFiles(), state.selected));
  const running = state.run?.status === "running";
  const { pages, toWrite } = splitPages(plan);
  const outline = plan.outline;

  // live summary line (text edits don't re-render; structure changes do)
  const totals = h("div", { class: "estimate" });
  const refreshTotals = () => {
    const req = writeRequest({ plan, settings: state.settings, pages: toWrite, context: planSource() });
    totals.textContent = `共 ${pages.length} 页：AI 撰写 ${toWrite.length} 页，其余由 App 直接生成。撰写会调用 1 次 AI：发送约 ${estimate(req.system, req.user).toLocaleString()} tokens，返回约 ${(320 * toWrite.length).toLocaleString()} tokens。`;
  };
  refreshTotals();

  const move = (idx, delta) => {
    const j = idx + delta;
    if (j < 1 || j > outline.length - 2) return; // cover and closing stay put
    [outline[idx], outline[j]] = [outline[j], outline[idx]];
    render();
  };
  const layoutOptions = Object.entries(LAYOUTS).filter(([k]) => k !== "cover" && k !== "closing");

  const row = (o, idx) => {
    const fixed = o.kind === "cover" || o.kind === "closing";
    const hint = h("div", { class: "field-hint outline-hint" });
    const showHint = () => { hint.textContent = fixed ? "" : titleHint(o.title, o.layout); hint.hidden = !hint.textContent; };
    const title = h("input", {
      type: "text",
      class: "outline-title",
      value: o.kind === "cover" ? plan.title : o.title,
      disabled: o.kind === "closing",
      "aria-label": `第 ${idx + 1} 页标题`,
      oninput: (e) => {
        o.title = e.target.value.trim();
        if (o.kind === "cover") plan.title = o.title;
        showHint();
      },
    });
    showHint();
    return h(
      "li",
      { class: "outline-row" },
      h("span", { class: "outline-num" }, String(idx + 1)),
      fixed
        ? h("span", { class: "tag" }, o.kind === "cover" ? "封面" : "结束页")
        : h("select", { "aria-label": `第 ${idx + 1} 页版式`, onchange: (e) => { o.layout = e.target.value; render(); } }, layoutOptions.map(([k, l]) => h("option", { value: k, selected: k === o.layout }, l.label))),
      h(
        "div",
        { class: "outline-text" },
        title,
        hint,
        fixed ? null : h("input", { type: "text", class: "outline-brief", value: o.brief, placeholder: "这一页要讲什么（写给 AI 的提示）", "aria-label": `第 ${idx + 1} 页要点提示`, oninput: (e) => { o.brief = e.target.value.trim(); } }),
        o.sources.length ? h("div", { class: "chips" }, labelsFor(planSource(), o.sources).map((l) => h("span", { class: "chip" }, l))) : null,
      ),
      fixed
        ? h("span")
        : h(
            "div",
            { class: "outline-ops" },
            h("button", { class: "btn link small", disabled: idx <= 1, "aria-label": "上移", onclick: () => move(idx, -1) }, "↑"),
            h("button", { class: "btn link small", disabled: idx >= outline.length - 2, "aria-label": "下移", onclick: () => move(idx, 1) }, "↓"),
            h("button", { class: "btn link small danger", "aria-label": "删除这一页", onclick: () => { outline.splice(idx, 1); render(); } }, "删除"),
          ),
    );
  };

  const addPage = () => {
    outline.splice(outline.length - 1, 0, { id: newId(), layout: "bullets", title: "", brief: "", sources: [] });
    render();
  };

  // side panel
  const sm = plan.summary;
  const review = (plan.audience ?? state.settings.audience) === "review";
  const summaryBox = h(
    "div",
    { class: "side-block" },
    h("h3", {}, review ? "本次评审要确认的事项" : "一页摘要"),
    field(review ? "评审目标" : "核心结论", Object.assign(h("textarea", { rows: 3, oninput: (e) => { sm.conclusion = e.target.value.trim(); } }), { value: sm.conclusion })),
    field(review ? "要确认的事项（每行一条）" : "支撑要点（每行一条）", Object.assign(h("textarea", { rows: 4, oninput: (e) => { sm.points = e.target.value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 3); } }), { value: sm.points.join("\n") })),
    field(review ? "需要会上拍板" : "需要的决策", h("input", { type: "text", value: sm.ask, oninput: (e) => { sm.ask = e.target.value.trim(); } }), "也会显示在结束页上"),
  );
  const numbersBox = plan.keyNumbers.length
    ? h("div", { class: "side-block" }, h("h3", {}, "关键数字"), h("ul", { class: "kv" }, plan.keyNumbers.map((k) => h("li", {}, h("strong", {}, k.value), h("span", {}, k.label), k.source ? h("span", { class: "muted" }, labelsFor(planSource(), [k.source])[0] || "") : null))))
    : null;
  const TYPE = { missing: "缺失", vague: "模糊", conflict: "矛盾" };
  const questionsBox = h(
    "div",
    { class: "side-block" },
    h("h3", {}, `待澄清问题（${plan.openQuestions.length}）`),
    plan.openQuestions.length
      ? [
          h("p", { class: "muted" }, "勾选的问题会生成一页问题清单，放在结束页前。"),
          h("ul", { class: "questions" }, plan.openQuestions.map((q) =>
            h("li", {}, h("label", {}, h("input", { type: "checkbox", checked: q.include, onchange: (e) => { q.include = e.target.checked; render(); } }), h("span", {}, h("span", { class: `tag q-${q.type}` }, TYPE[q.type]), q.q)), q.source ? h("span", { class: "muted q-src" }, labelsFor(planSource(), [q.source])[0] || "") : null))),
        ]
      : h("p", { class: "muted" }, "AI 没有发现明显的缺失或矛盾。"),
  );

  // Same outline → the open PPT is rewritten in place; a different one → a new saved work, the open one is kept.
  const sameWork = !!state.deck && state.deckPlan === plan;
  const startLabel = sameWork ? "按大纲重新撰写" : `开始撰写（${toWrite.length} 页）`;
  const start = sameWork
    ? confirmButton(startLabel, `再点一次：重新撰写会覆盖当前 PPT 并消耗额度`, startWriting, "btn primary")
    : h("button", { class: "btn primary", onclick: startWriting }, startLabel);
  if (running || (isBlocked() && !state.demo)) start.disabled = true;

  return h(
    "div",
    { class: "stack" },
    outOfQuota() && !state.demo ? h("div", { class: "notice warn" }, "AI 额度已用完，现在撰写会失败。可以先修改大纲，额度恢复后再点「开始撰写」。") : null,
    stale ? h("div", { class: "notice warn" }, "你在上一步修改了材料或设置，这份大纲仍基于修改前的内容。", " ", confirmButton("按新内容重新生成", "再点一次：重新生成会消耗额度", () => runPlan({ demo: state.demo }), "btn small")) : null,
    state.demo ? h("div", { class: "notice" }, "示例结果基于虚构文件生成，与当前上传的文件无关。") : null,
    h(
      "div",
      { class: "plan-grid" },
      h(
        "section",
        { class: "panel" },
        h("h2", {}, "确认大纲"),
        h("p", { class: "lead" }, "改标题、换版式、调整顺序或删掉不需要的页。标题建议写成结论句。"),
        h("ol", { class: "outline" }, outline.map(row)),
        h("button", { class: "btn add-slide", onclick: addPage }, "＋ 添加一页"),
        totals,
        h(
          "div",
          { class: "actions" },
          h("button", { class: "btn", onclick: () => goTo(2) }, "上一步"),
          stale || state.demo ? null : confirmButton("重新生成大纲", "再点一次：重新生成会消耗额度", () => runPlan(), "btn"),
          state.deck ? h("button", { class: "btn", onclick: () => goTo(4) }, "返回编辑") : null,
          start,
        ),
      ),
      h("aside", { class: "panel side" }, summaryBox, numbersBox, questionsBox),
    ),
  );
}

function field(label, control, hint) {
  return h("label", { class: "field" }, h("span", { class: "field-label" }, label), control, hint ? h("span", { class: "field-hint" }, hint) : null);
}

// ── Writing (AI #2) ──────────────────────────────────────────

async function startWriting() {
  const prev = state.deck;
  state.works?.flush(); // the deck being replaced keeps its latest edits
  const { deck, toWrite } = deckSkeleton(state.plan, { context: planSource(), settings: state.settings, meta: prev?.meta, theme: prev?.theme });
  if (prev && state.deckPlan === state.plan) deck.id = prev.id; // rewriting the same outline updates the same saved work
  state.deck = deck;
  state.deckPlan = state.plan;
  state.deckContext = planSource();
  autosave();
  state.editor = { current: 0 };
  state.run = null;
  state.step = 4;
  $view.scrollTop = 0;
  await writePages(toWrite);
}

/** Pages still waiting for the model, at their current positions. */
function remainingPages() {
  const run = state.run;
  if (!run || !state.deck) return [];
  const planned = new Map(pagesOf(state.plan).map((p) => [p.id, p]));
  return state.deck.slides
    .map((s, i) => (run.pending.has(s.id) ? { brief: "", ...planned.get(s.id), id: s.id, layout: s.layout, title: s.title, sources: s.refs || [], i } : null))
    .filter(Boolean);
}

async function writePages(pages) {
  if (!pages.length) {
    state.run = { status: "done", total: 0, done: 0, pending: new Set() };
    render();
    return;
  }
  const controller = new AbortController();
  const run = (state.run = { status: "running", total: pages.length, done: 0, pending: new Set(pages.map((p) => p.id)), controller, error: null, reason: "" });
  render();
  try {
    const res = await writeSlides(state.demo ? demoAi() : state.ai, {
      plan: state.deckPlan ?? state.plan,
      settings: state.settings,
      pages,
      context: state.deckContext ?? state.context,
      signal: controller.signal,
      onSlide: (i, slide) => {
        if (state.run !== run || state.deck.slides[i]?.id !== slide.id) return;
        state.deck.slides[i] = slide;
        run.pending.delete(slide.id);
        run.done++;
        autosave();
        render();
      },
    });
    run.reason = res.stopReason;
    run.error = res.error || null;
  } catch (err) {
    console.warn("[req-deck] write failed", err);
    run.error = toAiError(err);
  }
  if (BLOCKING.has(run.error?.kind)) state.aiBlocked = run.error.kind;
  else if (run.done && !state.demo && outOfQuota()) state.aiBlocked = null; // the quota is back
  if (state.run !== run) return;
  run.status = run.pending.size === 0 ? "done" : run.error && !run.done ? "error" : "partial";
  delete run.controller;
  autosave();
  state.works?.flush();
  render();
}

function writingBanner() {
  const run = state.run;
  if (!run) return null;
  if (run.status === "running") {
    return h(
      "div",
      { class: "run-banner" },
      h("span", { class: "spinner", "aria-hidden": "true" }),
      h("span", {}, `AI 正在撰写：已完成 ${run.done} / ${run.total} 页`),
      h("progress", { max: run.total, value: run.done }),
      h("button", { class: "btn small-btn", onclick: () => run.controller?.abort() }, "停止"),
    );
  }
  if (run.status === "done") {
    return run.total ? h("div", { class: "notice ok" }, "全部页面已生成。逐页核对标黄的数字和「[待补充]」后即可导出。") : null;
  }
  const left = remainingPages();
  if (!left.length) return null;
  const why =
    run.error?.message ||
    { aborted: "已停止生成。", maxTokens: "输出达到长度上限。", error: "连接中断。" }[run.reason] ||
    "部分页面没有返回。";
  const canRetry = state.demo || !isBlocked();
  return h(
    "div",
    { class: `notice ${run.status === "error" && run.error?.kind !== "quota" ? "err" : "warn"} run-left` },
    h("span", {}, `${why} 还有 ${left.length} 页没有生成。`),
    canRetry ? h("button", { class: "btn small-btn", onclick: () => writePages(remainingPages()) }, run.status === "error" ? "重试" : `继续生成剩余 ${left.length} 页`) : null,
    h("button", { class: "btn small-btn", onclick: () => { run.pending.clear(); render(); } }, "改为手动填写"),
  );
}

// ── Step 4: edit & export ────────────────────────────────────

function viewExport() {
  const run = state.run;
  return h(
    "div",
    { class: "editor-wrap" },
    state.demo ? h("div", { class: "notice" }, "示例结果基于虚构文件生成，与当前上传的文件无关。") : null,
    !state.deckContext && !state.demo
      ? h("div", { class: "notice" }, "这是之前保存的作品，可以继续编辑和导出。原文没有保存，所以这里不做数字核对，也不能查看原文。")
      : null,
    writingBanner(),
    editorView({
      state,
      rerender: render,
      notify,
      onChange: autosave,
      readOnly: run?.status === "running",
      isPending: (id) => !!run?.pending.has(id),
      checkNumbers: (s) => uncheckedNumbers(s, state.deckContext),
      sourcesOf: (s) => (s.refs || []).map((r) => state.deckContext?.byRef.get(r)).filter(Boolean),
    }),
  );
}

const VIEWS = { 1: viewUpload, 2: viewSettings, 3: viewOutline, 4: viewExport };

// ── Host wiring ──────────────────────────────────────────────

function applyEntryPayload(payload) {
  if (!payload || typeof payload !== "object") return;
  if (payload.audience in AUDIENCES) state.settings.audience = payload.audience;
  const minutes = Number(payload.minutes);
  if (Number.isFinite(minutes) && minutes >= 3 && minutes <= 60) {
    state.settings.minutes = MINUTES.reduce((best, m) => (Math.abs(m - minutes) < Math.abs(best - minutes) ? m : best), MINUTES[0]);
  }
}

async function main() {
  applyColorMode();
  state.ai = createAi(null, { standalone: true, onUsage: recordUsage });
  render();
  state.host = await connectHost();
  state.ai = createAi(state.host?.llm ?? null, { standalone: !state.host, onUsage: recordUsage });
  state.aiBlocked = state.host?.llm ? null : "standalone";
  if (!state.host) {
    $hostStatus.textContent = "未连接 Anna（独立预览模式）";
    $hostStatus.className = "pill warn";
    return;
  }
  $hostStatus.textContent = "已连接 Anna";
  $hostStatus.className = "pill ok";
  state.works = createWorks(state.host.storage ?? null, { onStatus: renderSave });
  if (state.works.available) {
    loadWorks();
    window.addEventListener("pagehide", () => state.works.flush());
  }
  applyEntryPayload(state.host.entryPayload);
  state.host.on?.("entry_payload", (payload) => { applyEntryPayload(payload); render(); });
  try {
    await state.host.window.set_title({ title: "需求汇报 PPT 助手" });
  } catch { /* non-fatal */ }
  render();
}

main();
