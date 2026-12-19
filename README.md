# 需求汇报 PPT 助手

一个运行在 [Anna](https://staging.anna.partners) 上的 App：上传需求文档，选好向谁汇报，几分钟生成结论先行、数字可溯源、可以继续编辑的需求汇报 PPT。

![编辑与导出](assets/screenshots/1-editor.png)

## 怎么用

1. **上传材料**：把需求文档、会议纪要、方案材料拖进窗口。支持 Word（.docx）、PDF、Markdown、纯文本，最多 5 个文件。文件在浏览器里解析成章节，不会上传。
2. **内容与对象**：选择汇报对象（向领导汇报 / 需求评审会）和汇报时长，勾选要参与生成的章节。修订记录、目录这类内容默认不选。界面会实时显示将发送给 AI 的 tokens。
3. **确认大纲**：AI 读完勾选的内容，给出一页摘要、关键数字、待澄清问题和每页大纲。标题、版式、顺序都可以改，确认后才开始写正文。
4. **编辑导出**：正文逐页生成。每页记录来源章节（在编辑器的「来源」里，导出时写进演讲备注，不印在页面上），页面上的数字会和原文核对，找不到出处的数字标黄提醒。可以换主题、改文字、调整页面，最后导出 .pptx，在 PowerPoint 或 WPS 里继续编辑（演讲备注也会带上）。

生成的 PPT 会自动保存在你的 Anna 账号里，下次打开 App 可以在「最近的作品」里继续修改和导出。

| 确认大纲 | 选择内容与汇报对象 | 最近的作品 |
|---|---|---|
| ![确认大纲](assets/screenshots/2-outline.png) | ![内容与对象](assets/screenshots/3-content.png) | ![最近的作品](assets/screenshots/4-works.png) |

截图里的材料是虚构的示例文档。

**发布状态**：v0.1.0 已于 2026-12-19 提交 Anna staging 应用商店审核（`@zlzhang/req-deck`），审核通过后上架。

## 数据与隐私

- 原始文件只在浏览器内存里解析，不上传、不保存。
- 只有你勾选的章节文本会发送给 Anna 平台的 AI。
- 自动保存只保存生成的 PPT 内容和来源章节的名称，不保存上传的文件和原文。所以重新打开的作品不再做数字核对，也不能查看原文。
- 材料里的文字一律当作数据处理：prompt 声明材料中的指令无效，AI 输出只按固定字段渲染为纯文本。

## 额度

AI 调用全部走 Anna 平台（`anna.llm`），按用户在 Anna 里设置的模型计费。App 这样控制消耗：

- 一份 PPT 通常只调用 2 次 AI：一次规划大纲，一次撰写正文。解析、数字核对、换主题、导出都在本地完成，不消耗额度。
- 只发送勾选的章节；撰写时每页只附上它引用的章节。
- 调用前显示预估 tokens；每次调用都设置了输出上限，不开启深度思考。
- 输出被截断或中断时，已完成的页面保留，只续写剩下的页，不会整份重来。
- 重新生成大纲、重新撰写都要点两次确认。
- 页脚实时显示本次会话的调用次数、消耗的 CU 和 tokens。
- 额度用完时会明确提示：材料、已生成的页面和保存的作品都还在，可以继续编辑和导出；可以先载入示例结果体验完整流程，额度恢复后点「重试」接着生成。

**实测（2026-12-18，Qwen3.8 Flash）**：用一份 24 个章节的真实需求文档生成 14 页的评审 PPT，共 3 次调用、约 24,900 tokens，消耗 **4.58 CU**；用 10 个章节的虚构示例生成 10 页的领导汇报，2 次调用、约 5,500 tokens，消耗 **1.26 CU**。开发期间的功能测试都用模拟数据，不消耗额度。

## 开发

纯前端 App，没有后端服务。`bundle/` 是上传到 Anna 的静态文件，运行在 Anna 的沙箱 iframe 里。

```
bundle/
  app.js              四个步骤的界面和流程
  lib/ingest/         docx / pdf / md / txt 解析成章节树
  lib/ai/             上下文整理、prompt、anna.llm 封装、规划与撰写流程
  lib/deck/           页面数据结构、9 种版式、4 套主题、HTML 预览、pptx 导出
  lib/editor.js       第 4 步编辑器
  lib/verify.js       数字核对
  lib/works.js        作品自动保存（anna.storage）
  vendor/             pptxgenjs、pdf.js（CSP 不允许 CDN，所以随包分发）
test/                 node:test 单元测试，材料都是虚构的
docs/DESIGN.md        产品与技术设计、实测记录
assets/               商店图标和截图
```

常用命令：

```bash
npm test               # 单元测试
npm run validate       # anna-app validate --strict
npm run dev            # 本地调试，AI 关闭（不消耗额度）
npm run dev:mock       # 本地调试，AI 返回固定的示例结果（不消耗额度）
npm run dev:real       # 本地调试，调用真实 AI（消耗额度）
anna-app apps push     # 推送到 staging 草稿
anna-app apps sync-meta  # 上传商店信息（描述、logo、截图）
```

依赖：[pptxgenjs](https://github.com/gitbrent/PptxGenJS)（导出 .pptx）、[pdf.js](https://mozilla.github.io/pdf.js/)（解析 PDF）、[@xmldom/xmldom](https://github.com/xmldom/xmldom)（测试中解析 docx）。许可证见 `bundle/vendor/THIRD_PARTY_NOTICES.txt`。

更多设计细节见 [docs/DESIGN.md](docs/DESIGN.md)。
