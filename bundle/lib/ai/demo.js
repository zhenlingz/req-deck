// Demo model output for the fictional "会员积分系统升级需求说明书"
// (test/fixtures/src/points.md). Used when AI is unavailable (standalone
// preview, `anna-app dev --no-llm`) and to generate the --mock-llm fixture,
// so the whole pipeline runs without spending quota. No real project data.
import { buildContext } from "./context.js";
import { parseMarkdown } from "../ingest/text.js";
import { buildDocument, flattenSections } from "../ingest/sections.js";

/**
 * The fictional material the demo was written from (same text as
 * test/fixtures/src/points.md; a test keeps them equal). A demo deck is
 * checked against this, never against the user's own upload.
 */
export const DEMO_SOURCE = "---\ntitle: 会员积分系统升级需求说明书\nauthor: 虚构示例\n---\n\n# 会员积分系统升级需求说明书\n\n本文档为**虚构测试材料**，用于验证解析器，不对应任何真实项目。\n\n## 修订记录\n\n| 版本 | 日期 | 说明 |\n|---|---|---|\n| v0.1 | 2027-01-05 | 初稿 |\n| v1.0 | 2027-01-20 | 评审后定稿 |\n\n## 1. 项目背景\n\n当前积分规则分散在**三个系统**中，客服每月处理约 1,200 起积分争议工单，\n平均处理时长 3.5 天。\n\n### 1.1 现状问题\n\n- 规则口径不一致，同一笔订单在不同渠道积分不同\n- 积分到账为 T+1，用户投诉集中在大促期间\n- 运营无法自助配置活动规则，依赖研发排期\n\n### 1.2 业务目标\n\n1. 积分争议工单下降 50%\n2. 积分到账时效从 T+1 缩短到实时\n3. 活动规则配置由运营自助完成\n\n## 2. 需求范围\n\n| 模块 | 说明 | 优先级 |\n|---|---|---|\n| 规则引擎 | 统一配置积分获取与消耗规则 | P0 |\n| 积分账户 | 实时余额、流水查询 | P0 |\n| 运营后台 | 活动配置、人工调账 | P1 |\n\n### 2.1 规则引擎\n\n支持按渠道、商品类目、会员等级配置积分倍率，规则变更需经过审批后生效。\n\n### 2.2 积分账户\n\n账户余额实时更新，流水保留 3 年，支持按时间、渠道筛选。\n\n## 3. 里程碑与资源\n\n- 2027-03：完成规则引擎\n- 2027-05：全量上线\n- 预计投入：研发 6 人 × 4 个月，预算 180 万元\n\n## 4. 待确认事项\n\n- 历史积分迁移口径\n- 第三方商城是否接入\n";

let demoCtx = null;
/** Context for demo output: the fictional source, every section selected. */
export function demoContext() {
  if (!demoCtx) {
    const doc = buildDocument(parseMarkdown(DEMO_SOURCE), { fileId: "demo", fileName: "会员积分系统升级需求说明书.md" });
    const selected = new Set(flattenSections(doc.sections).filter((x) => !x.noise).map((x) => x.id));
    demoCtx = buildContext([{ doc, name: "会员积分系统升级需求说明书.md" }], selected);
  }
  return demoCtx;
}

export const DEMO_PLAN = {
  title: "会员积分系统升级需求汇报",
  subtitle: "统一积分规则，实时到账，运营自助配置",
  summary: {
    conclusion: "建议一期投入 180 万元，2027 年 5 月上线规则引擎与实时积分账户",
    points: ["积分争议工单每月约 1,200 起，目标下降 50%", "积分到账从 T+1 缩短到实时", "活动规则由运营自助配置，不再依赖研发排期"],
    ask: "请批准一期范围（规则引擎 + 积分账户）与 180 万元预算",
  },
  keyNumbers: [
    { value: "1,200 起", label: "每月积分争议工单", source: "F1-3" },
    { value: "3.5 天", label: "争议平均处理时长", source: "F1-3" },
    { value: "50%", label: "争议工单下降目标", source: "F1-5" },
    { value: "180 万元", label: "一期预算", source: "F1-9" },
  ],
  openQuestions: [
    { q: "历史积分迁移口径尚未确定", source: "F1-10", type: "missing" },
    { q: "第三方商城是否纳入本期范围", source: "F1-10", type: "missing" },
    { q: "运营后台（P1）的上线时间未给出", source: "F1-6", type: "missing" },
  ],
  slides: [
    { layout: "cover", title: "会员积分系统升级需求汇报" },
    { layout: "summary", title: "一期投入 180 万元，5 月上线两个 P0 模块", brief: "结论、三个支撑要点和需要的决策", sources: ["F1-3", "F1-5", "F1-9"] },
    { layout: "two-column", title: "规则分散、到账延迟是争议的主要来源", brief: "现状问题与业务目标逐条对照", sources: ["F1-4", "F1-5"] },
    { layout: "table", title: "一期只做规则引擎和积分账户两个 P0 模块", brief: "模块、说明、优先级与是否纳入一期", sources: ["F1-6", "F1-7", "F1-8"] },
    { layout: "stats", title: "每月 1,200 起争议，平均 3.5 天才处理完", brief: "问题规模：分散的系统、争议工单量、处理时长", sources: ["F1-3"] },
    { layout: "process", title: "分两步交付，2027 年 5 月全量上线", brief: "里程碑与投入", sources: ["F1-9"] },
    { layout: "table", title: "两项未定事项可能推迟上线、抬高预算", brief: "风险、影响与应对；应对待补充", sources: ["F1-10"] },
    { layout: "bullets", title: "下一步：会上批准范围和预算，会后确认迁移口径", brief: "需要的决策和会后行动；负责人和时间待补充", sources: ["F1-6", "F1-9", "F1-10"] },
    { layout: "closing", title: "谢谢" },
  ],
};

/** Writer output, one line per body page (cover / summary / closing are filled locally). */
export const DEMO_LINES = [
  { i: 2, layout: "two-column", left: { h: "现状", points: ["积分规则分散在三个系统，口径不一致", "积分 T+1 到账，大促期间投诉集中", "活动规则依赖研发排期"] }, right: { h: "目标", points: ["积分争议工单下降 50%", "积分到账从 T+1 缩短到实时", "活动规则由运营自助配置"] }, notes: "举文档里的例子：同一笔订单在不同渠道拿到的积分不同，用户就会来投诉。左右一一对应，每个问题都有对应目标。如果被问 50% 怎么来的，说明这是业务目标。", sources: ["F1-4", "F1-5"] },
  { i: 3, layout: "table", columns: ["模块", "说明", "优先级", "一期"], rows: [["规则引擎", "统一配置积分获取与消耗规则", "P0", "是"], ["积分账户", "实时余额、流水查询", "P0", "是"], ["运营后台", "活动配置、人工调账", "P1", "否"]], notes: "重点说为什么运营后台放到二期：一期先解决口径统一和实时到账这两个引发投诉的问题。可能被问运营什么时候能自助配置，如实说上线时间还没定。", sources: ["F1-6", "F1-7", "F1-8"] },
  { i: 4, layout: "stats", stats: [{ value: "3 个", label: "积分规则所在系统", source: "F1-3" }, { value: "1,200 起", label: "每月积分争议工单", source: "F1-3" }, { value: "3.5 天", label: "争议平均处理时长", source: "F1-3" }], note: "规则分散是根因，争议量和处理时长是结果", notes: "先停一下让数字说话。三个系统各算各的，是争议的根因；争议量和处理时长是结果。然后引出：规则统一后，后两个数字都会降下来。", sources: ["F1-3"] },
  { i: 5, layout: "process", steps: [{ h: "需求评审", d: "确认迁移口径与商城范围" }, { h: "规则引擎", d: "2027-03 完成" }, { h: "全量上线", d: "2027-05 全渠道切换" }], notes: "强调 3 月先交付规则引擎，是整个计划的关键节点。投入是研发 6 人 × 4 个月，如果被问能不能提前，答案取决于迁移口径什么时候定下来。", sources: ["F1-9"] },
  { i: 6, layout: "table", columns: ["风险", "影响", "应对"], rows: [["历史积分迁移口径未定", "可能影响 5 月上线", "[待补充]"], ["第三方商城是否接入未定", "可能增加一期预算，幅度 [待补充]", "[待补充]"]], notes: "这两项都还没有结论，材料里也没有给出对工期和预算的具体影响，应对措施要在会后补上。如果领导问谁来定，引到下一页的行动安排。", sources: ["F1-10"] },
  { i: 7, layout: "bullets", points: ["会上批准一期范围与 180 万元预算", "会后确定迁移口径和商城接入，负责人 [待补充]", "2027-03 交付规则引擎，2027-05 全量上线"], notes: "第一条请领导当场拍板；第二条需要指定负责人和时间，最好会上就定下来。", sources: ["F1-6", "F1-9", "F1-10"] },
];

/** The plan as a model would send it: fenced, to exercise the tolerant parser. */
export const DEMO_PLAN_TEXT = "```json\n" + JSON.stringify(DEMO_PLAN, null, 1) + "\n```";
export const DEMO_WRITE_TEXT = DEMO_LINES.map((l) => JSON.stringify(l)).join("\n");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A stand-in for anna.llm that replays the demo output. Writing only returns
 * the pages asked for (metadata.pages), like a real continuation would.
 */
export function createDemoLlm({ delay = 25 } = {}) {
  const usage = { inputTokens: 0, outputTokens: 0 };
  return {
    async complete() {
      await sleep(delay * 8);
      return { role: "assistant", content: { type: "text", text: DEMO_PLAN_TEXT }, model: "demo", stopReason: "endTurn", usage, _meta: { demo: true } };
    },
    async *stream(req) {
      const wanted = new Set(req?.metadata?.pages ?? DEMO_LINES.map((l) => l.i));
      const text = DEMO_LINES.filter((l) => wanted.has(l.i)).map((l) => JSON.stringify(l)).join("\n");
      for (let at = 0; at < text.length; at += 40) {
        await sleep(delay);
        yield { event: "model_token", text: text.slice(at, at + 40) };
      }
      yield { event: "complete", role: "assistant", content: { type: "text", text }, model: "demo", stopReason: "endTurn", usage, _meta: { demo: true } };
    },
  };
}
