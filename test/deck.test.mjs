// Deck schema, layout engine and .pptx export. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";
import { LAYOUTS, PLACEHOLDER, convertSlide, normalizeDeck, normalizeSlide, splitPair } from "../bundle/lib/deck/schema.js";
import { SLIDE_H, SLIDE_W, countLines, fitText, layoutSlide } from "../bundle/lib/deck/layout.js";
import { THEMES } from "../bundle/lib/deck/themes.js";
import { buildPptx, fileNameFor, notesFor } from "../bundle/lib/deck/export-pptx.js";
import { sampleDeck } from "../bundle/lib/deck/sample-deck.js";
import { TOPIC_HINT, slideHints, titleHint } from "../bundle/lib/deck/lint.js";

// ── schema ───────────────────────────────────────────────────

test("normalizeSlide coerces unknown layouts, clamps counts and pads placeholders", () => {
  assert.equal(normalizeSlide({ layout: "pie-chart", title: "x" }).layout, "bullets");
  const bullets = normalizeSlide({ layout: "bullets", points: Array.from({ length: 9 }, (_, i) => `p${i}`) });
  assert.equal(bullets.points.length, LAYOUTS.bullets.max);
  const cards = normalizeSlide({ layout: "cards", cards: ["只有一张：说明"] });
  assert.equal(cards.cards.length, 2);
  assert.deepEqual(cards.cards[0], { h: "只有一张", d: "说明" });
  assert.equal(cards.cards[1].h, PLACEHOLDER);
  const stats = normalizeSlide({ layout: "stats", stats: [{ value: 120, label: "万" }, {}, null] });
  assert.deepEqual(stats.stats.map((s) => s.value), ["120"]);
});

test("normalizeSlide: table takes its header from the first row and clamps to 6 × 5", () => {
  const rows = Array.from({ length: 10 }, (_, i) => Array.from({ length: 7 }, (_, j) => `r${i}c${j}`));
  const t = normalizeSlide({ layout: "table", rows });
  assert.deepEqual(t.columns, ["r0c0", "r0c1", "r0c2", "r0c3", "r0c4"]);
  assert.equal(t.rows.length, 6);
  assert.ok(t.rows.every((r) => r.length === 5));
});

test("normalizeDeck defaults theme/audience and caps slides", () => {
  const d = normalizeDeck({ theme: "neon", audience: "ceo", slides: Array.from({ length: 50 }, () => ({ layout: "bullets" })) });
  assert.equal(d.theme, "blue");
  assert.equal(d.audience, "leader");
  assert.equal(d.slides.length, 40);
});

test("splitPair splits on the first full- or half-width colon within 16 chars", () => {
  assert.deepEqual(splitPair("数据接入：实时 + 离线"), { h: "数据接入", d: "实时 + 离线" });
  assert.deepEqual(splitPair("没有冒号的一句话"), { h: "没有冒号的一句话", d: "" });
});

test("convertSlide carries content between layouts", () => {
  const b = normalizeSlide({ layout: "bullets", title: "全景", points: ["规则引擎：统一配置", "积分账户：实时余额", "运营后台"] });
  const cards = convertSlide(b, "cards");
  assert.deepEqual(cards.cards.map((c) => c.h), ["规则引擎", "积分账户", "运营后台"]);
  assert.equal(cards.title, "全景");
  const steps = convertSlide(cards, "process");
  assert.deepEqual(steps.steps, cards.cards);
  const back = convertSlide(steps, "bullets");
  assert.deepEqual(back.points, b.points);
  const two = convertSlide(b, "two-column");
  assert.equal(two.left.points.length + two.right.points.length, 3);
  const table = convertSlide(b, "table");
  assert.deepEqual(table.rows[0], ["规则引擎", "统一配置"]);
});

// ── layout ───────────────────────────────────────────────────

test("countLines wraps CJK per character and Latin per word", () => {
  assert.equal(countLines("短句", 18, 5), 1);
  const long = "积分规则".repeat(20); // 80 CJK chars
  assert.ok(countLines(long, 18, 5) >= 4);
  assert.equal(countLines("one two three", 18, 10), 1);
  assert.equal(countLines("第一行\n第二行", 18, 5), 2);
});

test("fitText shrinks until the text fits, and reports overflow at the minimum", () => {
  const ok = fitText("一句不长的话", 4, 0.6, 24, 12);
  assert.equal(ok.overflow, false);
  assert.equal(ok.size, 24);
  const tight = fitText("很长的一段话".repeat(10), 4, 0.6, 24, 12);
  assert.ok(tight.size < 24);
  const impossible = fitText("很长的一段话".repeat(60), 4, 0.6, 24, 12);
  assert.equal(impossible.overflow, true);
});

const within = (it) => it.x >= -0.001 && it.y >= -0.001 && it.x + it.w <= SLIDE_W + 0.001 && it.y + (it.h ?? 0) <= SLIDE_H + 0.001;

for (const theme of Object.keys(THEMES)) {
  test(`sample deck lays out cleanly in theme "${theme}": in bounds, no overflow`, () => {
    const deck = sampleDeck({ theme });
    assert.deepEqual([...new Set(deck.slides.map((s) => s.layout))].sort(), Object.keys(LAYOUTS).sort(), "sample covers all layouts");
    deck.slides.forEach((s, index) => {
      const { items, warnings } = layoutSlide(s, THEMES[theme], { index, total: deck.slides.length, deck });
      assert.deepEqual(warnings, [], `slide ${index + 1} (${s.layout})`);
      for (const it of items) {
        if (it.type === "table") assert.ok(it.y + it.rowH.reduce((a, b) => a + b, 0) <= SLIDE_H - 0.6, "table above footer");
        else assert.ok(within(it), `slide ${index + 1} ${it.type} out of bounds: ${JSON.stringify(it).slice(0, 120)}`);
        if (it.type === "text") assert.ok(it.size >= 8, "readable font size");
      }
    });
  });
}

test("layout flags content that cannot fit", () => {
  const s = normalizeSlide({ layout: "bullets", title: "过多", points: Array.from({ length: 6 }, () => "这是一条非常长的要点".repeat(25)) });
  const { warnings } = layoutSlide(s, THEMES.blue, { index: 1, total: 2, deck: normalizeDeck({}) });
  assert.ok(warnings.some((w) => w.includes("内容过多")));
});

test("every slide's text reaches the layout (nothing silently dropped)", () => {
  const deck = sampleDeck();
  deck.slides.forEach((s, index) => {
    const { items } = layoutSlide(s, THEMES.blue, { index, total: deck.slides.length, deck });
    const drawn = items.map((it) => (it.type === "table" ? [...it.columns, ...it.rows.flat()].join(" ") : it.text || "")).join(" ");
    const expected = [s.title, s.subtitle, s.conclusion, s.ask, s.note, ...(s.points || []), ...(s.cards || []).flatMap((c) => [c.h, c.d]),
      ...(s.steps || []).flatMap((c) => [c.h, c.d]), ...(s.stats || []).flatMap((c) => [c.value, c.label]), ...(s.left?.points || []), ...(s.right?.points || [])].filter(Boolean);
    for (const text of expected) assert.ok(drawn.includes(text), `slide ${index + 1} is missing "${text}"`);
  });
});

// ── export ───────────────────────────────────────────────────

test("layout: a short last row of cards is centred, not left with an empty slot", () => {
  const cards = Array.from({ length: 5 }, (_, i) => ({ h: `模块 ${i + 1}`, d: "一句说明" }));
  const { items } = layoutSlide(normalizeSlide({ layout: "cards", title: "t", cards }), THEMES.blue, { index: 1, total: 3, deck: {} });
  const boxes = items.filter((it) => it.type === "rect" && it.radius === 0.05);
  assert.equal(boxes.length, 5);
  const [r1, r2] = [boxes.slice(0, 3), boxes.slice(3)];
  assert.ok(r2[0].y > r1[0].y, "two rows");
  const mid = (row) => (row[0].x + row.at(-1).x + row.at(-1).w) / 2;
  assert.ok(Math.abs(mid(r1) - mid(r2)) < 0.01, "last row centred under the first");
});

test("layout: no source text is drawn on any slide; sources (incl. per-number ones) go to the notes", () => {
  const deck = sampleDeck();
  deck.slides.forEach((s, index) => {
    const { items } = layoutSlide({ ...s, sources: ["1. 背景"] }, THEMES.blue, { index, total: deck.slides.length, deck });
    assert.ok(!items.some((it) => it.type === "text" && it.text.includes("来源")), `slide ${index + 1} has no source line`);
  });
  const stats = normalizeSlide({ layout: "stats", title: "t", stats: [{ value: "1,200 起", label: "a", source: "1. 背景" }, { value: "3.5 天", label: "b", source: "3. 资源" }], sources: ["1. 背景"] });
  assert.equal(layoutSlide(stats, THEMES.blue, { index: 1, total: 3, deck: {} }).items.filter((it) => it.type === "text" && it.text.includes("来源")).length, 0);
  assert.equal(notesFor({ ...stats, notes: "讲稿" }), "讲稿\n\n来源：1. 背景；3. 资源");
});

test("layout: a short table is stretched instead of sitting in the top half", () => {
  const { items } = layoutSlide(normalizeSlide({ layout: "table", title: "t", columns: ["风险", "影响", "应对"], rows: [["a", "b", "c"], ["d", "e", "f"]] }), THEMES.blue, { index: 1, total: 3, deck: {} });
  const table = items.find((it) => it.type === "table");
  const height = table.rowH.reduce((a, b) => a + b, 0);
  assert.ok(table.rowH[1] > 0.62 && table.rowH[1] <= 1.1, "body rows grow, within a cap");
  assert.ok(table.y + height <= 1.6 + 5.15 + 1e-9, "still inside the body");
});

test("lint: topic titles, promised dimensions and an empty cover byline are hinted", () => {
  for (const t of ["现状问题", "需求全景", "技术架构", "积分规则：获取与消耗规则", "非功能需求", "关键数字", "需要的决策"]) assert.equal(titleHint(t, "bullets"), TOPIC_HINT, t);
  for (const t of ["规则分散导致每月 1,200 起争议", "规则分散、到账延迟是争议的主要来源", "下一步：本周确认迁移口径", "待澄清问题（3 项）", "积分账户：实时余额与流水"]) assert.equal(titleHint(t, "bullets"), "", t);
  assert.equal(titleHint("谢谢", "closing"), "");
  const table = normalizeSlide({ layout: "table", title: "一期范围与优先级已经确定", columns: ["模块", "说明"], rows: [["a", "b"]] });
  assert.deepEqual(slideHints(table, {}), ["标题提到「优先级」，但这一页内容里没有，建议加一列。"]);
  assert.deepEqual(slideHints({ ...table, columns: ["模块", "优先级"], rows: [["a", "P0"]] }, {}), []);
  assert.equal(slideHints(normalizeSlide({ layout: "cover", title: "x" }), { meta: {} }).length, 1);
  assert.deepEqual(slideHints(normalizeSlide({ layout: "cover", title: "x" }), { meta: { presenter: "张三" } }), []);
});

test("buildPptx writes a 16:9 deck with every slide, editable table and notes with sources", async () => {
  const deck = sampleDeck({ theme: "red" });
  const { pptx, warnings } = buildPptx(deck, PptxGenJS);
  assert.deepEqual(warnings, []);
  const zip = await JSZip.loadAsync(await pptx.write({ outputType: "nodebuffer" }));
  const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
  assert.equal(slides.length, deck.slides.length);
  const pres = await zip.file("ppt/presentation.xml").async("string");
  assert.match(pres, /<p:sldSz cx="12192000" cy="6858000"/);

  for (let i = 0; i < deck.slides.length; i++) {
    const xml = await zip.file(`ppt/slides/slide${i + 1}.xml`).async("string");
    assert.ok(xml.includes(deck.slides[i].title), `slide ${i + 1} title in XML`);
    assert.ok(xml.includes("Microsoft YaHei"));
  }
  const tableIdx = deck.slides.findIndex((s) => s.layout === "table") + 1;
  assert.ok((await zip.file(`ppt/slides/slide${tableIdx}.xml`).async("string")).includes("<a:tbl>"), "table stays an editable table");

  const notes = await Promise.all(Object.keys(zip.files).filter((f) => /notesSlide\d+\.xml$/.test(f)).map((f) => zip.file(f).async("string")));
  assert.ok(notes.some((n) => n.includes("开场 30 秒讲清结论")), "speaker notes exported");
  assert.ok(notes.some((n) => n.includes("来源：需求说明书 §2")), "sources exported to notes");
});

test("notesFor joins the script and sources; fileNameFor strips unsafe characters", () => {
  assert.equal(notesFor({ notes: "讲稿", sources: ["§1", "§2"] }), "讲稿\n\n来源：§1；§2");
  assert.equal(notesFor({ notes: "", sources: [] }), "");
  assert.equal(fileNameFor({ title: 'a/b:c*"d"<e>|f?' }), "a b c d e f.pptx");
  assert.equal(fileNameFor({ title: "" }), "需求汇报.pptx");
});
