// Local, zero-cost checks for things a strict reviewer would flag that the
// layout engine cannot see: topic-style titles, titles that promise a
// dimension the page lacks, and a cover without presenter or department.
// They are hints for the user, not errors: nothing is changed or blocked.
import { PLACEHOLDER } from "./schema.js";
import { slideText } from "../verify.js";

// Words a topic heading tends to end with: "现状问题", "技术架构", "X：Y 规则".
const TOPIC_END = /(全景|概述|概览|总览|介绍|详解|说明|规则|方案|现状|背景|目标|计划|规划|架构|流程|清单|范围|总结|设计|需求|要求|分析|情况|问题|模块|功能|指标|进度|安排|思路|策略|体系|机制|口径|标准)$/;
// Signs the title already states something: a verb or a judgement. Only
// multi-character words (plus 是), since single characters such as 需, 能, 会
// also sit inside nouns (需求, 功能, 会员).
const CLAIM = /(是|导致|造成|提升|提高|降低|减少|增加|缩短|延长|实现|支持|统一|完成|上线|只做|建议|确保|解决|避免|不再|不能|无法|没有|已经|需要(?!的)|必须|应该|可以|能够|聚焦|覆盖|替代|依赖|影响|决定|节省|超过|达到|低于|高于|不足|缺少|分散|集中|滞后|延迟|确认|交付|启动|推进|落地|先做|放到|纳入|暂缓)/;

export const TOPIC_HINT = "标题像话题，建议写成结论句，例如「规则分散导致每月 1,200 起争议」";

/** A hint when `title` reads like a topic heading, else "". */
export function titleHint(title, layout) {
  if (layout === "cover" || layout === "closing") return "";
  const t = String(title ?? "").trim().replace(/[。.!！?？]+$/, "");
  if (!t || t.includes(PLACEHOLDER) || /[\d，,]/.test(t) || CLAIM.test(t)) return "";
  const bare = t.replace(/[（(][^）)]*[）)]$/, ""); // "范围（一期）" → "范围"
  return TOPIC_END.test(bare) || [...bare].length <= 6 ? TOPIC_HINT : "";
}

// A dimension named in the title, and what its content looks like on the page.
const DIMENSIONS = [
  ["优先级", /优先级|P\d/],
  ["负责人", /负责|责任人|牵头|owner/i],
  ["预算", /预算|成本|费用|投入|万|元/],
  ["验收标准", /验收/],
];

/** Hints for one slide in its deck. */
export function slideHints(slide, deck) {
  const out = [];
  if (slide.layout === "cover") {
    if (!deck?.meta?.presenter && !deck?.meta?.department) out.push("封面还没有汇报人和部门，可以在下方填写。");
    return out;
  }
  if (slide.layout === "closing") return out;
  const topic = titleHint(slide.title, slide.layout);
  if (topic) out.push(topic);
  const body = slideText({ ...slide, title: "" });
  for (const [word, re] of DIMENSIONS) {
    if (slide.title?.includes(word) && !re.test(body)) out.push(`标题提到「${word}」，但这一页内容里没有，${slide.layout === "table" ? "建议加一列" : "建议补上或改标题"}。`);
  }
  return out;
}
