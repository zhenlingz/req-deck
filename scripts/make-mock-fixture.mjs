// Writes dev/mock-llm.jsonl for `npm run dev:mock` from the demo output in
// bundle/lib/ai/demo.js, so the harness replays the same fictional plan and
// pages the in-app demo uses. Run after changing demo.js: npm run mock:fixture
import { writeFileSync } from "node:fs";
import { DEMO_PLAN_TEXT, DEMO_WRITE_TEXT } from "../bundle/lib/ai/demo.js";

const result = (text, outputTokens) => ({
  role: "assistant",
  content: { type: "text", text },
  model: "mock-model",
  stopReason: "endTurn",
  usage: { inputTokens: 1800, outputTokens },
  _meta: { mock: true },
});

const lines = [
  { ns: "llm", method: "complete", result: result(DEMO_PLAN_TEXT, 1200) },
  { ns: "llm", method: "stream", result: result(DEMO_WRITE_TEXT, 1500) },
];
const out = new URL("../dev/mock-llm.jsonl", import.meta.url);
writeFileSync(out, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
console.log(`wrote ${out.pathname} (${lines.length} fixtures)`);
