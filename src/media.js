// Catnip – Fotos und Videos pro Katze.
// Fotos liegen wie Chat-Bilder in KV (img:<id>). Videos werden in Stücken hochgeladen und gespeichert
// (KV vid:<id>:<n>, je höchstens CHUNK Byte), beim Abspielen mit Range-Unterstützung wieder zusammengesetzt.

const ID_RE = /^[a-z0-9]{8,40}$/;
export const CHUNK = 8 * 1024 * 1024;
const MAX_VIDEO = 200 * 1024 * 1024;
const nowIso = () => new Date().toISOString();
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
function clip(s, n) {
  if (s == null) return null;
  s = String(s).trim();
  return s ? s.slice(0, n) : null;
}
function newId() {
  const a = crypto.getRandomValues(new Uint8Array(7));
  let s = "";
  for (const x of a) s += (x % 36).toString(36);
  return Date.now().toString(36).padStart(9, "0") + s;
}
const capBytes = (env) => (Number(env.MEDIA_CAP_MB) || 900) * 1024 * 1024;

function shape(m) {
  return {
    id: m.id, cat_id: m.cat_id, kind: m.kind, image_id: m.image_id, poster_id: m.poster_id, mime: m.mime,
    size: m.size, duration: m.duration, caption: m.caption, created_at: m.created_at,
  };
}

export async function listMedia(env) {
  const [rows, used] = await Promise.all([
    env.DB.prepare("SELECT m.* FROM cat_media m JOIN cats c ON c.id=m.cat_id WHERE c.active=1 AND m.ready=1 ORDER BY m.created_at DESC").all(),
    usedBytes(env),
  ]);
  return { media: (rows.results || []).map(shape), media_used: used, media_cap: capBytes(env) };
}

async function usedBytes(env) {
  const r = await env.DB.prepare("SELECT COALESCE(SUM(size),0) AS s FROM cat_media").first();
  return Number(r.s) || 0;
}

export async function addMedia(request, env, catId) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  if (!(await env.DB.prepare("SELECT id FROM cats WHERE id=? AND active=1").bind(catId).first())) throw bad("Katze nicht gefunden", 404);
  const id = newId(), t = nowIso();
  const caption = clip(b.caption, 300);
  if (b.kind === "image") {
    const img = String(b.image_id || "");
    if (!ID_RE.test(img)) throw bad("Foto fehlt");
    const size = Math.max(0, Math.min(20 * 1024 * 1024, Number(b.size) || 0));
    await env.DB.prepare("INSERT INTO cat_media (id,cat_id,kind,image_id,mime,size,ready,caption,created_at) VALUES (?,?,'image',?,?,?,1,?,?)")
      .bind(id, catId, img, clip(b.mime, 40) || "image/jpeg", size, caption, t).run();
    return { media: shape(await env.DB.prepare("SELECT * FROM cat_media WHERE id=?").bind(id).first()) };
  }
  if (b.kind !== "video") throw bad("Art fehlt");
  const mime = String(b.mime || "").toLowerCase().split(";")[0];
  if (!/^video\/(mp4|webm|quicktime|3gpp|x-matroska|x-m4v)$/.test(mime)) throw bad("Videoformat nicht unterstützt", 415);
  const size = Number(b.size) || 0;
  if (size <= 0) throw bad("Leeres Video");
  if (size > MAX_VIDEO) throw bad("Video zu groß (max. 200 MB) – bitte kürzer aufnehmen", 413);
  if ((await usedBytes(env)) + size > capBytes(env)) throw bad("Der Speicher für Videos ist voll. Bitte alte Videos löschen.", 413);
  const chunks = Math.ceil(size / CHUNK);
  const duration = Number(b.duration) > 0 ? Math.round(Number(b.duration) * 10) / 10 : null;
  await env.DB.prepare("INSERT INTO cat_media (id,cat_id,kind,mime,size,chunks,duration,ready,caption,created_at) VALUES (?,?,'video',?,?,?,?,0,?,?)")
    .bind(id, catId, mime, size, chunks, duration, caption, t).run();
  return { media: { id, chunks }, chunk_size: CHUNK };
}

export async function putChunk(request, env, id, n) {
  const m = await env.DB.prepare("SELECT * FROM cat_media WHERE id=? AND kind='video' AND ready=0").bind(id).first();
  if (!m) throw bad("Upload nicht gefunden", 404);
  n = Number(n);
  if (!Number.isInteger(n) || n < 0 || n >= m.chunks) throw bad("Stück ungültig");
  const want = n < m.chunks - 1 ? CHUNK : m.size - CHUNK * (m.chunks - 1);
  const buf = await request.arrayBuffer();
  if (buf.byteLength !== want) throw bad("Stück unvollständig (" + buf.byteLength + " statt " + want + " Byte)");
  await env.FILES.put("vid:" + id + ":" + n, buf);
  return { ok: true };
}

export async function finishMedia(request, env, id) {
  const b = await request.json().catch(() => ({}));
  const m = await env.DB.prepare("SELECT * FROM cat_media WHERE id=? AND kind='video'").bind(id).first();
  if (!m) throw bad("Upload nicht gefunden", 404);
  const poster = ID_RE.test(String(b.poster_id || "")) ? String(b.poster_id) : null;
  await env.DB.prepare("UPDATE cat_media SET ready=1, poster_id=COALESCE(?, poster_id) WHERE id=?").bind(poster, id).run();
  return { media: shape(await env.DB.prepare("SELECT * FROM cat_media WHERE id=?").bind(id).first()) };
}

export async function editMedia(request, env, id) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  const m = await env.DB.prepare("SELECT id FROM cat_media WHERE id=?").bind(id).first();
  if (!m) throw bad("nicht gefunden", 404);
  if (b.caption !== undefined) await env.DB.prepare("UPDATE cat_media SET caption=? WHERE id=?").bind(clip(b.caption, 300), id).run();
  return { media: shape(await env.DB.prepare("SELECT * FROM cat_media WHERE id=?").bind(id).first()) };
}

async function removeFiles(env, m) {
  const keys = [];
  for (let i = 0; i < (Number(m.chunks) || 0); i++) keys.push("vid:" + m.id + ":" + i);
  // Foto nicht löschen, wenn es gerade das Profilbild einer Katze ist
  for (const img of [m.image_id, m.poster_id]) {
    if (!img) continue;
    const used = await env.DB.prepare("SELECT id FROM cats WHERE photo_id=?").bind(img).first();
    if (!used) keys.push("img:" + img);
  }
  await Promise.all(keys.map((k) => env.FILES.delete(k).catch(() => {})));
}

export async function deleteMedia(env, id) {
  const m = await env.DB.prepare("SELECT * FROM cat_media WHERE id=?").bind(id).first();
  if (!m) return { ok: true };
  await env.DB.prepare("DELETE FROM cat_media WHERE id=?").bind(id).run();
  await removeFiles(env, m);
  return { ok: true };
}

/** Video abspielen (mit Range, damit Spulen geht). */
export async function mediaRaw(request, env, id) {
  const m = await env.DB.prepare("SELECT * FROM cat_media WHERE id=? AND kind='video' AND ready=1").bind(id).first();
  if (!m) return new Response("not found", { status: 404 });
  const size = Number(m.size);
  let start = 0, end = size - 1, partial = false;
  const r = /^bytes=(\d*)-(\d*)$/.exec((request.headers.get("range") || "").trim());
  if (r && (r[1] || r[2])) {
    if (r[1]) { start = Number(r[1]); if (r[2]) end = Math.min(Number(r[2]), size - 1); }
    else { start = Math.max(0, size - Number(r[2])); }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": "bytes */" + size } });
    partial = true;
  }
  const first = Math.floor(start / CHUNK), last = Math.floor(end / CHUNK);
  let c = first;
  const stream = new ReadableStream({
    async pull(ctl) {
      if (c > last) { ctl.close(); return; }
      const buf = await env.FILES.get("vid:" + id + ":" + c, "arrayBuffer");
      if (!buf) { ctl.error(new Error("Stück fehlt")); return; }
      const off = c * CHUNK;
      const a = Math.max(0, start - off), z = Math.min(buf.byteLength, end - off + 1);
      ctl.enqueue(new Uint8Array(buf, a, z - a));
      c++;
    },
  });
  const h = {
    "content-type": m.mime || "video/mp4", "accept-ranges": "bytes", "content-length": String(end - start + 1),
    "cache-control": "private, max-age=31536000, immutable",
  };
  if (partial) h["content-range"] = "bytes " + start + "-" + end + "/" + size;
  return new Response(stream, { status: partial ? 206 : 200, headers: h });
}

/** Cron: abgebrochene Uploads nach 6 Stunden aufräumen. */
export async function cleanupMedia(env, nowMs = Date.now()) {
  const old = new Date(nowMs - 6 * 3600e3).toISOString();
  const rows = (await env.DB.prepare("SELECT * FROM cat_media WHERE ready=0 AND created_at < ? LIMIT 5").bind(old).all()).results || [];
  for (const m of rows) {
    await env.DB.prepare("DELETE FROM cat_media WHERE id=?").bind(m.id).run();
    await removeFiles(env, m);
  }
  return rows.length;
}
