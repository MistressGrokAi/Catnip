// Catnip – Pflege (Server): Katzen, Pflege-Aufgaben, Einträge, Ampel-Meldungen, Statusleiste, Miau.
// Die Rechenregeln (fällig, Ampel, Ruhezeit) stehen in public/care.js und gelten für Server und App gleich.

import { berlin, isDue, timed, level, inQuiet, since, statusPayload, RULES } from "../public/care.js";
import { notifyUsers } from "./push.js";
import { sendFcm, fcmConfigured } from "./fcm.js";
import { parseLocal, localDay, localDateTime } from "./time.js";

const ID_RE = /^[a-z0-9]{8,40}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const nowIso = () => new Date().toISOString();
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

function clip(s, n) {
  if (s == null) return null;
  s = String(s).replace(/\r\n/g, "\n").trim();
  return s ? (s.length > n ? s.slice(0, n) : s) : null;
}
function rand(n) {
  const a = crypto.getRandomValues(new Uint8Array(n));
  let s = "";
  for (const x of a) s += (x % 36).toString(36);
  return s;
}
const newId = () => Date.now().toString(36).padStart(9, "0") + rand(7);

async function setState(env, key, value) {
  await env.DB.prepare("INSERT INTO app_state (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
    .bind(key, value, nowIso()).run();
}
async function getState(env, key) {
  const r = await env.DB.prepare("SELECT value FROM app_state WHERE key=?").bind(key).first();
  return r ? r.value : null;
}
export const bumpRev = (env) => setState(env, "events_rev", Date.now().toString(36));

// ---------- Protokoll: wer hat was gemacht ----------
const logSnap = (l) => ({ at: localDateTime(Date.parse(l.at)), note: l.note || null, cats: l.cats || null, by: l.user_id });
async function audit(env, me, action, o = {}) {
  try {
    await env.DB.prepare("INSERT INTO care_audit (id,at,user_id,action,task_id,log_id,cat_id,detail) VALUES (?,?,?,?,?,?,?,?)")
      .bind(newId(), nowIso(), me ? me.id : "system", action, o.task_id || null, o.log_id || null, o.cat_id || null,
        o.detail ? JSON.stringify(o.detail).slice(0, 2000) : null).run();
  } catch (e) { console.log("Protokoll fehlgeschlagen:", e && e.message); }
}

/** Verlauf (neueste zuerst) */
export async function auditList(env, url) {
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 60));
  const before = url.searchParams.get("before");
  const sel = "SELECT a.*, t.name AS task_name, t.icon AS task_icon, c.name AS cat_name FROM care_audit a LEFT JOIN care_tasks t ON t.id=a.task_id LEFT JOIN cats c ON c.id=a.cat_id";
  const q = before
    ? env.DB.prepare(sel + " WHERE a.at < ? ORDER BY a.at DESC LIMIT ?").bind(before, limit)
    : env.DB.prepare(sel + " ORDER BY a.at DESC LIMIT ?").bind(limit);
  const rows = (await q.all()).results || [];
  return { entries: rows.map((r) => ({ ...r, at_local: localDateTime(Date.parse(r.at)), detail: r.detail ? JSON.parse(r.detail) : null })), more: rows.length === limit };
}

/** Wer hat wie oft was gemacht (letzte n Tage, nach Tag der Ausführung) */
export async function careStats(env, url) {
  const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days")) || 7));
  const from = localDay(Date.now() - (days - 1) * 864e5);
  const rows = (await env.DB.prepare("SELECT user_id, task_id, COUNT(*) AS n, MAX(at) AS last FROM care_logs WHERE day >= ? GROUP BY user_id, task_id").bind(from).all()).results || [];
  return { days, from, rows };
}

// ---------- Grundausstattung ----------
const FEED = { icon: "🍽️", times_per_day: 3, warn_h: 6, alarm_h: 8, critical_h: 10, quiet_start: "22:00", quiet_end: "10:00" };
const PRESETS = {
  futter: FEED,
  augen: { icon: "👁️", times_per_day: 2 },
  pilz: { icon: "🍄", times_per_day: 1 },
};

let _seeded = false;
/** Legt beim ersten Mal Futter/Katzenklo/Katze an und übernimmt die alten Strichlisten. */
export async function ensureCare(env) {
  if (_seeded) return;
  if (await getState(env, "care_v") === "1") { _seeded = true; return; }
  // Nur ein Lauf darf anlegen (Cron und App könnten gleichzeitig kommen)
  const t = nowIso(), today = localDay(Date.now());
  const claim = await env.DB.prepare("INSERT OR IGNORE INTO app_state (key,value,updated_at) VALUES ('care_v','0',?)").bind(t).run();
  if (!claim.meta || !claim.meta.changes) return;
  try { await seedCare(env, t, today); }
  catch (e) { await env.DB.prepare("DELETE FROM app_state WHERE key='care_v'").run(); throw e; }
  await setState(env, "care_v", "1");
  _seeded = true;
}

async function seedCare(env, t, today) {
  const stmts = [];
  const old = (await env.DB.prepare("SELECT id, name, sort, active, created_at FROM tracker_items ORDER BY sort, created_at").all().catch(() => ({ results: [] }))).results || [];
  let sort = 2;
  const ins = (id, name, cfg, active, order) => env.DB.prepare(`INSERT OR IGNORE INTO care_tasks
      (id,name,icon,kind,times_per_day,recurrence,interval_n,weekdays,start_date,warn_h,alarm_h,critical_h,quiet_start,quiet_end,sort,active,created_at,updated_at)
      VALUES (?,?,?,?,?,'daily',1,NULL,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, name, cfg.icon || null, cfg.kind || "task", cfg.times_per_day ?? 1, today, cfg.warn_h ?? null, cfg.alarm_h ?? null, cfg.critical_h ?? null,
      cfg.quiet_start || null, cfg.quiet_end || null, order ?? (cfg === FEED ? 0 : sort++), active ? 1 : 0, t, t);
  let haveFeed = false;
  for (const it of old) {
    const cfg = PRESETS[String(it.name).toLowerCase()] || { icon: "✅", times_per_day: 1 };
    if (cfg === FEED) haveFeed = true;
    stmts.push(ins(it.id, it.name, cfg, it.active));
  }
  if (!haveFeed) stmts.unshift(ins(newId() + "f", "Futter", FEED, 1));
  stmts.push(ins(newId() + "k", "Katzenklo", { icon: "🧹", kind: "litter", times_per_day: 0, warn_h: 24, alarm_h: 36, critical_h: 48, quiet_start: "22:00", quiet_end: "10:00" }, 1, 1));
  // Alte Striche als Einträge übernehmen (heute: echte Uhrzeit, sonst 12:00 an dem Tag)
  stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO care_logs (id,task_id,at,day,user_id,note,cats,created_at,updated_at)
      SELECT id, item_id, created_at, day, user_id, NULL, NULL, created_at, created_at FROM tracker_marks`));
  const cats = await env.DB.prepare("SELECT COUNT(*) AS n FROM cats").first();
  if (!cats || !cats.n) stmts.push(env.DB.prepare("INSERT INTO cats (id,name,emoji,color,sort,active,created_at) VALUES (?,?,?,?,0,1,?)").bind(newId() + "c", "Feline", "🐈", "#e8913a", t));
  await env.DB.batch(stmts);
  // Zeitpunkte der übernommenen Striche, die nicht am selben Tag angelegt wurden, auf 12:00 jenes Tages setzen
  const logs = (await env.DB.prepare("SELECT id, at, day FROM care_logs").all()).results || [];
  const fix = logs.filter((l) => localDay(Date.parse(l.at)) !== l.day)
    .map((l) => env.DB.prepare("UPDATE care_logs SET at=? WHERE id=?").bind(new Date(parseLocal(l.day + "T12:00")).toISOString(), l.id));
  if (fix.length) await env.DB.batch(fix);
  await env.DB.prepare("UPDATE care_tasks SET last_at=(SELECT MAX(at) FROM care_logs WHERE task_id=care_tasks.id)").run();
  // Aktuelle Ampelstufe still übernehmen, damit nach dem Anlegen keine Meldung kommt
  const now = Date.now();
  const rows = (await env.DB.prepare("SELECT * FROM care_tasks").all()).results || [];
  const lv = rows.filter(timed).map((r) => env.DB.prepare("UPDATE care_tasks SET alert_level=? WHERE id=?").bind(level(r, r.last_at ? Date.parse(r.last_at) : 0, now), r.id));
  if (lv.length) await env.DB.batch(lv);
}

// ---------- Lesen ----------
export async function careTasks(env, all = false) {
  await ensureCare(env);
  return (await env.DB.prepare("SELECT * FROM care_tasks" + (all ? "" : " WHERE active=1") + " ORDER BY sort, created_at").all()).results || [];
}
async function catsList(env) {
  return (await env.DB.prepare("SELECT id, name, emoji, color, status_text, status_by, status_at, sort FROM cats WHERE active=1 ORDER BY sort, created_at").all()).results || [];
}
function shapeLog(l) {
  return {
    id: l.id, task_id: l.task_id, at: l.at, at_local: localDateTime(Date.parse(l.at)), day: l.day,
    user_id: l.user_id, updated_by: l.updated_by || null, note: l.note, cats: l.cats ? String(l.cats).split(",").filter(Boolean) : [], updated_at: l.updated_at,
  };
}
function shapeTask(t, day) {
  return {
    id: t.id, name: t.name, icon: t.icon, kind: t.kind, times_per_day: Number(t.times_per_day) || 0,
    recurrence: t.recurrence || "daily", interval_n: Number(t.interval_n) || 1, weekdays: t.weekdays || "", start_date: t.start_date,
    warn_h: t.warn_h, alarm_h: t.alarm_h, critical_h: t.critical_h, quiet_start: t.quiet_start, quiet_end: t.quiet_end,
    last_at: t.last_at, sort: t.sort, active: !!t.active, due: day ? isDue(t, day) : undefined,
  };
}

async function todayCounts(env, day) {
  const rows = (await env.DB.prepare("SELECT task_id, COUNT(*) AS n FROM care_logs WHERE day=? GROUP BY task_id").bind(day).all()).results || [];
  const o = {};
  for (const r of rows) o[r.task_id] = r.n;
  return o;
}

/** Aktueller Inhalt der Statusleiste (für App und Cron). */
export async function currentStatus(env, nowMs = Date.now()) {
  await ensureCare(env);
  const [tasks, cats, counts] = await Promise.all([careTasks(env), catsList(env), todayCounts(env, berlin(nowMs).day)]);
  const last = {};
  for (const t of tasks) last[t.id] = t.last_at ? Date.parse(t.last_at) : 0;
  return statusPayload(tasks, last, counts, cats, nowMs);
}

export async function getCare(env, url) {
  const day = url.searchParams.get("day") || localDay(Date.now());
  if (!DAY_RE.test(day)) throw bad("Tag ungültig");
  await ensureCare(env);
  const [tasks, cats, logs] = await Promise.all([
    careTasks(env),
    catsList(env),
    env.DB.prepare("SELECT * FROM care_logs WHERE day=? ORDER BY at").bind(day).all(),
  ]);
  const now = Date.now();
  const counts = await todayCounts(env, berlin(now).day);
  const last = {};
  for (const t of tasks) last[t.id] = t.last_at ? Date.parse(t.last_at) : 0;
  return {
    day, now: new Date(now).toISOString(),
    tasks: tasks.map((t) => shapeTask(t, day)),
    logs: (logs.results || []).map(shapeLog),
    cats,
    status: statusPayload(tasks, last, counts, cats, now),
  };
}

// ---------- Einträge ----------
async function refreshTask(env, taskId) {
  // letzter Zeitpunkt neu berechnen; Ampel-Merker auf den jetzigen Stand setzen (Besserung sofort, Verschlechterung meldet der Cron)
  await env.DB.prepare("UPDATE care_tasks SET last_at=(SELECT MAX(at) FROM care_logs WHERE task_id=?), updated_at=? WHERE id=?").bind(taskId, nowIso(), taskId).run();
  const t = await env.DB.prepare("SELECT * FROM care_tasks WHERE id=?").bind(taskId).first();
  if (t && timed(t)) {
    const lv = level(t, t.last_at ? Date.parse(t.last_at) : 0, Date.now());
    if (lv < Number(t.alert_level || 0)) await env.DB.prepare("UPDATE care_tasks SET alert_level=? WHERE id=?").bind(lv, taskId).run();
  }
}

async function validCats(env, list) {
  if (!Array.isArray(list)) return null;
  const ids = list.map(String).filter((x) => ID_RE.test(x));
  if (!ids.length) return "";
  const have = new Set(((await env.DB.prepare("SELECT id FROM cats").all()).results || []).map((r) => r.id));
  return [...new Set(ids.filter((x) => have.has(x)))].join(",");
}

function parseAt(v) {
  if (v == null || v === "") return null;
  const ms = parseLocal(String(v));
  if (ms == null) throw bad("Zeit ungültig");
  if (ms > Date.now() + 5 * 60000) throw bad("Die Zeit liegt in der Zukunft");
  return ms;
}

export async function addLog(request, env, me, after) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  const task = ID_RE.test(String(b.task_id || "")) && await env.DB.prepare("SELECT * FROM care_tasks WHERE id=?").bind(b.task_id).first();
  if (!task) throw bad("Aufgabe nicht gefunden");
  let ms = parseAt(b.at);
  if (ms == null && b.day) {
    if (!DAY_RE.test(b.day)) throw bad("Tag ungültig");
    // Strich für einen anderen Tag (Wochenplaner): heute = jetzt, früher = 12:00
    if (b.day === localDay(Date.now())) ms = Date.now();
    else if (b.day > localDay(Date.now())) throw bad("Der Tag liegt in der Zukunft");
    else ms = parseLocal(b.day + "T12:00");
  }
  if (ms == null) ms = Date.now();
  const day = localDay(ms);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM care_logs WHERE day=? AND task_id=?").bind(day, task.id).first();
  if (n && n.n >= 30) throw bad("Genug Einträge für diesen Tag 🙂");
  const cats = (await validCats(env, b.cats)) || null;
  const id = newId(), t = nowIso();
  await env.DB.prepare("INSERT INTO care_logs (id,task_id,at,day,user_id,note,cats,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(id, task.id, new Date(ms).toISOString(), day, me.id, clip(b.note, 500), cats, t, t).run();
  await audit(env, me, "log_add", { task_id: task.id, log_id: id, detail: logSnap({ at: new Date(ms).toISOString(), note: clip(b.note, 500), cats, user_id: me.id }) });
  await refreshTask(env, task.id);
  await bumpRev(env);
  after();
  return { log: shapeLog(await env.DB.prepare("SELECT * FROM care_logs WHERE id=?").bind(id).first()) };
}

export async function editLog(request, env, me, id, after) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  const l = await env.DB.prepare("SELECT * FROM care_logs WHERE id=?").bind(id).first();
  if (!l) throw Object.assign(new Error("Eintrag nicht gefunden"), { status: 404 });
  const ms = b.at !== undefined ? parseAt(b.at) : null;
  const at = ms != null ? new Date(ms).toISOString() : l.at;
  const cats = b.cats !== undefined ? await validCats(env, b.cats) : l.cats;
  const note = b.note !== undefined ? clip(b.note, 500) : l.note;
  await env.DB.prepare("UPDATE care_logs SET at=?, day=?, note=?, cats=?, updated_at=?, updated_by=? WHERE id=?")
    .bind(at, localDay(Date.parse(at)), note, cats || null, nowIso(), me.id, id).run();
  // Nur geänderte Felder protokollieren
  const before = logSnap(l), after_ = logSnap({ at, note, cats: cats || null, user_id: l.user_id });
  const diff = {};
  for (const k of ["at", "note", "cats"]) if (before[k] !== after_[k]) diff[k] = [before[k], after_[k]];
  if (Object.keys(diff).length) await audit(env, me, "log_edit", { task_id: l.task_id, log_id: id, detail: { by: l.user_id, changed: diff } });
  await refreshTask(env, l.task_id);
  await bumpRev(env);
  after();
  return { log: shapeLog(await env.DB.prepare("SELECT * FROM care_logs WHERE id=?").bind(id).first()) };
}

export async function deleteLog(env, me, id, after) {
  const l = await env.DB.prepare("SELECT * FROM care_logs WHERE id=?").bind(id).first();
  if (!l) return { ok: true };
  // Der gelöschte Eintrag bleibt im Protokoll erhalten (wer ihn gemacht hat und wer ihn gelöscht hat)
  await audit(env, me, "log_delete", { task_id: l.task_id, log_id: id, detail: logSnap(l) });
  await env.DB.prepare("DELETE FROM care_logs WHERE id=?").bind(id).run();
  await refreshTask(env, l.task_id);
  await bumpRev(env);
  after();
  return { ok: true };
}

/** Letzten Eintrag eines Tages entfernen (Minus im Wochenplaner). */
export async function removeLastLog(env, me, taskId, day, after) {
  if (!DAY_RE.test(String(day || ""))) throw bad("Tag fehlt");
  const last = await env.DB.prepare("SELECT id FROM care_logs WHERE day=? AND task_id=? ORDER BY at DESC LIMIT 1").bind(day, String(taskId || "")).first();
  if (!last) return { ok: true, removed: 0 };
  await deleteLog(env, me, last.id, after);
  return { ok: true, removed: 1 };
}

/** Wochenansicht: Aufgaben als Zeilen, Einträge als Striche. */
export async function weekCare(env, start, end) {
  const [tasks, logs] = await Promise.all([
    careTasks(env),
    env.DB.prepare("SELECT id, task_id, day, user_id, at, created_at FROM care_logs WHERE day BETWEEN ? AND ? ORDER BY at").bind(start, end).all(),
  ]);
  return {
    items: tasks.map((t) => ({ id: t.id, name: t.name, icon: t.icon, sort: t.sort })),
    marks: (logs.results || []).map((l) => ({ id: l.id, item_id: l.task_id, day: l.day, user_id: l.user_id, created_at: l.at })),
  };
}

// ---------- Aufgaben verwalten ----------
function num(v, min, max) {
  if (v === "" || v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw bad("Zahl ungültig");
  return n;
}
function taskInput(b, ex) {
  const pick = (k) => (b[k] !== undefined ? b[k] : ex ? ex[k] : undefined);
  const name = clip(pick("name"), 40);
  if (!name) throw bad("Name fehlt");
  const kind = pick("kind") === "litter" ? "litter" : "task";
  const recurrence = String(pick("recurrence") || "daily");
  if (!RULES[recurrence]) throw bad("Regel ungültig");
  const wd = String(pick("weekdays") || "").split(",").map(Number).filter((x) => x >= 1 && x <= 7);
  const start = String(pick("start_date") || localDay(Date.now()));
  if (!DAY_RE.test(start)) throw bad("Startdatum ungültig");
  const hm = (k) => { const v = pick(k); if (!v) return null; if (!HM_RE.test(String(v))) throw bad("Uhrzeit ungültig"); return String(v); };
  const o = {
    name, icon: clip(pick("icon"), 16), kind,
    times_per_day: num(pick("times_per_day"), 0, 24) ?? (kind === "litter" ? 0 : 1),
    recurrence, interval_n: num(pick("interval_n"), 1, 365) || 1,
    weekdays: [...new Set(wd)].sort().join(",") || null, start_date: start,
    warn_h: num(pick("warn_h"), 0.25, 2000), alarm_h: num(pick("alarm_h"), 0.25, 2000), critical_h: num(pick("critical_h"), 0.25, 2000),
    quiet_start: hm("quiet_start"), quiet_end: hm("quiet_end"),
  };
  const th = [o.warn_h, o.alarm_h, o.critical_h].filter((x) => x != null);
  for (let i = 1; i < th.length; i++) if (th[i] <= th[i - 1]) throw bad("Gelb < Rot < Schwarz bitte aufsteigend");
  if (!!o.quiet_start !== !!o.quiet_end) throw bad("Ruhezeit: Beginn und Ende angeben");
  return o;
}

export async function saveTask(request, env, me, id) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  let ex = null;
  if (id) {
    ex = await env.DB.prepare("SELECT * FROM care_tasks WHERE id=?").bind(id).first();
    if (!ex) throw Object.assign(new Error("Aufgabe nicht gefunden"), { status: 404 });
  }
  const v = taskInput(b, ex);
  const t = nowIso();
  if (!id) {
    const max = await env.DB.prepare("SELECT COALESCE(MAX(sort),0) AS s FROM care_tasks").first();
    id = newId();
    await env.DB.prepare(`INSERT INTO care_tasks (id,name,icon,kind,times_per_day,recurrence,interval_n,weekdays,start_date,warn_h,alarm_h,critical_h,quiet_start,quiet_end,sort,active,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`)
      .bind(id, v.name, v.icon, v.kind, v.times_per_day, v.recurrence, v.interval_n, v.weekdays, v.start_date, v.warn_h, v.alarm_h, v.critical_h, v.quiet_start, v.quiet_end, (max.s || 0) + 1, t, t).run();
    await audit(env, me, "task_add", { task_id: id, detail: v });
  } else {
    const diff = {};
    for (const k of Object.keys(v)) if (String(v[k] ?? "") !== String(ex[k] ?? "")) diff[k] = [ex[k] ?? null, v[k] ?? null];
    if (Object.keys(diff).length) await audit(env, me, "task_edit", { task_id: id, detail: { name: v.name, changed: diff } });
    await env.DB.prepare(`UPDATE care_tasks SET name=?,icon=?,kind=?,times_per_day=?,recurrence=?,interval_n=?,weekdays=?,start_date=?,warn_h=?,alarm_h=?,critical_h=?,quiet_start=?,quiet_end=?,updated_at=? WHERE id=?`)
      .bind(v.name, v.icon, v.kind, v.times_per_day, v.recurrence, v.interval_n, v.weekdays, v.start_date, v.warn_h, v.alarm_h, v.critical_h, v.quiet_start, v.quiet_end, t, id).run();
    if (b.sort !== undefined) await env.DB.prepare("UPDATE care_tasks SET sort=? WHERE id=?").bind(Number(b.sort) || 0, id).run();
    await refreshTask(env, id);
    // Neue Schwellen: aktuelle Stufe still übernehmen, damit keine Meldung "nachgeholt" wird
    const nt = await env.DB.prepare("SELECT * FROM care_tasks WHERE id=?").bind(id).first();
    if (timed(nt)) await env.DB.prepare("UPDATE care_tasks SET alert_level=? WHERE id=?").bind(level(nt, nt.last_at ? Date.parse(nt.last_at) : 0, Date.now()), id).run();
  }
  if (!ex) {
    const nt = await env.DB.prepare("SELECT * FROM care_tasks WHERE id=?").bind(id).first();
    if (timed(nt)) await env.DB.prepare("UPDATE care_tasks SET alert_level=? WHERE id=?").bind(level(nt, 0, Date.now()), id).run();
  }
  await bumpRev(env);
  return { task: shapeTask(await env.DB.prepare("SELECT * FROM care_tasks WHERE id=?").bind(id).first(), localDay(Date.now())) };
}

export async function deleteTask(env, me, id) {
  // Nur ausblenden – Einträge bleiben erhalten
  const ex = await env.DB.prepare("SELECT name FROM care_tasks WHERE id=?").bind(id).first();
  if (ex) await audit(env, me, "task_delete", { task_id: id, detail: { name: ex.name } });
  await env.DB.prepare("UPDATE care_tasks SET active=0, updated_at=? WHERE id=?").bind(nowIso(), id).run();
  await bumpRev(env);
  return { ok: true };
}

export async function renameTask(env, me, id, name) {
  name = clip(name, 40);
  if (!name) throw bad("Name fehlt");
  const ex = await env.DB.prepare("SELECT name FROM care_tasks WHERE id=?").bind(id).first();
  if (ex && ex.name !== name) await audit(env, me, "task_edit", { task_id: id, detail: { name, changed: { name: [ex.name, name] } } });
  await env.DB.prepare("UPDATE care_tasks SET name=?, updated_at=? WHERE id=?").bind(name, nowIso(), id).run();
  await bumpRev(env);
  return { ok: true };
}

export async function quickTask(env, me, name) {
  name = clip(name, 40);
  if (!name) throw bad("Name fehlt");
  const max = await env.DB.prepare("SELECT COALESCE(MAX(sort),0) AS s FROM care_tasks").first();
  const id = newId(), t = nowIso();
  await env.DB.prepare(`INSERT INTO care_tasks (id,name,icon,kind,times_per_day,recurrence,interval_n,start_date,sort,active,created_at,updated_at)
    VALUES (?,?,NULL,'task',1,'daily',1,?,?,1,?,?)`).bind(id, name, localDay(Date.now()), (max.s || 0) + 1, t, t).run();
  await audit(env, me, "task_add", { task_id: id, detail: { name } });
  await bumpRev(env);
  return { item: { id, name } };
}

// ---------- Katzen ----------
export async function saveCat(request, env, me, id, after) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  const t = nowIso();
  if (!id) {
    const name = clip(b.name, 30);
    if (!name) throw bad("Name fehlt");
    const max = await env.DB.prepare("SELECT COALESCE(MAX(sort),0) AS s FROM cats").first();
    id = newId();
    await env.DB.prepare("INSERT INTO cats (id,name,emoji,color,sort,active,created_at) VALUES (?,?,?,?,?,1,?)")
      .bind(id, name, clip(b.emoji, 16) || "🐈", /^#[0-9a-fA-F]{6}$/.test(b.color || "") ? b.color : null, (max.s || 0) + 1, t).run();
    await audit(env, me, "cat_add", { cat_id: id, detail: { name } });
  } else {
    const c = await env.DB.prepare("SELECT * FROM cats WHERE id=?").bind(id).first();
    if (!c) throw Object.assign(new Error("Katze nicht gefunden"), { status: 404 });
    const name = b.name !== undefined ? clip(b.name, 30) : c.name;
    if (!name) throw bad("Name fehlt");
    const emoji = b.emoji !== undefined ? clip(b.emoji, 16) || "🐈" : c.emoji;
    const color = b.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(b.color || "") ? b.color : c.color;
    let st = c.status_text, sby = c.status_by, sat = c.status_at;
    if (b.status_text !== undefined) { st = clip(b.status_text, 60); sby = me.id; sat = t; }
    await env.DB.prepare("UPDATE cats SET name=?, emoji=?, color=?, status_text=?, status_by=?, status_at=? WHERE id=?")
      .bind(name, emoji, color, st, sby, sat, id).run();
    if (b.status_text !== undefined) await audit(env, me, "cat_status", { cat_id: id, detail: { name, status: [c.status_text || null, st || null] } });
    if (name !== c.name || emoji !== c.emoji) await audit(env, me, "cat_edit", { cat_id: id, detail: { name: [c.name, name], emoji: [c.emoji, emoji] } });
  }
  await bumpRev(env);
  after();
  return { cat: await env.DB.prepare("SELECT id, name, emoji, color, status_text, status_by, status_at, sort FROM cats WHERE id=?").bind(id).first() };
}

export async function deleteCat(env, me, id, after) {
  const c = await env.DB.prepare("SELECT name FROM cats WHERE id=?").bind(id).first();
  if (c) await audit(env, me, "cat_delete", { cat_id: id, detail: { name: c.name } });
  await env.DB.prepare("UPDATE cats SET active=0 WHERE id=?").bind(id).run();
  await bumpRev(env);
  after();
  return { ok: true };
}

// ---------- Miau ----------
export async function sendMiau(env, me, toIds) {
  return notifyUsers(env, toIds, {
    title: "🐱 Miau!",
    body: (me.avatar ? me.avatar + " " : "") + me.name + " miaut dich an",
    channel: "miau", sound: "miau", tag: "miau-" + me.id, data: { type: "miau", from: me.id },
  });
}

// ---------- Statusleiste (stille Datennachricht an alle Android-Geräte) ----------
export async function pushStatus(env, force = false, nowMs = Date.now()) {
  if (!fcmConfigured(env)) return { sent: 0 };
  const st = await currentStatus(env, nowMs);
  const sig = [st.title, st.text, st.icon_text, st.when, st.level, st.worst].join("|");
  if (!force && sig === (await getState(env, "status_sig"))) return { sent: 0, same: true };
  await setState(env, "status_sig", sig);
  const rows = (await env.DB.prepare("SELECT token FROM fcm_tokens WHERE COALESCE(status,1)=1").all()).results || [];
  let sent = 0;
  await Promise.all(rows.map(async (r) => {
    try {
      const res = await sendFcm(env, r.token, { dataOnly: true, priority: "HIGH", ttl: "3600s", data: { type: "status", ...st } });
      if (res.status >= 200 && res.status < 300) sent++;
      else if (res.gone) await env.DB.prepare("DELETE FROM fcm_tokens WHERE token=?").bind(r.token).run();
    } catch {}
  }));
  return { sent };
}

// ---------- Cron: Ampel-Meldungen ----------
const LV_TXT = ["", "🟡", "🔴", "⚫"];
export async function runCare(env, nowMs = Date.now()) {
  const tasks = await careTasks(env);
  const users = (await env.DB.prepare("SELECT id FROM users").all()).results || [];
  let alerts = 0;
  for (const t of tasks) {
    if (!timed(t)) continue;
    const la = t.last_at ? Date.parse(t.last_at) : 0;
    const lv = level(t, la, nowMs);
    const prev = Number(t.alert_level || 0);
    if (lv === prev) continue;
    // Zuerst merken (verhindert doppelte Meldungen bei überlappenden Läufen)
    const upd = await env.DB.prepare("UPDATE care_tasks SET alert_level=? WHERE id=? AND COALESCE(alert_level,0)=?").bind(lv, t.id, prev).run();
    if (!upd.meta || !upd.meta.changes) continue;
    // Schlechter geworden und nicht in der Ruhezeit -> melden. In der Ruhezeit nur merken (nie nachholen).
    if (lv > prev && lv > 0 && !inQuiet(t, nowMs)) {
      const what = t.kind === "litter" ? "sauber gemacht" : "erledigt";
      await notifyUsers(env, users.map((u) => u.id), {
        title: LV_TXT[lv] + " " + (t.icon ? t.icon + " " : "") + t.name,
        body: la ? "Seit " + since(la, nowMs) + " nicht mehr " + what + "." : "Noch nie " + what + ".",
        channel: "care", tag: "care-" + t.id, data: { type: "care", id: t.id, level: String(lv) },
      });
      alerts++;
    }
  }
  const st = await pushStatus(env, false, nowMs);
  return { alerts, status: st.sent || 0 };
}
