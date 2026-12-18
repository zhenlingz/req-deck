// Tolerant JSON for model output: there is no JSON mode on the platform, so
// models may add code fences, prose, trailing commas, or stop mid-object.

/** Close an object/array left open by a truncated response. */
function closeOpen(text) {
  const stack = [];
  let inString = false;
  let escape = false;
  for (const ch of text) {
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch === "{" ? "}" : "]");
    else if (ch === "}" || ch === "]") stack.pop();
  }
  let out = text;
  if (inString) out += '"';
  out = out.replace(/,\s*$/, "").replace(/:\s*$/, ': ""').replace(/,\s*"[^"]*"\s*$/, ""); // dangling comma / key
  return out + stack.reverse().join("");
}

const tidy = (t) => t.replace(/,\s*([}\]])/g, "$1"); // trailing commas

function tryParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Parse the first JSON object in a model reply.
 * @returns {{ value: object, repaired: boolean } | null}
 */
export function extractJson(reply) {
  const text = String(reply ?? "").replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
  const start = text.indexOf("{");
  if (start < 0) return null;
  const end = text.lastIndexOf("}");
  const body = end > start ? text.slice(start, end + 1) : text.slice(start);
  for (const [candidate, repaired] of [[body, false], [tidy(body), true], [tidy(closeOpen(text.slice(start))), true]]) {
    const value = tryParse(candidate);
    if (value && typeof value === "object" && !Array.isArray(value)) return { value, repaired };
  }
  return null;
}

/**
 * Incremental scanner for a stream of JSON objects (JSON Lines, or objects
 * pretty-printed across lines, or wrapped in an array). Anything outside a
 * top-level {…} — fences, commas, prose — is ignored.
 */
export class ObjectStream {
  constructor() {
    this.buf = "";
    this.depth = 0;
    this.inString = false;
    this.escape = false;
    this.start = -1;
    this.pos = 0;
    this.bad = 0; // objects that failed to parse
  }

  /** @returns {object[]} objects completed by this chunk */
  push(chunk) {
    this.buf += chunk;
    const out = [];
    for (; this.pos < this.buf.length; this.pos++) {
      const ch = this.buf[this.pos];
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (ch === "\\") this.escape = true;
        else if (ch === '"') this.inString = false;
        else if (ch === "\n" && this.depth > 0) this.inString = false; // a raw newline cannot be inside a JSON string
        continue;
      }
      if (ch === '"' && this.depth > 0) this.inString = true;
      else if (ch === "{") {
        if (this.depth === 0) this.start = this.pos;
        this.depth++;
      } else if (ch === "}" && this.depth > 0) {
        this.depth--;
        if (this.depth === 0) {
          const raw = this.buf.slice(this.start, this.pos + 1);
          const value = tryParse(raw) ?? tryParse(tidy(raw));
          if (value) out.push(value);
          else this.bad++;
          this.buf = this.buf.slice(this.pos + 1);
          this.pos = -1;
          this.start = -1;
        }
      }
    }
    if (this.depth === 0) {
      this.buf = "";
      this.pos = 0;
    }
    return out;
  }

  /** True when the stream ended inside an object (truncated output). */
  get pending() {
    return this.depth > 0;
  }
}
