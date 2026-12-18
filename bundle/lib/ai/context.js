// What the model sees of the user's files: the selected sections, each
// wrapped in <doc id="F1-3"> so slides can cite them and the app can show the
// original text next to a slide. Built locally; costs nothing.
import { estimateTokens } from "../files.js";
import { flattenSections, sectionBody } from "../ingest/sections.js";

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Keep material from closing our tags or opening new ones (prompt-injection hygiene). */
const neutralise = (text) => text.replace(/<(\/?)(doc|materials)\b/gi, "＜$1$2");
const attr = (s) => s.replace(/["<>\n]/g, " ").trim();

/**
 * @param {Array<{doc, name}>} files  parsed files in upload order
 * @param {Set<string>} selected       section ids to include
 * @returns {{ docs: object[], byRef: Map<string, object>, tokens: number, signature: string }}
 */
export function buildContext(files, selected) {
  const docs = [];
  files.forEach((file, fi) => {
    const fileLabel = clip(file.doc.title || file.name, 16);
    const parents = [];
    flattenSections(file.doc.sections).forEach((section, si) => {
      parents.length = section.depth - 1;
      parents[section.depth - 1] = section.title;
      if (!selected.has(section.id)) return;
      const text = sectionBody(section).trim();
      if (!text) return;
      const ref = `F${fi + 1}-${si + 1}`;
      docs.push({
        ref,
        sectionId: section.id,
        file: file.doc.title || file.name,
        title: section.title,
        path: parents.filter(Boolean).join(" > "),
        text,
        tokens: estimateTokens(text) + 12,
        label: files.length > 1 ? `${fileLabel} · ${clip(section.title, 18)}` : clip(section.title, 24),
      });
    });
  });
  return {
    docs,
    byRef: new Map(docs.map((d) => [d.ref, d])),
    tokens: docs.reduce((n, d) => n + d.tokens, 0),
    signature: docs.map((d) => `${d.ref}:${d.tokens}`).join(","),
  };
}

/** Serialise docs for a prompt. */
export function materialsBlock(docs) {
  const body = docs
    .map((d) => `<doc id="${d.ref}" file="${attr(d.file)}" path="${attr(d.path)}">\n${neutralise(d.text)}\n</doc>`)
    .join("\n");
  return `<materials>\n${body}\n</materials>`;
}

/** Docs cited by some refs; all docs when none of the refs is known. */
export function docsFor(context, refs) {
  const picked = [...new Set(refs)].map((r) => context.byRef.get(r)).filter(Boolean);
  return picked.length ? context.docs.filter((d) => picked.includes(d)) : context.docs;
}

/** Display labels for refs, for the editor's 来源 field and speaker notes ("来源：…"). */
export function labelsFor(context, refs) {
  return [...new Set(refs)].map((r) => context?.byRef.get(r)?.label).filter(Boolean);
}
