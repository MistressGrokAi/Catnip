// Catnip – Vorrat (Katzenfutter, Streu …): Stand, Verbrauch, "reicht noch", Warnung wenn knapp.
// Zwei Arten zu verbrauchen:
//  - gekoppelt an eine Pflege-Aufgabe: jeder Eintrag (z. B. "Futter erledigt") zieht per_use ab, Löschen gibt es zurück
//  - ohne Aufgabe: geschätzter Verbrauch pro Tag (per_day), der Stand sinkt dann rechnerisch von selbst

import { inQuiet } from "../public/care.js";
import { notifyUsers } from "./push.js";

const ID_RE = /^[a-z0-9]{8,40}$/;
const nowIso = () => new Date().toISOString();
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const notFound = () => Object.assign(new Error("Vorrat nicht gefunden"), { status: 404 });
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
function num(v, min, max, what) {
  if (v === "" || v == null) return null;
  const n = Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n < min || n > max) throw bad((what || "Zahl") + " ungültig");
  return Math.round(n * 1000) / 1000;
}
const r2 = (n) => Math.round(n * 100) / 100;
const QUIET = { quiet_start: "22:00", quiet_end: "10:00" };

/** Aktueller Stand (bei Verbrauch pro Tag rechnerisch seit dem letzten Zählen). */
function current(s, nowMs) {
  const a = Number(s.amount) || 0;
  if (s.task_id || !Number(s.per_day)) return a;
  const since = Date.parse(s.amount_at || s.updated_at || s.created_at);
  return a - Number(s.per_day) * Math.max(0, (nowMs - since) / 864e5);
}

async function usage(env, nowMs) {
  const since = new Date(nowMs - 14 * 864e5).toISOString();
  const [logs, tasks] = await Promise.all([
    env.DB.prepare("SELECT task_id, COUNT(*) AS n, MIN(at) AS first FROM care_logs WHERE at >= ? GROUP BY task_id").bind(since).all(),
    env.DB.prepare("SELECT id, name, icon, times_per_day, paused, active FROM care_tasks").all(),
  ]);
  const use = {}, task = {};
  for (const r of logs.results || []) use[r.task_id] = r;
  for (const t of tasks.results || []) task[t.id] = t;
  return { use, task };
}

function shape(s, u, nowMs) {
  const cur = current(s, nowMs);
  let perDay = null;
  if (s.task_id && Number(s.per_use)) {
    const lg = u.use[s.task_id], t = u.task[s.task_id];
    const span = lg ? Math.max(1, Math.min(14, (nowMs - Date.parse(lg.first)) / 864e5)) : 0;
    let times = null;
    if (lg && span >= 3) times = lg.n / span;                                  // echter Verbrauch der letzten Tage
    else if (t && !Number(t.paused) && Number(t.times_per_day) > 0) times = Number(t.times_per_day);
    else if (lg) times = lg.n / span;
    if (times != null) perDay = times * Number(s.per_use);
  } else if (Number(s.per_day)) perDay = Number(s.per_day);
  const low = s.low_at != null && cur <= Number(s.low_at);
  const t = s.task_id ? u.task[s.task_id] : null;
  return {
    id: s.id, name: s.name, icon: s.icon, unit: s.unit || "",
    amount: r2(cur), task_id: s.task_id || null, task_name: t ? (t.icon ? t.icon + " " : "") + t.name : null,
    per_use: s.per_use, per_day: s.per_day, low_at: s.low_at,
    rate: perDay != null ? r2(perDay) : null,
    days_left: perDay > 0 ? Math.max(0, Math.round((cur / perDay) * 10) / 10) : null,
    low, empty: cur <= 0, sort: s.sort,
  };
}

export async function listStock(env, nowMs = Date.now()) {
  const [rows, u] = await Promise.all([
    env.DB.prepare("SELECT * FROM stock WHERE active=1 ORDER BY sort, created_at").all(),
    usage(env, nowMs),
  ]);
  return (rows.results || []).map((s) => shape(s, u, nowMs));
}

async function one(env, id) {
  const s = await env.DB.prepare("SELECT * FROM stock WHERE id=? AND active=1").bind(id).first();
  if (!s) throw notFound();
  return s;
}
async function shaped(env, id) {
  return shape(await one(env, id), await usage(env, Date.now()), Date.now());
}

export async function saveStock(request, env, id) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  const ex = id ? await one(env, id) : null;
  const pick = (k) => (b[k] !== undefined ? b[k] : ex ? ex[k] : undefined);
  const name = clip(pick("name"), 40);
  if (!name) throw bad("Name fehlt");
  let task_id = pick("task_id") ? String(pick("task_id")) : null;
  if (task_id) {
    if (!ID_RE.test(task_id) || !(await env.DB.prepare("SELECT id FROM care_tasks WHERE id=? AND active=1").bind(task_id).first())) throw bad("Aufgabe nicht gefunden");
  }
  const per_use = task_id ? num(pick("per_use"), 0, 1000, "Verbrauch pro Eintrag") : null;
  const per_day = task_id ? null : num(pick("per_day"), 0, 1000, "Verbrauch pro Tag");
  if (task_id && !per_use) throw bad("Wie viel verbraucht ein Eintrag?");
  const low_at = num(pick("low_at"), 0, 100000, "Warngrenze");
  const now = Date.now(), t = nowIso();
  // Stand: neu gezählt oder der bisherige (rechnerische) Stand – ab jetzt gilt der neue Verbrauch
  const amount = b.amount !== undefined && b.amount !== null && b.amount !== "" ? num(b.amount, -100000, 100000, "Stand") : ex ? r2(current(ex, now)) : 0;
  const notified = ex && Number(ex.low_notified) && !(low_at == null || amount > low_at) ? 1 : 0;
  const v = [name, clip(pick("icon"), 16), clip(pick("unit"), 20), amount, t, task_id, per_use, per_day, low_at, notified];
  if (!ex) {
    const max = await env.DB.prepare("SELECT COALESCE(MAX(sort),0) AS s FROM stock").first();
    id = newId();
    await env.DB.prepare("INSERT INTO stock (id,name,icon,unit,amount,amount_at,task_id,per_use,per_day,low_at,low_notified,sort,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)")
      .bind(id, ...v, (max.s || 0) + 1, t, t).run();
  } else {
    await env.DB.prepare("UPDATE stock SET name=?,icon=?,unit=?,amount=?,amount_at=?,task_id=?,per_use=?,per_day=?,low_at=?,low_notified=?,updated_at=? WHERE id=?")
      .bind(...v, t, id).run();
  }
  return { item: await shaped(env, id) };
}

/** Nachgekauft (+) oder Korrektur (−). */
export async function addStock(request, env, id) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  const delta = num(b.delta, -100000, 100000, "Menge");
  if (!delta) throw bad("Menge fehlt");
  const s = await one(env, id);
  const amount = r2(current(s, Date.now()) + delta);
  const notified = Number(s.low_notified) && !(s.low_at == null || amount > Number(s.low_at)) ? 1 : 0;
  await env.DB.prepare("UPDATE stock SET amount=?, amount_at=?, low_notified=?, updated_at=? WHERE id=?").bind(amount, nowIso(), notified, nowIso(), id).run();
  return { item: await shaped(env, id) };
}

export async function deleteStock(env, id) {
  await env.DB.prepare("UPDATE stock SET active=0, updated_at=? WHERE id=?").bind(nowIso(), id).run();
  return { ok: true };
}

/** Ein Pflege-Eintrag wurde angelegt (sign=1) oder gelöscht (sign=-1). */
export async function useStock(env, taskId, sign) {
  try {
    await env.DB.prepare("UPDATE stock SET amount = amount - ? * per_use, updated_at=? WHERE task_id=? AND active=1 AND per_use > 0")
      .bind(sign, nowIso(), taskId).run();
  } catch (e) { console.log("Vorrat:", e && e.message); }
}

const fmt = (n) => String(r2(n)).replace(".", ",");
/** Cron: einmal melden, wenn etwas knapp wird (nicht nachts 22–10 Uhr, dann am Morgen). */
export async function runStock(env, nowMs = Date.now()) {
  const items = await listStock(env, nowMs);
  const raw = {};
  for (const r of (await env.DB.prepare("SELECT id, low_notified FROM stock WHERE active=1").all()).results || []) raw[r.id] = Number(r.low_notified);
  let sent = 0;
  for (const s of items) {
    if (!s.low && raw[s.id]) await env.DB.prepare("UPDATE stock SET low_notified=0 WHERE id=?").bind(s.id).run();
    if (!s.low || raw[s.id] || inQuiet(QUIET, nowMs)) continue;
    const upd = await env.DB.prepare("UPDATE stock SET low_notified=1 WHERE id=? AND low_notified=0").bind(s.id).run();
    if (!upd.meta || !upd.meta.changes) continue;
    const users = ((await env.DB.prepare("SELECT id FROM users").all()).results || []).map((u) => u.id);
    const left = s.days_left != null ? " – reicht noch etwa " + (s.days_left < 1 ? "heute" : fmt(s.days_left) + (s.days_left === 1 ? " Tag" : " Tage")) : "";
    await notifyUsers(env, users, {
      title: "🛒 " + (s.icon ? s.icon + " " : "") + s.name + (s.empty ? " ist alle" : " wird knapp"),
      body: "Noch " + fmt(Math.max(0, s.amount)) + (s.unit ? " " + s.unit : "") + left + ".",
      channel: "care", tag: "stock-" + s.id, data: { type: "stock", id: s.id },
    });
    sent++;
  }
  return sent;
}
