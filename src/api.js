// Catnip – Server (REST-API). Läuft auf Cloudflare Pages (dist/_worker.js);
// Erinnerungen (runReminders) und Pflege-Ampel (runCare) ruft der Cron-Worker in cron/ jede Minute auf.

import { listMedia, addMedia, putChunk, finishMedia, editMedia, deleteMedia, mediaRaw } from "./media.js";
import { listStock, saveStock, addStock, deleteStock } from "./stock.js";
import { notifyUsers, webPushConfigured } from "./push.js";
import { fcmConfigured } from "./fcm.js";
import {
  parseLocal, localDay, localDateTime, occurrencesBetween, nextReminder, humanWhen, RECURRENCES,
} from "./time.js";
import {
  getCare, addLog, editLog, deleteLog, removeLastLog, taskHistory, weekCare, saveTask, deleteTask, renameTask, quickTask,
  saveCat, deleteCat, sendMiau, pushStatus, currentStatus, careTasks, listCats, saveRecord, deleteRecord,
} from "./care.js";

const LIMITS = { title: 200, notes: 2000, body: 5000, name: 40, image: 10 * 1024 * 1024, apk: 24 * 1024 * 1024 };
const REMIND_OPTIONS = [0, 10, 30, 60, 120, 1440, 2880, 10080];

// ---------- kleine Helfer ----------
export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}
const err = (status, error, extra) => json({ error, ...(extra || {}) }, status);
const nowIso = () => new Date().toISOString();

function rand(n) {
  const a = crypto.getRandomValues(new Uint8Array(n));
  let s = "";
  for (const x of a) s += (x % 36).toString(36);
  return s;
}
/** Zeitlich sortierbare ID (gleiche Länge -> Textvergleich = Zeitvergleich) */
export function newId() { return Date.now().toString(36).padStart(9, "0") + rand(7); }

export async function sha256Hex(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function clip(s, n) {
  if (s == null) return null;
  s = String(s).replace(/\r\n/g, "\n");
  return s.length > n ? s.slice(0, n) : s;
}

function safeEqual(a, b) {
  a = String(a || ""); b = String(b || "");
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function readJson(request) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 200000) throw Object.assign(new Error("zu groß"), { status: 413 });
  try { return await request.json(); } catch { throw Object.assign(new Error("ungültiges JSON"), { status: 400 }); }
}

async function setState(env, key, value) {
  await env.DB.prepare("INSERT INTO app_state (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
    .bind(key, value, nowIso()).run();
}
async function getState(env, key) {
  const r = await env.DB.prepare("SELECT value FROM app_state WHERE key=?").bind(key).first();
  return r ? r.value : null;
}

// ---------- Anmeldung ----------
const _auth = new Map(); // hash -> {user, t}

async function authUser(request, url, env) {
  const h = request.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7).trim() : (url.searchParams.get("t") || "").trim();
  if (!token || token.length < 12) return null;
  const hash = await sha256Hex(token);
  const c = _auth.get(hash);
  if (c && Date.now() - c.t < 60000) return c.user;
  const user = await env.DB.prepare("SELECT id, name, color, avatar FROM users WHERE token_hash=?").bind(hash).first();
  if (user) _auth.set(hash, { user, t: Date.now() });
  return user || null;
}

async function allUsers(env) {
  return (await env.DB.prepare("SELECT id, name, color, avatar, last_seen FROM users ORDER BY id").all()).results || [];
}
async function otherUserIds(env, meId) {
  return (await allUsers(env)).map((u) => u.id).filter((id) => id !== meId);
}

// ---------- Router ----------
export async function handleApi(request, env, ctx) {
  try {
    return await route(request, env, ctx);
  } catch (e) {
    const status = (e && e.status) || 500;
    return err(status, status === 500 ? "internal" : String(e.message), status === 500 ? { detail: String(e && e.message || e) } : undefined);
  }
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method;
  const bg = (p) => { try { if (ctx && ctx.waitUntil) ctx.waitUntil(p); } catch {} };
  {
    if (path === "/api/health") return json({ ok: true, now: nowIso() });
    if (path === "/api/app-update" && method === "GET") return json(await latestApk(env));
    if (path === "/api/app-update/upload" && method === "POST") return uploadApk(request, env, url);
    if (path === "/api/build/config" && method === "GET") return buildConfig(request, env);

    const me = await authUser(request, url, env);
    if (!me) return err(401, "unauthorized");

    if (path === "/api/app-update/apk" && method === "GET") return downloadApk(env);

    // --- Profil ---
    if (path === "/api/me" && method === "GET") return json(await meInfo(env, me));
    if (path === "/api/me" && method === "PATCH") return updateMe(request, env, me);

    // --- Abgleich (Polling) ---
    if (path === "/api/sync" && method === "GET") return sync(env, me, url);

    // --- Nachrichten ---
    if (path === "/api/messages" && method === "GET") return listMessages(env, url);
    if (path === "/api/messages" && method === "POST") return postMessage(request, env, me, bg);
    if (path === "/api/messages/read" && method === "POST") return markRead(request, env, me);
    let m = path.match(/^\/api\/messages\/([a-z0-9]{8,40})$/);
    if (m && method === "PATCH") return editMessage(request, env, me, m[1]);
    if (m && method === "DELETE") return deleteMessage(env, me, m[1]);

    // --- Bilder ---
    if (path === "/api/images" && method === "POST") return uploadImage(request, env);
    m = path.match(/^\/api\/images\/([a-z0-9]{8,40})\/raw$/);
    if (m && method === "GET") return getImage(env, m[1]);

    // --- Termine ---
    if (path === "/api/events" && method === "GET") return listEvents(env, url);
    if (path === "/api/events" && method === "POST") return saveEvent(request, env, me, null, bg);
    m = path.match(/^\/api\/events\/([a-z0-9]{8,40})$/);
    if (m && (method === "PATCH" || method === "PUT")) return saveEvent(request, env, me, m[1], bg);
    if (m && method === "DELETE") return deleteEvent(env, me, m[1], bg);

    // --- Pflege (Futter, Katzenklo, Katzen) ---
    const statusLater = () => bg(pushStatus(env, true).catch(() => {}));
    if (path === "/api/care" && method === "GET") return json(await getCare(env, url));
    if (path === "/api/status" && method === "GET") return json(await currentStatus(env));
    if (path === "/api/care/logs" && method === "POST") return json(await addLog(request, env, me, statusLater), 201);
    m = path.match(/^\/api\/care\/logs\/([a-z0-9]{8,40})$/);
    if (m && method === "PATCH") return json(await editLog(request, env, m[1], statusLater));
    if (m && method === "DELETE") return json(await deleteLog(env, me, m[1], statusLater));
    if (path === "/api/care/tasks" && method === "GET") return json({ tasks: await careTasks(env) });
    if (path === "/api/care/tasks" && method === "POST") { const r = await saveTask(request, env, null); statusLater(); return json(r, 201); }
    m = path.match(/^\/api\/care\/tasks\/([a-z0-9]{8,40})\/history$/);
    if (m && method === "GET") return json(await taskHistory(env, m[1], url));
    m = path.match(/^\/api\/care\/tasks\/([a-z0-9]{8,40})$/);
    if (m && method === "PATCH") { const r = await saveTask(request, env, m[1]); statusLater(); return json(r); }
    if (m && method === "DELETE") { const r = await deleteTask(env, m[1]); statusLater(); return json(r); }
    if (path === "/api/cats" && method === "GET") { const [a, b] = await Promise.all([listCats(env), listMedia(env)]); return json({ ...a, ...b }); }
    m = path.match(/^\/api\/cats\/([a-z0-9]{8,40})\/media$/);
    if (m && method === "POST") return json(await addMedia(request, env, m[1]), 201);
    m = path.match(/^\/api\/media\/([a-z0-9]{8,40})\/chunks\/(\d{1,4})$/);
    if (m && method === "PUT") return json(await putChunk(request, env, m[1], m[2]));
    m = path.match(/^\/api\/media\/([a-z0-9]{8,40})\/done$/);
    if (m && method === "POST") return json(await finishMedia(request, env, m[1]));
    m = path.match(/^\/api\/media\/([a-z0-9]{8,40})\/raw$/);
    if (m && method === "GET") return mediaRaw(request, env, m[1]);
    m = path.match(/^\/api\/media\/([a-z0-9]{8,40})$/);
    if (m && method === "PATCH") return json(await editMedia(request, env, m[1]));
    if (m && method === "DELETE") return json(await deleteMedia(env, m[1]));

    // --- Vorrat (Futter, Streu) ---
    if (path === "/api/stock" && method === "GET") return json({ items: await listStock(env) });
    if (path === "/api/stock" && method === "POST") return json(await saveStock(request, env, null), 201);
    m = path.match(/^\/api\/stock\/([a-z0-9]{8,40})\/add$/);
    if (m && method === "POST") return json(await addStock(request, env, m[1]));
    m = path.match(/^\/api\/stock\/([a-z0-9]{8,40})$/);
    if (m && method === "PATCH") return json(await saveStock(request, env, m[1]));
    if (m && method === "DELETE") return json(await deleteStock(env, m[1]));
    if (path === "/api/cats" && method === "POST") return json(await saveCat(request, env, me, null, statusLater), 201);
    m = path.match(/^\/api\/cats\/([a-z0-9]{8,40})\/records$/);
    if (m && method === "POST") return json(await saveRecord(request, env, m[1], null), 201);
    m = path.match(/^\/api\/cats\/records\/([a-z0-9]{8,40})$/);
    if (m && method === "PATCH") return json(await saveRecord(request, env, null, m[1]));
    if (m && method === "DELETE") return json(await deleteRecord(env, m[1]));
    m = path.match(/^\/api\/cats\/([a-z0-9]{8,40})$/);
    if (m && method === "PATCH") return json(await saveCat(request, env, me, m[1], statusLater));
    if (m && method === "DELETE") return json(await deleteCat(env, m[1], statusLater));

    // --- Wochenplaner (Strichlisten = Pflege-Einträge) ---
    if (path === "/api/week" && method === "GET") return getWeek(env, url);
    if (path === "/api/tracker/items" && method === "POST") { const b = await readJson(request); return json(await quickTask(env, b.name), 201); }
    m = path.match(/^\/api\/tracker\/items\/([a-z0-9]{8,40})$/);
    if (m && method === "PATCH") { const b = await readJson(request); return json(await renameTask(env, m[1], b.name)); }
    if (m && method === "DELETE") { const r = await deleteTask(env, m[1]); statusLater(); return json(r); }
    if (path === "/api/tracker/marks" && method === "POST") {
      const b = await readJson(request);
      const fake = { json: async () => ({ task_id: b.item_id, day: b.day }) };
      return json(await addLog(fake, env, me, statusLater), 201);
    }
    if (path === "/api/tracker/marks" && method === "DELETE") { const b = await readJson(request); return json(await removeLastLog(env, me, b.item_id, b.day, statusLater)); }
    if (path === "/api/week/items" && method === "POST") return addWeekItem(request, env, me);
    m = path.match(/^\/api\/week\/items\/([a-z0-9]{8,40})$/);
    if (m && method === "PATCH") return editWeekItem(request, env, m[1]);
    if (m && method === "DELETE") return deleteWeekItem(env, m[1]);

    // --- Push ---
    if (path === "/api/push/fcm-token" && method === "POST") return registerFcm(request, env, me);
    if (path === "/api/push/webpush" && method === "POST") return registerWebPush(request, env, me);
    if (path === "/api/push/webpush" && method === "DELETE") return unregisterWebPush(request, env, me);
    if (path === "/api/push/status" && method === "GET") return pushInfo(env, me);
    if (path === "/api/push/test" && method === "POST") {
      const r = await notifyUsers(env, [me.id], { title: "🐾 Test", body: "Benachrichtigungen funktionieren!", channel: "messages", tag: "test", data: { type: "test" } });
      return json({ ok: r.sent > 0, ...r });
    }
    if (path === "/api/push/miau" && method === "POST") {
      const r = await sendMiau(env, me, await otherUserIds(env, me.id));
      return json({ ok: r.sent > 0, ...r });
    }
    if (path === "/api/push/nudge" && method === "POST") {
      const to = await otherUserIds(env, me.id);
      const r = await notifyUsers(env, to, { title: (me.avatar ? me.avatar + " " : "") + me.name, body: "stupst dich an 🐾", channel: "messages", tag: "nudge-" + me.id, data: { type: "nudge" } });
      return json({ ok: r.sent > 0, ...r });
    }

    return err(404, "not_found");
  }
}

// ---------- Profil ----------
async function meInfo(env, me) {
  return {
    me,
    users: await allUsers(env),
    now: nowIso(),
    push: {
      fcm: fcmConfigured(env),
      webpush: webPushConfigured(env),
      vapid_public: env.VAPID_PUBLIC || null,
    },
  };
}

async function updateMe(request, env, me) {
  const b = await readJson(request);
  const name = b.name != null ? clip(String(b.name).trim(), LIMITS.name) : null;
  const avatar = b.avatar != null ? clip(String(b.avatar).trim(), 16) : null;
  const color = b.color != null && /^#[0-9a-fA-F]{6}$/.test(b.color) ? b.color : null;
  if (b.name != null && !name) return err(400, "Name fehlt");
  await env.DB.prepare("UPDATE users SET name=COALESCE(?,name), avatar=COALESCE(?,avatar), color=COALESCE(?,color) WHERE id=?")
    .bind(name, avatar, color, me.id).run();
  _auth.clear();
  const user = await env.DB.prepare("SELECT id, name, color, avatar FROM users WHERE id=?").bind(me.id).first();
  return json({ me: user });
}

// ---------- Nachrichten ----------
const MSG_SELECT = `SELECT m.id, m.sender, m.body, m.image_id, m.reply_to, m.created_at, m.updated_at, m.edited_at, m.deleted,
  r.sender AS reply_sender, r.body AS reply_body, r.image_id AS reply_image, r.deleted AS reply_deleted
  FROM messages m LEFT JOIN messages r ON r.id = m.reply_to`;

function shapeMsg(r) {
  const o = {
    id: r.id, sender: r.sender, body: r.deleted ? null : r.body, image_id: r.deleted ? null : r.image_id,
    reply_to: r.reply_to, created_at: r.created_at, updated_at: r.updated_at, edited_at: r.edited_at, deleted: !!r.deleted,
  };
  if (r.reply_to) {
    o.reply = r.reply_sender == null ? { missing: true }
      : { sender: r.reply_sender, body: r.reply_deleted ? null : clip(r.reply_body, 160), image: !r.reply_deleted && !!r.reply_image, deleted: !!r.reply_deleted };
  }
  return o;
}

async function readsMap(env) {
  const rows = (await env.DB.prepare("SELECT user_id, last_read_message_id, last_read_at FROM reads").all()).results || [];
  const o = {};
  for (const r of rows) o[r.user_id] = { id: r.last_read_message_id, at: r.last_read_at };
  return o;
}

async function sync(env, me, url) {
  const since = url.searchParams.get("since");
  const now = nowIso();
  // last_seen höchstens alle 20 s schreiben
  const cutoff = new Date(Date.now() - 20000).toISOString();
  const touch = env.DB.prepare("UPDATE users SET last_seen=? WHERE id=? AND (last_seen IS NULL OR last_seen < ?)").bind(now, me.id, cutoff);
  let msgs;
  if (since) {
    msgs = env.DB.prepare(MSG_SELECT + " WHERE m.updated_at >= ? ORDER BY m.id LIMIT 300").bind(since);
  } else {
    msgs = env.DB.prepare("SELECT * FROM (" + MSG_SELECT + " ORDER BY m.id DESC LIMIT 60) ORDER BY id");
  }
  const [, mr, ur, rr, er] = await env.DB.batch([
    touch,
    msgs,
    env.DB.prepare("SELECT id, name, color, avatar, last_seen FROM users ORDER BY id"),
    env.DB.prepare("SELECT user_id, last_read_message_id, last_read_at FROM reads"),
    env.DB.prepare("SELECT value FROM app_state WHERE key='events_rev'"),
  ]);
  const reads = {};
  for (const r of rr.results || []) reads[r.user_id] = { id: r.last_read_message_id, at: r.last_read_at };
  const myRead = (reads[me.id] && reads[me.id].id) || "";
  const unread = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE sender<>? AND deleted=0 AND id>?").bind(me.id, myRead).first();
  return json({
    now,
    messages: (mr.results || []).map(shapeMsg),
    full: !since,
    users: ur.results || [],
    reads,
    unread: (unread && unread.n) || 0,
    events_rev: (er.results && er.results[0] && er.results[0].value) || "0",
  });
}

async function listMessages(env, url) {
  const before = url.searchParams.get("before");
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
  const q = before
    ? env.DB.prepare(MSG_SELECT + " WHERE m.id < ? ORDER BY m.id DESC LIMIT ?").bind(before, limit)
    : env.DB.prepare(MSG_SELECT + " ORDER BY m.id DESC LIMIT ?").bind(limit);
  const rows = (await q.all()).results || [];
  return json({ messages: rows.reverse().map(shapeMsg), more: rows.length === limit });
}

function previewText(body, imageId) {
  const t = String(body || "").replace(/\s+/g, " ").trim();
  if (t) return t.length > 140 ? t.slice(0, 139) + "…" : t;
  return imageId ? "📷 Foto" : "";
}

async function postMessage(request, env, me, bg) {
  const b = await readJson(request);
  const body = clip(b.body, LIMITS.body);
  const text = body && body.trim() ? body : null;
  const image_id = b.image_id && /^[a-z0-9]{8,40}$/.test(b.image_id) ? b.image_id : null;
  if (!text && !image_id) return err(400, "Nachricht ist leer");
  const reply_to = b.reply_to && /^[a-z0-9]{8,40}$/.test(b.reply_to) ? b.reply_to : null;
  const id = newId();
  const t = nowIso();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO messages (id, sender, body, image_id, reply_to, created_at, updated_at, deleted) VALUES (?,?,?,?,?,?,?,0)")
      .bind(id, me.id, text, image_id, reply_to, t, t),
    // Wer schreibt, hat alles davor gelesen
    env.DB.prepare("INSERT INTO reads (user_id, last_read_message_id, last_read_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET last_read_message_id=excluded.last_read_message_id, last_read_at=excluded.last_read_at")
      .bind(me.id, id, t),
  ]);
  const row = await env.DB.prepare(MSG_SELECT + " WHERE m.id=?").bind(id).first();
  bg((async () => {
    const to = await otherUserIds(env, me.id);
    await notifyUsers(env, to, {
      title: (me.avatar ? me.avatar + " " : "") + me.name,
      body: previewText(text, image_id),
      channel: "messages", tag: "msg-" + me.id, data: { type: "message", id },
    });
  })());
  return json({ message: shapeMsg(row) }, 201);
}

async function editMessage(request, env, me, id) {
  const b = await readJson(request);
  const body = clip(b.body, LIMITS.body);
  if (!body || !body.trim()) return err(400, "Text fehlt");
  const t = nowIso();
  const r = await env.DB.prepare("UPDATE messages SET body=?, edited_at=?, updated_at=? WHERE id=? AND sender=? AND deleted=0")
    .bind(body, t, t, id, me.id).run();
  if (!r.meta || !r.meta.changes) return err(404, "Nicht gefunden oder nicht deine Nachricht");
  return json({ message: shapeMsg(await env.DB.prepare(MSG_SELECT + " WHERE m.id=?").bind(id).first()) });
}

async function deleteMessage(env, me, id) {
  const row = await env.DB.prepare("SELECT image_id FROM messages WHERE id=? AND sender=? AND deleted=0").bind(id, me.id).first();
  if (!row) return err(404, "Nicht gefunden oder nicht deine Nachricht");
  const t = nowIso();
  await env.DB.prepare("UPDATE messages SET deleted=1, body=NULL, image_id=NULL, updated_at=? WHERE id=?").bind(t, id).run();
  if (row.image_id) { try { await env.FILES.delete("img:" + row.image_id); } catch {} }
  return json({ ok: true });
}

async function markRead(request, env, me) {
  const b = await readJson(request);
  const id = String(b.message_id || "");
  if (!/^[a-z0-9]{8,40}$/.test(id)) return err(400, "message_id fehlt");
  // Nur vorwärts
  await env.DB.prepare(`INSERT INTO reads (user_id, last_read_message_id, last_read_at) VALUES (?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET last_read_message_id=excluded.last_read_message_id, last_read_at=excluded.last_read_at
    WHERE reads.last_read_message_id IS NULL OR reads.last_read_message_id < excluded.last_read_message_id`)
    .bind(me.id, id, nowIso()).run();
  return json({ ok: true, reads: await readsMap(env) });
}

// ---------- Bilder (KV) ----------
async function uploadImage(request, env) {
  const ct = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  let bytes, mime;
  if (ct.startsWith("image/")) {
    const len = Number(request.headers.get("content-length") || 0);
    if (len > LIMITS.image) return err(413, "Bild zu groß (max. 10 MB)");
    bytes = await request.arrayBuffer();
    mime = ct;
  } else if (ct === "application/json") {
    const len = Number(request.headers.get("content-length") || 0);
    if (len > LIMITS.image * 1.4) return err(413, "Bild zu groß (max. 10 MB)");
    const b = await request.json();
    mime = String(b.mime || "image/jpeg").toLowerCase();
    const bin = atob(String(b.dataBase64 || ""));
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    bytes = u.buffer;
  } else return err(415, "Nur Bilder");
  if (!/^image\/(jpeg|png|webp|gif|heic|heif)$/.test(mime)) return err(415, "Bildformat nicht unterstützt");
  if (!bytes.byteLength) return err(400, "Leeres Bild");
  if (bytes.byteLength > LIMITS.image) return err(413, "Bild zu groß (max. 10 MB)");
  const id = newId();
  await env.FILES.put("img:" + id, bytes, { metadata: { mime, size: bytes.byteLength } });
  return json({ image_id: id }, 201);
}

async function getImage(env, id) {
  const { value, metadata } = await env.FILES.getWithMetadata("img:" + id, "arrayBuffer");
  if (!value) return err(404, "not_found");
  return new Response(value, {
    headers: { "content-type": (metadata && metadata.mime) || "image/jpeg", "cache-control": "private, max-age=31536000, immutable" },
  });
}

// ---------- Termine ----------
async function bumpEvents(env) { await setState(env, "events_rev", Date.now().toString(36)); }

function parseEventInput(b, existing) {
  const pick = (k) => (b[k] !== undefined ? b[k] : existing ? existing[k] : undefined);
  const title = clip(String(pick("title") || "").trim(), LIMITS.title);
  if (!title) throw Object.assign(new Error("Titel fehlt"), { status: 400 });
  const all_day = (b.all_day !== undefined ? !!b.all_day : !!(existing && existing.all_day)) ? 1 : 0;

  let startMs, endMs = null;
  if (b.start !== undefined) {
    const s = String(b.start || "");
    startMs = parseLocal(all_day ? s.slice(0, 10) : s);
    if (startMs == null) throw Object.assign(new Error("Startzeit ungültig"), { status: 400 });
  } else if (existing) startMs = Date.parse(existing.start_at);
  else throw Object.assign(new Error("Startzeit fehlt"), { status: 400 });

  if (b.end !== undefined) {
    const e = b.end ? String(b.end) : "";
    if (e) {
      endMs = parseLocal(all_day ? e.slice(0, 10) : e);
      if (endMs == null) throw Object.assign(new Error("Ende ungültig"), { status: 400 });
    }
  } else if (existing && existing.end_at) endMs = Date.parse(existing.end_at);
  if (endMs != null && endMs < startMs) throw Object.assign(new Error("Das Ende liegt vor dem Anfang"), { status: 400 });
  if (endMs === startMs && all_day) endMs = null;

  let for_user = b.for_user !== undefined ? (b.for_user || null) : existing ? existing.for_user : null;
  let remind = b.remind_minutes !== undefined ? b.remind_minutes : existing ? existing.remind_minutes : null;
  remind = remind === null || remind === "" ? null : Number(remind);
  if (remind != null && (!Number.isFinite(remind) || remind < 0 || remind > 40320)) throw Object.assign(new Error("Erinnerung ungültig"), { status: 400 });
  let recurrence = b.recurrence !== undefined ? (b.recurrence || null) : existing ? existing.recurrence : null;
  if (recurrence && !RECURRENCES.includes(recurrence)) throw Object.assign(new Error("Wiederholung ungültig"), { status: 400 });
  const notes = clip(pick("notes") != null ? String(pick("notes")) : null, LIMITS.notes);
  const cat = b.cat_id !== undefined ? b.cat_id : existing ? existing.cat_id : null;
  const cat_id = cat && /^[a-z0-9]{8,40}$/.test(String(cat)) ? String(cat) : null;
  return {
    title, notes: notes && notes.trim() ? notes : null, all_day,
    start_at: new Date(startMs).toISOString(), end_at: endMs != null ? new Date(endMs).toISOString() : null,
    for_user, remind_minutes: remind, recurrence, cat_id,
  };
}

function occurrenceOut(ev, occ) {
  const start = Date.parse(ev.start_at);
  // Geburtstag: Alter dazuschreiben ("🎂 Feline hat Geburtstag (4)")
  let title = ev.title;
  if (ev.kind === "birthday") {
    const age = Number(localDay(occ).slice(0, 4)) - Number(localDay(start).slice(0, 4));
    if (age > 0) title += " (" + age + ")";
  }
  const dur = ev.end_at ? Date.parse(ev.end_at) - start : 0;
  const end = ev.end_at ? occ + dur : null;
  return {
    id: ev.id + ":" + occ.toString(36), event_id: ev.id, title, notes: ev.notes, all_day: !!ev.all_day,
    cat_id: ev.cat_id || null, kind: ev.kind || null,
    start_at: new Date(occ).toISOString(), end_at: end != null ? new Date(end).toISOString() : null,
    start_local: ev.all_day ? localDay(occ) : localDateTime(occ),
    end_local: end != null ? (ev.all_day ? localDay(end) : localDateTime(end)) : null,
    day: localDay(occ), end_day: end != null ? localDay(end) : localDay(occ),
    created_by: ev.created_by, for_user: ev.for_user, remind_minutes: ev.remind_minutes, recurrence: ev.recurrence,
    series_start_local: ev.all_day ? localDay(start) : localDateTime(start),
    series_end_local: ev.end_at ? (ev.all_day ? localDay(Date.parse(ev.end_at)) : localDateTime(Date.parse(ev.end_at))) : null,
    updated_at: ev.updated_at,
  };
}

async function listEvents(env, url) {
  const from = parseLocal(url.searchParams.get("from")) ?? (Date.now() - 31 * 864e5);
  let to = parseLocal(url.searchParams.get("to")) ?? (from + 62 * 864e5);
  if (to - from > 400 * 864e5) to = from + 400 * 864e5;
  const toIso = new Date(to).toISOString();
  // Einmalige Termine im Zeitraum (mit Puffer für lange Termine) + alle wiederkehrenden, die vorher beginnen
  const cat = url.searchParams.get("cat");
  const catSql = cat && /^[a-z0-9]{8,40}$/.test(cat) ? " AND cat_id=?" : "";
  const binds = [toIso, new Date(from - 864e5).toISOString()].concat(catSql ? [cat] : []);
  const rows = (await env.DB.prepare(
    "SELECT * FROM events WHERE start_at < ? AND (recurrence IS NOT NULL OR COALESCE(end_at, start_at) >= ?)" + catSql + " ORDER BY start_at"
  ).bind(...binds).all()).results || [];
  const out = [];
  for (const ev of rows) {
    const start = Date.parse(ev.start_at);
    const dur = ev.end_at ? Date.parse(ev.end_at) - start : 0;
    for (const occ of occurrencesBetween(start, dur, ev.recurrence, from, to)) out.push(occurrenceOut(ev, occ));
  }
  out.sort((a, b) => (a.start_at < b.start_at ? -1 : a.start_at > b.start_at ? 1 : (b.all_day - a.all_day)));
  return json({ events: out, rev: (await getState(env, "events_rev")) || "0" });
}

function remindSchedule(ev) {
  const r = nextReminder(ev, Date.now());
  return r ? new Date(r.at).toISOString() : null;
}

async function saveEvent(request, env, me, id, bg) {
  const b = await readJson(request);
  let existing = null;
  if (id) {
    existing = await env.DB.prepare("SELECT * FROM events WHERE id=?").bind(id).first();
    if (!existing) return err(404, "Termin nicht gefunden");
    if (existing.kind === "birthday") return err(400, "Den Geburtstag bitte im Katzen-Profil ändern");
  }
  const users = await allUsers(env);
  const v = parseEventInput(b, existing);
  if (v.for_user && !users.some((u) => u.id === v.for_user)) return err(400, "Unbekannte Person");
  let catName = null;
  if (v.cat_id) {
    const c = await env.DB.prepare("SELECT name FROM cats WHERE id=?").bind(v.cat_id).first();
    if (!c) return err(400, "Unbekannte Katze");
    catName = c.name;
  }
  const t = nowIso();
  const next_remind_at = remindSchedule(v);
  if (!id) {
    id = newId();
    await env.DB.prepare(`INSERT INTO events (id,title,notes,start_at,end_at,all_day,created_by,for_user,remind_minutes,next_remind_at,recurrence,cat_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, v.title, v.notes, v.start_at, v.end_at, v.all_day, me.id, v.for_user, v.remind_minutes, next_remind_at, v.recurrence, v.cat_id, t, t).run();
  } else {
    await env.DB.prepare(`UPDATE events SET title=?,notes=?,start_at=?,end_at=?,all_day=?,for_user=?,remind_minutes=?,next_remind_at=?,recurrence=?,cat_id=?,updated_at=? WHERE id=?`)
      .bind(v.title, v.notes, v.start_at, v.end_at, v.all_day, v.for_user, v.remind_minutes, next_remind_at, v.recurrence, v.cat_id, t, id).run();
  }
  await bumpEvents(env);
  const ev = await env.DB.prepare("SELECT * FROM events WHERE id=?").bind(id).first();
  // Die andere Person informieren (wenn der Termin sie betrifft)
  if (b.notify !== false) {
    bg((async () => {
      const to = users.map((u) => u.id).filter((uid) => uid !== me.id && (!ev.for_user || ev.for_user === uid));
      if (!to.length) return;
      const changed = !!existing;
      await notifyUsers(env, to, {
        title: (changed ? "📅 Termin geändert: " : "📅 Neuer Termin: ") + ev.title,
        body: humanWhen(Date.parse(ev.start_at), !!ev.all_day) + (catName ? " · für " + catName : "") + " · von " + me.name,
        channel: "events", tag: "event-" + ev.id, data: { type: "event", id: ev.id, day: localDay(Date.parse(ev.start_at)) },
      });
    })());
  }
  return json({ event: occurrenceOut(ev, Date.parse(ev.start_at)) }, existing ? 200 : 201);
}

async function deleteEvent(env, me, id, bg) {
  const ev = await env.DB.prepare("SELECT * FROM events WHERE id=?").bind(id).first();
  if (!ev) return err(404, "Termin nicht gefunden");
  if (ev.kind === "birthday") return err(400, "Den Geburtstag bitte im Katzen-Profil entfernen");
  await env.DB.prepare("DELETE FROM events WHERE id=?").bind(id).run();
  await bumpEvents(env);
  bg((async () => {
    const to = (await otherUserIds(env, me.id)).filter((uid) => !ev.for_user || ev.for_user === uid);
    if (to.length) await notifyUsers(env, to, {
      title: "🗑️ Termin gelöscht: " + ev.title, body: humanWhen(Date.parse(ev.start_at), !!ev.all_day) + " · von " + me.name,
      channel: "events", tag: "event-" + ev.id, data: { type: "event", id: ev.id },
    });
  })());
  return json({ ok: true });
}

// ---------- Erinnerungen (Cron) ----------
function leadText(minutes, allDay) {
  const m = Number(minutes);
  if (allDay) return m >= 1440 ? (m === 1440 ? "morgen" : "in " + Math.round(m / 1440) + " Tagen") : "heute";
  if (m === 0) return "jetzt";
  if (m < 60) return "in " + m + " Minuten";
  if (m < 1440) return m === 60 ? "in 1 Stunde" : "in " + Math.round(m / 60) + " Stunden";
  if (m === 1440) return "morgen";
  if (m === 10080) return "in einer Woche";
  return "in " + Math.round(m / 1440) + " Tagen";
}

export async function runReminders(env, nowMs = Date.now()) {
  const nowI = new Date(nowMs).toISOString();
  const rows = (await env.DB.prepare("SELECT * FROM events WHERE next_remind_at IS NOT NULL AND next_remind_at <= ? ORDER BY next_remind_at LIMIT 50")
    .bind(nowI).all()).results || [];
  if (!rows.length) return { due: 0, sent: 0 };
  const users = await allUsers(env);
  let sent = 0;
  for (const ev of rows) {
    const at = Date.parse(ev.next_remind_at);
    const cur = nextReminder(ev, at - 1);                       // das fällige Vorkommen
    const nxt = nextReminder(ev, Math.max(at, nowMs));           // das nächste danach
    const nextIso = nxt ? new Date(nxt.at).toISOString() : null;
    // Erst umstellen, dann senden: verhindert doppelte Erinnerungen, falls zwei Läufe überlappen
    const upd = await env.DB.prepare("UPDATE events SET next_remind_at=?, reminded_at=? WHERE id=? AND next_remind_at=?")
      .bind(nextIso, nowI, ev.id, ev.next_remind_at).run();
    if (!upd.meta || !upd.meta.changes) continue;
    if (!cur || nowMs - at > 6 * 3600e3) continue; // zu spät (z. B. Ausfall) -> nicht mehr erinnern
    const to = ev.for_user ? [ev.for_user] : users.map((u) => u.id);
    const r = await notifyUsers(env, to, {
      title: "⏰ " + occurrenceOut(ev, cur.occ).title,
      body: leadText(ev.remind_minutes, !!ev.all_day) + " · " + humanWhen(cur.occ, !!ev.all_day) + (ev.notes ? "\n" + clip(ev.notes, 100) : ""),
      channel: "events", tag: "remind-" + ev.id, data: { type: "event", id: ev.id, day: localDay(cur.occ) },
    });
    sent += r.sent;
  }
  return { due: rows.length, sent };
}

// ---------- Push-Registrierung ----------
async function registerFcm(request, env, me) {
  const b = await readJson(request);
  const token = String(b.token || "").trim();
  if (token.length < 20 || token.length > 4096) return err(400, "Token ungültig");
  const status = b.status === false ? 0 : 1;
  await env.DB.prepare("INSERT INTO fcm_tokens (token,user_id,platform,status,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(token) DO UPDATE SET user_id=excluded.user_id, platform=excluded.platform, status=excluded.status, updated_at=excluded.updated_at")
    .bind(token, me.id, clip(b.platform || "android", 20), status, nowIso()).run();
  return json({ ok: true, status: await currentStatus(env) });
}

async function registerWebPush(request, env, me) {
  const b = await readJson(request);
  const s = b.subscription || b;
  const endpoint = String(s.endpoint || "");
  const keys = s.keys || {};
  if (!/^https:\/\//.test(endpoint) || !keys.p256dh || !keys.auth) return err(400, "Abo ungültig");
  const data = JSON.stringify({ endpoint, p256dh: keys.p256dh, auth: keys.auth });
  await env.DB.prepare("INSERT INTO webpush_subs (endpoint,user_id,data,updated_at) VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, data=excluded.data, updated_at=excluded.updated_at")
    .bind(endpoint, me.id, data, nowIso()).run();
  return json({ ok: true });
}

async function unregisterWebPush(request, env, me) {
  const b = await readJson(request);
  await env.DB.prepare("DELETE FROM webpush_subs WHERE endpoint=? AND user_id=?").bind(String(b.endpoint || ""), me.id).run();
  return json({ ok: true });
}

async function pushInfo(env, me) {
  const f = await env.DB.prepare("SELECT COUNT(*) AS n FROM fcm_tokens WHERE user_id=?").bind(me.id).first();
  const w = await env.DB.prepare("SELECT COUNT(*) AS n FROM webpush_subs WHERE user_id=?").bind(me.id).first();
  return json({
    fcm: fcmConfigured(env), webpush: webPushConfigured(env),
    my_android_devices: (f && f.n) || 0, my_browser_devices: (w && w.n) || 0,
    last_error: await getState(env, "fcm_last_error"),
  });
}

// ---------- App-Update (APK) ----------
async function latestApk(env) {
  try {
    const v = await getState(env, "apk_latest");
    if (v) {
      const j = JSON.parse(v);
      return { build: Number(j.build) || 0, sha: j.sha || null, size: j.size || null, published_at: j.published_at || null };
    }
  } catch {}
  return { build: 0, sha: null, size: null, published_at: null };
}

async function uploadApk(request, env, url) {
  if (!env.APK_HOOK_SECRET) return err(503, "APK_HOOK_SECRET fehlt");
  if (!safeEqual(request.headers.get("x-apk-hook"), env.APK_HOOK_SECRET)) return err(401, "unauthorized");
  const build = parseInt(url.searchParams.get("build") || "0", 10);
  if (!(build > 0)) return err(400, "build fehlt");
  const cur = await latestApk(env);
  if (build < cur.build) return err(409, "älter als die aktuelle Version", { current: cur.build });
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength < 1000) return err(400, "APK fehlt");
  if (bytes.byteLength > LIMITS.apk) return err(413, "APK zu groß");
  await env.FILES.put("apk:latest", bytes);
  const v = { build, sha: String(url.searchParams.get("sha") || "").slice(0, 40) || null, size: bytes.byteLength, published_at: nowIso() };
  await setState(env, "apk_latest", JSON.stringify(v));
  return json({ ok: true, ...v });
}

async function downloadApk(env) {
  const apk = await env.FILES.get("apk:latest", "arrayBuffer");
  if (!apk) return err(404, "Noch keine APK hochgeladen");
  return new Response(apk, {
    headers: {
      "content-type": "application/vnd.android.package-archive",
      "content-disposition": 'attachment; filename="catnip.apk"',
      "cache-control": "no-store",
    },
  });
}

// Build-Konfiguration für GitHub Actions (Signaturschlüssel, Firebase-Datei), geschützt mit APK_HOOK_SECRET.
// So braucht GitHub nur ein einziges Secret. Inhalt liegt in KV unter "build:config".
async function buildConfig(request, env) {
  if (!env.APK_HOOK_SECRET) return err(503, "APK_HOOK_SECRET fehlt");
  if (!safeEqual(request.headers.get("x-apk-hook"), env.APK_HOOK_SECRET)) return err(401, "unauthorized");
  const cfg = await env.FILES.get("build:config", "json");
  return json(cfg || {});
}

// ---------- Wochenplaner ----------
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEK_KINDS = ["goal", "task", "call"];

function addDaysKey(k, n) {
  const d = new Date(k + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function mondayOf(k) {
  const d = new Date(k + "T00:00:00Z");
  return addDaysKey(k, -((d.getUTCDay() + 6) % 7));
}

async function getWeek(env, url) {
  const q = url.searchParams.get("start") || localDay(Date.now());
  if (!DAY_RE.test(q)) return err(400, "start ungültig");
  const start = mondayOf(q), end = addDaysKey(start, 6);
  const [care, notes] = await Promise.all([
    weekCare(env, start, end),
    env.DB.prepare("SELECT id, kind, text, done, created_by, created_at FROM week_items WHERE week=? ORDER BY created_at").bind(start).all(),
  ]);
  return json({ start, end, items: care.items, marks: care.marks, notes: (notes.results || []).map((n) => ({ ...n, done: !!n.done })) });
}

async function addWeekItem(request, env, me) {
  const b = await readJson(request);
  const week = String(b.week || ""), kind = String(b.kind || "");
  const text = clip(String(b.text || "").trim(), 300);
  if (!DAY_RE.test(week) || !WEEK_KINDS.includes(kind) || !text) return err(400, "Angaben fehlen");
  const id = newId(), t = nowIso();
  await env.DB.prepare("INSERT INTO week_items (id,week,kind,text,done,created_by,created_at,updated_at) VALUES (?,?,?,?,0,?,?,?)")
    .bind(id, mondayOf(week), kind, text, me.id, t, t).run();
  await bumpEvents(env);
  return json({ item: { id } }, 201);
}

async function editWeekItem(request, env, id) {
  const b = await readJson(request);
  const text = b.text != null ? clip(String(b.text).trim(), 300) : null;
  const done = b.done != null ? (b.done ? 1 : 0) : null;
  await env.DB.prepare("UPDATE week_items SET text=COALESCE(?,text), done=COALESCE(?,done), updated_at=? WHERE id=?").bind(text || null, done, nowIso(), id).run();
  await bumpEvents(env);
  return json({ ok: true });
}

async function deleteWeekItem(env, id) {
  await env.DB.prepare("DELETE FROM week_items WHERE id=?").bind(id).run();
  await bumpEvents(env);
  return json({ ok: true });
}
