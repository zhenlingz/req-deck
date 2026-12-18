// Source-file intake. Files are read locally in the browser and never uploaded;
// parsing lives in ./ingest/.

export const LIMITS = {
  maxFiles: 5,
  maxFileBytes: 20 * 1024 * 1024,
};

export const ACCEPTED = {
  docx: { label: "Word" },
  pdf: { label: "PDF" },
  md: { label: "Markdown" },
  txt: { label: "文本" },
};

export const ACCEPT_ATTR = Object.keys(ACCEPTED).map((ext) => `.${ext}`).join(",");

export function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toLowerCase() : "";
}

/**
 * Validate a batch of newly picked files against what is already loaded.
 * @returns {{ accepted: File[], rejected: { name: string, reason: string }[] }}
 */
export function screenFiles(picked, existing) {
  const accepted = [];
  const rejected = [];
  const seen = new Set(existing.map((f) => `${f.name}:${f.size}`));

  for (const file of picked) {
    const ext = extOf(file.name);
    const key = `${file.name}:${file.size}`;
    if (!ACCEPTED[ext]) rejected.push({ name: file.name, reason: "暂不支持该格式" });
    else if (file.size > LIMITS.maxFileBytes) rejected.push({ name: file.name, reason: "超过 20 MB" });
    else if (seen.has(key)) rejected.push({ name: file.name, reason: "已添加" });
    else if (existing.length + accepted.length >= LIMITS.maxFiles) rejected.push({ name: file.name, reason: `最多 ${LIMITS.maxFiles} 个文件` });
    else {
      accepted.push(file);
      seen.add(key);
    }
  }
  return { accepted, rejected };
}

/** Rough token estimate: CJK ≈ 1 token/char, other text ≈ 1 token per 4 chars (conservative). */
export function estimateTokens(text) {
  const cjk = (text.match(/[㐀-鿿豈-﫿]/g) || []).length;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

/** A UI entry for a picked file; ingest fills in `doc` (or `error`). */
export function makeEntry(file) {
  return { id: crypto.randomUUID().slice(0, 8), file, name: file.name, size: file.size, ext: extOf(file.name), status: "parsing", doc: null, error: "" };
}
