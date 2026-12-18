// Number check: every number on a slide should appear in the sections the
// slide cites. Runs locally on demand; costs nothing. Misses are flagged for
// the user to check, not removed — the model may have converted "三个" to 3.

const NUMBER = /(?<![A-Za-z\d.])(\d{1,3}(?:[,，]\d{3})+|\d+)(\.\d+)?(\s*[%％])?/g;

/** Comparable form of source text: ASCII digits, no thousands separators. */
export function normaliseDigits(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/(\d)[,，](?=\d{3}(?!\d))/g, "$1");
}

/**
 * Numbers worth checking in a piece of text. Single-digit integers are
 * skipped (ordinals, "3 个模块", "5 月" — too many false alarms).
 * @returns {Array<{ shown: string, value: string }>}
 */
export function numbersIn(text) {
  const out = [];
  for (const m of normaliseDigits(text).matchAll(NUMBER)) {
    const int = m[1].replace(/[,，]/g, "");
    const value = int.replace(/^0+(?=\d)/, "") + (m[2] || "");
    if (!m[2] && !m[3] && Number(int) < 10) continue;
    out.push({ shown: m[0].trim(), value });
  }
  return out;
}

/** All visible text on a slide (not notes or sources). */
export function slideText(s) {
  const parts = [s.title, s.subtitle, s.conclusion, s.ask, s.note, ...(s.points || [])];
  (s.cards || []).concat(s.steps || []).forEach((c) => parts.push(c.h, c.d));
  (s.stats || []).forEach((x) => parts.push(x.value, x.label));
  if (s.layout === "table") parts.push(...s.columns, ...s.rows.flat());
  if (s.layout === "two-column") parts.push(s.left.h, ...s.left.points, s.right.h, ...s.right.points);
  return parts.filter(Boolean).join("\n");
}

/**
 * @param {object} slide
 * @param {{ docs: object[], byRef: Map }} context
 * @returns {string[]} numbers (as shown) not found in the cited sections
 */
export function uncheckedNumbers(slide, context) {
  if (!context?.docs.length || slide.layout === "cover" || slide.layout === "closing") return [];
  const cited = (slide.refs || []).map((r) => context.byRef.get(r)).filter(Boolean);
  const haystack = normaliseDigits((cited.length ? cited : context.docs).map((d) => `${d.path}\n${d.title}\n${d.text}`).join("\n"));
  const missing = [];
  for (const n of numbersIn(slideText(slide))) {
    const re = new RegExp(`(?<![\\d.])0*${n.value.replace(".", "\\.")}(?![\\d]|\\.\\d)`);
    if (!re.test(haystack) && !missing.includes(n.shown)) missing.push(n.shown);
  }
  return missing;
}
