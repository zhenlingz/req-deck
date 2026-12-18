// Serves bundle/ with the same Content-Security-Policy that staging sends to
// app windows (captured 2026-12-18), so CSP problems show up locally.
// The app runs standalone here (no Anna host, no AI). Usage: npm run preview:csp
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const ROOT = resolve("bundle");
const PORT = Number(process.env.PORT || 5190);
const CSP = [
  "default-src 'none'",
  "base-uri 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "form-action 'self'",
].join("; ");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".bcmap": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
};

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "") || "index.html";
  const file = join(ROOT, path);
  if (!file.startsWith(ROOT)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "content-security-policy": CSP, "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-security-policy": CSP }).end("not found");
  }
}).listen(PORT, "127.0.0.1", () => console.log(`CSP preview: http://127.0.0.1:${PORT}/`));
