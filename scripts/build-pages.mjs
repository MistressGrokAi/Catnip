// Baut dist/_worker.js für Cloudflare Pages: API + alle Dateien aus public/ in einem Paket.
// (So braucht der Deploy keinen separaten Datei-Upload.)
import fs from "fs";
import path from "path";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".json": "application/json",
  ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".mp3": "audio/mpeg", ".ogg": "audio/ogg",
};
const files = {};
(function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) { walk(p); continue; }
    const rel = "/" + path.relative("public", p).split(path.sep).join("/");
    const ext = path.extname(p);
    const buf = fs.readFileSync(p);
    const text = /^text\/|javascript|json|svg/.test(TYPES[ext] || "");
    files[rel] = { t: TYPES[ext] || "application/octet-stream", ...(text ? { s: buf.toString("utf8") } : { b: buf.toString("base64") }) };
  }
})("public");

fs.rmSync("dist", { recursive: true, force: true });
fs.mkdirSync("dist");
fs.writeFileSync("dist/_worker.js", `import { handleApi } from "../src/api.js";
const FILES = ${JSON.stringify(files)};

const cache = new Map();
function body(f) {
  if (f.s != null) return f.s;
  if (!cache.has(f)) cache.set(f, Uint8Array.from(atob(f.b), (c) => c.charCodeAt(0)));
  return cache.get(f);
}
const ALIAS = { "/": "/index.html", "/install": "/install.html" };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, ctx);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    const p = ALIAS[url.pathname] || url.pathname;
    const f = FILES[p];
    if (!f) return new Response("Nicht gefunden", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    const html = f.t.startsWith("text/html") || p === "/sw.js";
    return new Response(request.method === "HEAD" ? null : body(f), {
      headers: {
        "content-type": f.t,
        "cache-control": html ? "no-cache" : "public, max-age=300",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      },
    });
  },
};
`);
console.log("dist/_worker.js gebaut (" + Object.keys(files).length + " Dateien)");
