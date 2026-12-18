// Parser tests on fictional fixtures (test/fixtures). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { fixture, flattenSections, outline, parseFile } from "./helpers.mjs";
import { joinLines, levelAssigner, normalizeCjk, numberedHeading } from "../bundle/lib/ingest/common.js";
import { decodeText, parsePlainText } from "../bundle/lib/ingest/text.js";
import { parseDocx } from "../bundle/lib/ingest/docx.js";
import { buildDocument, reconcileNumbering, sectionBody } from "../bundle/lib/ingest/sections.js";

const POINTS_OUTLINE = [
  "开头部分",
  "修订记录 (noise)",
  "1. 项目背景",
  "  1.1 现状问题",
  "  1.2 业务目标",
  "2. 需求范围",
  "  2.1 规则引擎",
  "  2.2 积分账户",
  "3. 里程碑与资源",
  "4. 待确认事项",
];

// ── helpers ──────────────────────────────────────────────────

test("numberedHeading recognises Chinese and decimal numbering, rejects sentences and amounts", () => {
  assert.equal(numberedHeading("一、项目背景")?.kind, "cn");
  assert.equal(numberedHeading("（二）管理目标")?.kind, "cn-paren");
  assert.equal(numberedHeading("第三章 总体设计")?.kind, "chapter");
  assert.equal(numberedHeading("1.2.3 接口规范")?.kind, "num-3");
  assert.equal(numberedHeading("2. 问题整改")?.kind, "num-1");
  assert.equal(numberedHeading("【建设目标】")?.kind, "bracket");
  assert.equal(numberedHeading("1. 系统需要支持按门店派发任务。"), null);
  assert.equal(numberedHeading("3.5 万元预算"), null);
  assert.equal(numberedHeading("2027.03 完成规则引擎"), null);
});

test("levelAssigner nests mixed numbering styles in order of appearance", () => {
  const level = levelAssigner();
  assert.deepEqual(["cn", "cn-paren", "num-1", "cn-paren", "num-1", "num-2", "cn"].map(level), [1, 2, 3, 2, 3, 4, 1]);
});

test("normalizeCjk folds Kangxi radicals but keeps full-width punctuation", () => {
  assert.equal(normalizeCjk("项⽬背景（⼀）"), "项目背景（一）");
});

test("joinLines joins CJK without spaces and de-hyphenates Latin", () => {
  assert.equal(joinLines("积分到账", "时效"), "积分到账时效");
  assert.equal(joinLines("real-", "time"), "realtime");
  assert.equal(joinLines("rule", "engine"), "rule engine");
});

test("decodeText handles GB18030, UTF-8 BOM and UTF-16LE", () => {
  assert.equal(decodeText(readFileSync(fixture("points-gbk.txt"))).encoding, "gb18030");
  assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0xe7, 0xa7, 0xaf])).text, "积");
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0xef, 0x79])).text, "积");
});

// ── formats ──────────────────────────────────────────────────

test("markdown: title, outline, noise, tables and lists", async () => {
  const { blocks, doc } = await parseFile(fixture("src/points.md"));
  assert.equal(doc.title, "会员积分系统升级需求说明书");
  assert.deepEqual(outline(doc), POINTS_OUTLINE);
  assert.equal(doc.stats.tables, 2);
  const goals = blocks.find((b) => b.type === "list" && b.items[0].startsWith("积分争议"));
  assert.equal(goals.items.length, 3);
});

test("plain text (GB18030): title line, mixed numbering, numbered list vs heading, TOC line dropped", async () => {
  const { doc } = await parseFile(fixture("points-gbk.txt"));
  assert.equal(doc.title, "门店巡检数字化项目需求（虚构测试材料）");
  assert.deepEqual(outline(doc), [
    "一、项目背景",
    "二、建设目标",
    "  （一）效率目标",
    "  （二）管理目标",
    "三、功能需求",
    "  1. 巡检任务",
    "  2. 问题整改",
    "四、实施计划",
  ]);
  const all = flattenSections(doc.sections).map(sectionBody).join("\n");
  assert.ok(!all.includes("目录..."), "TOC line should be dropped");
});

test("plain text: a run of short numbered lines is a list, not headings", () => {
  const blocks = parsePlainText("目标\n\n1. 规则引擎\n2. 积分账户\n3. 运营后台\n");
  assert.deepEqual(blocks.filter((b) => b.type === "list").flatMap((b) => b.items), ["规则引擎", "积分账户", "运营后台"]);
});

test("docx (pandoc, built-in heading styles + auto TOC + Title style)", async () => {
  const { blocks, doc } = await parseFile(fixture("points.docx"));
  assert.equal(doc.title, "会员积分系统升级需求说明书");
  assert.deepEqual(outline(doc), POINTS_OUTLINE);
  assert.ok(doc.warnings.includes("已跳过自动目录"));
  const scope = blocks.find((b) => b.type === "table" && b.rows[0][0] === "模块");
  assert.deepEqual(scope.rows[1], ["规则引擎", "统一配置积分获取与消耗规则", "P0"]);
});

/** Rewrite the fixture's styles to simulate other templates. */
async function variantDocx(mutateStyles) {
  const zip = await JSZip.loadAsync(readFileSync(fixture("points.docx")));
  zip.file("word/styles.xml", mutateStyles(await zip.file("word/styles.xml").async("string")));
  return zip.generateAsync({ type: "arraybuffer" });
}
const docxOutline = async (buf) => outline(buildDocument((await parseDocx(buf, { JSZip, DOMParser })).blocks, { fileId: "f", fileName: "x.docx" }));

test("docx: custom-named styles with outline levels (corporate templates)", async () => {
  const buf = await variantDocx((xml) => xml.replace('w:val="heading 1"', 'w:val="一级标题（公司模板）"').replace('w:val="heading 2"', 'w:val="二级标题（公司模板）"'));
  assert.deepEqual(await docxOutline(buf), POINTS_OUTLINE);
});

test("docx: heading names without outline levels still work", async () => {
  const buf = await variantDocx((xml) => xml.replace(/<w:outlineLvl w:val="\d" \/>/g, ""));
  assert.deepEqual(await docxOutline(buf), POINTS_OUTLINE);
});

test("docx: invalid file gives a readable error", async () => {
  await assert.rejects(parseDocx(new TextEncoder().encode("not a zip").buffer, { JSZip, DOMParser }), /不是有效的 Word/);
});

for (const name of ["points-outline.pdf", "points-plain.pdf"]) {
  test(`pdf (${name}): headings, lists, running header/footer removed`, async () => {
    const { blocks, doc } = await parseFile(fixture(name));
    assert.equal(doc.title, "会员积分系统升级需求说明书");
    assert.deepEqual(outline(doc), [...POINTS_OUTLINE, "5. 附录：积分计算规则明细"]);
    const text = blocks.map((b) => b.text || (b.items || []).join(" ")).join("\n");
    assert.ok(!/file:\/\/|\d+\/\d+$/m.test(text), "browser header/footer lines should be gone");
    assert.ok(!/[⼀-⿟]/.test(text), "no Kangxi radicals left");
    const goals = blocks.find((b) => b.type === "list" && b.items[0].startsWith("积分争议"));
    assert.equal(goals?.items.length, 3);
  });
}

// ── section tree ─────────────────────────────────────────────

test("reconcileNumbering trusts decimal numbering over inconsistent styles", () => {
  const blocks = reconcileNumbering([
    { type: "heading", level: 2, text: "3 功能需求" },
    { type: "heading", level: 2, text: "3.1 数据模型" },
    { type: "heading", level: 3, text: "3.1.1 财务模型" },
    { type: "heading", level: 2, text: "3.2. 数据接入" },
  ]);
  assert.deepEqual(blocks.map((b) => b.level), [1, 2, 3, 2]);
});

test("buildDocument: token totals add up, noise is inherited, unstructured text is chunked", () => {
  const doc = buildDocument(
    [
      { type: "heading", level: 1, text: "修订记录" },
      { type: "heading", level: 2, text: "历次版本" },
      { type: "para", text: "v1.0 初稿" },
      { type: "heading", level: 1, text: "背景" },
      { type: "para", text: "积分规则分散。" },
    ],
    { fileId: "f", fileName: "a.md" },
  );
  for (const s of flattenSections(doc.sections)) {
    assert.equal(s.totalTokens, s.ownTokens + s.children.reduce((n, c) => n + c.totalTokens, 0));
  }
  assert.deepEqual(flattenSections(doc.sections).map((s) => s.noise), [true, true, false]);

  const long = Array.from({ length: 30 }, (_, i) => ({ type: "para", text: `第${i}段：${"积分规则说明".repeat(30)}` }));
  const chunked = buildDocument(long, { fileId: "f", fileName: "b.txt" });
  assert.ok(chunked.sections.length > 1);
  assert.match(chunked.sections[0].title, /^第 1 部分：/);
  assert.ok(chunked.warnings.some((w) => w.includes("自动分段")));
});

// Optional: a real document for manual checks. Never committed (samples/ is gitignored).
test("sample document (local only, skipped when absent)", { skip: !process.env.SAMPLE_DOCX }, async () => {
  const { doc } = await parseFile(process.env.SAMPLE_DOCX);
  assert.ok(doc.stats.sections > 0);
  const depths = flattenSections(doc.sections).map((s) => s.depth);
  console.log(`sample: ${doc.stats.sections} sections, max depth ${Math.max(...depths)}, ~${doc.stats.tokens} tokens`); // counts only — never print its content
});
