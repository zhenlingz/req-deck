// Thin wrapper over anna.llm: one place for request defaults, usage
// accounting and turning platform errors into messages users can act on.

export class AiError extends Error {
  /** @param {"disabled"|"standalone"|"quota"|"model"|"provider"|"aborted"|"parse"} kind */
  constructor(kind, message, cause) {
    super(message);
    this.kind = kind;
    this.cause = cause;
  }
  /** Worth offering "retry" for. */
  get retryable() {
    return this.kind === "provider" || this.kind === "parse";
  }
}

// Out of credits / over the platform's call limit. Seen: APP_ERR_QUOTA_EXCEEDED (SDK docs), APP_QUOTA_EXCEEDED
// (dev server); the rest are defensive guesses at billing wording. ("credit" does not match "credentials".)
const QUOTA = /quota|credit|insufficient[ _-]?(balance|funds)|payment[ _-]?required|余额不足|额度不足|额度已用完/i;

export const QUOTA_MESSAGE = "你的 Anna AI 额度已用完（或暂时达到调用上限）。上传的材料、已生成的页面和保存的作品都还在，可以继续编辑和导出；额度恢复后点「重试」即可继续。";

export function toAiError(err) {
  if (err instanceof AiError) return err;
  const code = String(err?.code ?? "");
  const text = `${code} ${err?.message ?? ""}`;
  if (code === "llm_disabled") return new AiError("disabled", "开发模式下 AI 已关闭（--no-llm），可以载入示例结果体验流程。", err);
  if (QUOTA.test(text) || code === "402") return new AiError("quota", QUOTA_MESSAGE, err);
  if (/ModelNotFound|no longer available|model[^.]{0,40}not (found|available)|no provider serves/i.test(text)) {
    // The user's default model is gone upstream (seen on staging: a retired OpenRouter model). Retrying won't help.
    return new AiError("model", "你在 Anna 里设置的 AI 模型目前不可用（服务商已下线）。请在 Anna「Advanced → LLM」里换一个模型后再试，例如 Qwen3.8 Flash。", err);
  }
  return new AiError("provider", `AI 服务暂时不可用${code ? `（${code}）` : ""}，请稍后重试。`, err);
}

/** CU charged for one call. The field name is read defensively; M5 confirms it on staging. */
export function costOf(res) {
  const m = res?._meta ?? {};
  for (const v of [m.quotaConsumed, m.quota_consumed, m.costCU, m.billedCostCU, m.cost?.cu, res?.usage?.costCU]) {
    const n = Number(v);
    if (v !== undefined && v !== null && Number.isFinite(n)) return n;
  }
  return null;
}

const message = (text) => [{ role: "user", content: { type: "text", text } }];
const isUnsupported = (err) => /unknown_method|not_implemented|-32601|Method not found/i.test(`${err?.code} ${err?.message}`);

/**
 * @param {object|null} llm  anna.llm (or a stand-in with the same shape)
 * @param {(u: {feature, cu, inputTokens, outputTokens, model}) => void} onUsage
 */
export function createAi(llm, { onUsage = () => {}, standalone = false } = {}) {
  const request = ({ system, user, maxTokens, temperature, feature, extra }) => ({
    messages: message(user),
    systemPrompt: system,
    maxTokens,
    temperature,
    thinking: false, // structured output does not benefit enough to pay for reasoning tokens
    modelPreferences: { costPriority: 1 },
    metadata: { app: "req-deck", feature, ...extra },
  });

  const record = (feature, res) => {
    if (res?._meta && !createAi.loggedMeta) {
      createAi.loggedMeta = true;
      console.info("[req-deck] llm _meta keys:", Object.keys(res._meta).join(", ")); // field names only, no content
    }
    onUsage({
      feature,
      cu: costOf(res),
      inputTokens: Number(res?.usage?.inputTokens) || 0,
      outputTokens: Number(res?.usage?.outputTokens) || 0,
      model: res?.model || "",
    });
  };

  const ensure = () => {
    if (!llm) throw standalone
      ? new AiError("standalone", "未连接 Anna，无法调用 AI。可以载入示例结果体验流程。")
      : new AiError("disabled", "AI 暂不可用。");
  };

  return {
    get available() {
      return !!llm;
    },

    /** One-shot call. @returns {Promise<{text, stopReason}>} */
    async complete(opts) {
      ensure();
      let res;
      try {
        res = await llm.complete(request(opts));
      } catch (err) {
        throw toAiError(err);
      }
      record(opts.feature, res);
      return { text: String(res?.content?.text ?? ""), stopReason: res?.stopReason || "endTurn" };
    },

    /**
     * Streaming call; falls back to complete() on hosts without llm.stream.
     * @param {(delta: string) => void} onText
     * @param {AbortSignal} [signal]  stops reading; text received so far is kept
     * @returns {Promise<{text, stopReason}>}  stopReason "aborted" when cancelled
     */
    async stream(opts, onText, signal) {
      ensure();
      let text = "";
      let final = null;
      try {
        for await (const ev of llm.stream(request(opts))) {
          if (signal?.aborted) break;
          if (!ev || typeof ev !== "object") continue;
          if (ev.event === "model_token" && ev.text) {
            text += ev.text;
            onText(ev.text);
          } else if (ev.event === "complete") {
            final = ev;
          } else if (ev.event === "error") {
            throw Object.assign(new Error(ev.message || "llm.stream failed"), { code: ev.code });
          }
        }
      } catch (err) {
        if (!text && isUnsupported(err)) {
          const res = await this.complete(opts);
          onText(res.text);
          return res;
        }
        if (text) {
          console.warn("[req-deck] stream ended with an error after partial output", err);
          return { text, stopReason: "error", error: toAiError(err) };
        }
        throw toAiError(err);
      }
      if (final) record(opts.feature, final);
      if (signal?.aborted) return { text, stopReason: "aborted" };
      const full = typeof final?.content?.text === "string" && final.content.text.length > text.length ? final.content.text : text;
      if (full.length > text.length) onText(full.slice(text.length)); // host slimmed frames
      return { text: full, stopReason: final?.stopReason || (final ? "endTurn" : "error") };
    },
  };
}
