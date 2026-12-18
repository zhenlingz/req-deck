// A fictional deck that exercises all nine layouts. Used until M4 generates
// decks from the user's files, and by the tests. No real project data.
import { normalizeDeck } from "./schema.js";

export function sampleDeck(overrides = {}) {
  return normalizeDeck({
    title: "会员积分系统升级需求汇报",
    audience: "leader",
    theme: "blue",
    meta: { presenter: "张三", department: "会员运营部", date: "2027 年 1 月" },
    slides: [
      { layout: "cover", title: "会员积分系统升级需求汇报", subtitle: "统一积分规则，实时到账，运营自助配置（虚构示例）" },
      {
        layout: "summary",
        title: "一页看懂：一期聚焦规则引擎与实时账户",
        conclusion: "建议一期投入 180 万元，5 个月上线规则引擎与实时积分账户",
        points: ["争议工单每月约 1,200 起，目标下降 50%", "积分到账从 T+1 缩短到实时", "运营活动配置从排期 2 周变为当天自助"],
        ask: "请批准一期范围（规则引擎 + 积分账户）与 180 万元预算",
        notes: "开场 30 秒讲清结论：做什么、花多少、要什么决定。",
        sources: ["需求说明书 §1", "需求说明书 §3"],
      },
      {
        layout: "two-column",
        title: "现状问题集中在规则分散和到账延迟",
        left: { h: "现状", points: ["规则分散在三个系统，口径不一致", "积分 T+1 到账，大促期间投诉集中", "活动规则依赖研发排期"] },
        right: { h: "目标", points: ["统一规则引擎，一处配置全渠道生效", "积分实时到账，流水可追溯", "运营自助配置，当天上线"] },
        sources: ["需求说明书 §1.1", "需求说明书 §1.2"],
      },
      {
        layout: "cards",
        title: "需求全景：三大模块，两个 P0",
        cards: [
          { h: "规则引擎（P0）", d: "按渠道、类目、会员等级配置积分倍率，变更需审批后生效" },
          { h: "积分账户（P0）", d: "实时余额与流水查询，流水保留 3 年" },
          { h: "运营后台（P1）", d: "活动配置、人工调账与审批流" },
        ],
        sources: ["需求说明书 §2"],
      },
      {
        layout: "stats",
        title: "关键数字",
        stats: [
          { value: "1,200 起", label: "每月积分争议工单", source: "§1" },
          { value: "3.5 天", label: "争议平均处理时长", source: "§1" },
          { value: "180 万元", label: "一期预算", source: "§3" },
        ],
        note: "预算按研发 6 人 × 4 个月估算，不含第三方商城接入",
      },
      {
        layout: "table",
        title: "需求范围与优先级",
        columns: ["模块", "说明", "优先级", "一期"],
        rows: [
          ["规则引擎", "统一配置积分获取与消耗规则", "P0", "是"],
          ["积分账户", "实时余额、流水查询", "P0", "是"],
          ["运营后台", "活动配置、人工调账", "P1", "否"],
          ["第三方商城接入", "待确认是否纳入", "待定", "否"],
        ],
        sources: ["需求说明书 §2"],
      },
      {
        layout: "process",
        title: "实施路径：5 个月分三步上线",
        steps: [
          { h: "需求冻结", d: "1 月完成评审与口径确认" },
          { h: "规则引擎", d: "3 月完成开发与灰度" },
          { h: "积分账户", d: "4 月完成历史积分迁移" },
          { h: "全量上线", d: "5 月全渠道切换" },
        ],
        sources: ["需求说明书 §3"],
      },
      {
        layout: "bullets",
        title: "风险与需要提前确认的事项",
        points: ["历史积分迁移口径尚未确定，影响上线时间", "第三方商城是否接入，影响预算约 30%", "大促期间不做切换，需避开 3 月中旬"],
        notes: "这一页请领导重点关注第二条，它决定预算区间。",
        sources: ["需求说明书 §4"],
      },
      { layout: "closing", title: "谢谢", subtitle: "欢迎提问与讨论" },
    ],
    ...overrides,
  });
}
