// Catnip – Pflege (Server): Katzen, Pflege-Aufgaben, Einträge, Ampel-Meldungen, Statusleiste, Miau.
// Die Rechenregeln (fällig, Ampel, Ruhezeit) stehen in public/care.js und gelten für Server und App gleich.

import { berlin, isDue, timed, level, inQuiet, since, statusPayload, RULES } from "../public/care.js";
import { notifyUsers } from "./push.js";
import { sendFcm, fcmConfigured } from "./fcm.js";
import { parseLocal, localDay, localDateTime, nextReminder, occurrencesBetween } from "./time.js";
import { listStock, useStock, runStock } from "./stock.js";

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

// Wer welche Aufgabe wie oft erledigt hat: ein Zähler pro Person und Aufgabe (Tabelle care_counts).
// Steht nur in der Datenbank, die App zeigt ihn nirgends an. Löschen zählt wieder runter.
async function countUp(env, me, taskId) {
  try {
    await env.DB.prepare("INSERT INTO care_counts (user_id, task_id, n) VALUES (?,?,1) ON CONFLICT(user_id, task_id) DO UPDATE SET n = n + 1")
      .bind(me.id, taskId).run();
  } catch (e) { console.log("Zähler fehlgeschlagen:", e && e.message); }
}
async function countDown(env, userId, taskId) {
  if (!userId) return;
  try {
    await env.DB.prepare("UPDATE care_counts SET n = MAX(n - 1, 0) WHERE user_id=? AND task_id=?").bind(userId, taskId).run();
  } catch (e) { console.log("Zähler fehlgeschlagen:", e && e.message); }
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
  stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO care_logs (id,task_id,at,day,note,cats,created_at,updated_at)
      SELECT id, item_id, created_at, day, NULL, NULL, created_at, created_at FROM tracker_marks`));
  stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO care_counts (user_id, task_id, n)
      SELECT user_id, item_id, COUNT(*) FROM tracker_marks GROUP BY user_id, item_id`));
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
const CAT_COLS = "id, name, emoji, color, status_text, status_at, birthday, photo_id, info, status_options, auto_tick, sort";
function shapeCat(c) {
  if (!c) return c;
  const j = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
  return { ...c, info: j(c.info, {}), status_options: j(c.status_options, null), auto_tick: !!Number(c.auto_tick) };
}
async function catsList(env) {
  return ((await env.DB.prepare("SELECT " + CAT_COLS + " FROM cats WHERE active=1 ORDER BY sort, created_at").all()).results || []).map(shapeCat);
}
function shapeLog(l) {
  return {
    id: l.id, task_id: l.task_id, at: l.at, at_local: localDateTime(Date.parse(l.at)), day: l.day,
    note: l.note, cats: l.cats ? String(l.cats).split(",").filter(Boolean) : [], user_id: l.user_id || null, updated_at: l.updated_at,
  };
}
function shapeTask(t, day) {
  return {
    id: t.id, name: t.name, icon: t.icon, kind: t.kind, times_per_day: Number(t.times_per_day) || 0,
    recurrence: t.recurrence || "daily", interval_n: Number(t.interval_n) || 1, weekdays: t.weekdays || "", start_date: t.start_date,
    warn_h: t.warn_h, alarm_h: t.alarm_h, critical_h: t.critical_h, quiet_start: t.quiet_start, quiet_end: t.quiet_end,
    last_at: t.last_at, sort: t.sort, active: !!t.active, cat_id: t.cat_id || null, due: day ? isDue(t, day) : undefined,
    off_n: t.off_n == null ? null : Number(t.off_n), paused: !!Number(t.paused),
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
  const [tasks, cats, counts, stock] = await Promise.all([careTasks(env), catsList(env), todayCounts(env, berlin(nowMs).day), listStock(env, nowMs).catch(() => [])]);
  const last = {};
  for (const t of tasks) last[t.id] = t.last_at ? Date.parse(t.last_at) : 0;
  return statusPayload(tasks, last, counts, cats, nowMs, await statusExtras(env, stock, nowMs));
}

// Zusatz für Übersicht und Widget: nächster Termin (7 Tage, ohne tägliche) und Vorrat (Übersicht: nur wenn knapp)
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
async function statusExtras(env, stock, nowMs) {
  const out = [], items = [];
  try {
    const today = localDay(nowMs), to = nowMs + 7 * 864e5;
    const rows = (await env.DB.prepare("SELECT * FROM events WHERE start_at < ? AND (recurrence IS NOT NULL OR COALESCE(end_at, start_at) >= ?)")
      .bind(new Date(to).toISOString(), new Date(nowMs - 864e5).toISOString()).all()).results || [];
    let best = null;
    for (const ev of rows) {
      if (ev.recurrence === "daily") continue;
      const start = Date.parse(ev.start_at);
      const dur = ev.end_at ? Date.parse(ev.end_at) - start : 0;
      for (const occ of occurrencesBetween(start, dur, ev.recurrence, nowMs - 864e5, to, 20)) {
        const ok = ev.all_day ? localDay(occ) >= today : occ + dur >= nowMs;
        const key = localDay(occ) + (ev.all_day ? "T00:00" : localDateTime(occ).slice(10));
        if (ok && (!best || key < best.key)) best = { key, occ, ev };
      }
    }
    if (best) {
      const d = localDay(best.occ);
      const tomorrow = localDay(parseLocal(today + "T12:00") + 864e5);
      const dd = new Date(d + "T12:00:00Z");
      const label = d === today ? "Heute" : d === tomorrow ? "Morgen" : WD[dd.getUTCDay()] + " " + Number(d.slice(8)) + "." + Number(d.slice(5, 7)) + ".";
      const when = label + (best.ev.all_day ? "" : " " + localDateTime(best.occ).slice(11, 16));
      out.push("📅 " + when + " · " + best.ev.title);
      items.push({ k: "e", i: "📅", n: String(best.ev.title).slice(0, 40), v: when });
    }
  } catch (e) { console.log("Übersicht/Termin:", e && e.message); }
  for (const x of stock || []) {
    const rest = x.empty ? "leer" : x.days_left != null ? "noch ~" + x.days_left + " Tage" : "noch " + x.amount + (x.unit ? " " + x.unit : "");
    const dl = x.days_left != null ? Math.round(x.days_left) : null;
    const short = x.empty ? "leer" : dl != null ? (x.days_left < 1 ? "< 1 Tag" : "~" + dl + (dl === 1 ? " Tag" : " Tage")) : x.amount + (x.unit ? " " + x.unit : "");
    items.push({ k: "s", id: x.id, i: x.icon || "📦", n: x.name, v: short, l: x.empty ? 2 : x.low ? 1 : 0 });
    if (!x.low && !x.empty) continue;
    out.push("📦 " + (x.icon ? x.icon + " " : "") + x.name + ": " + rest);
  }
  return { lines: out, items };
}

export async function getCare(env, url) {
  const day = url.searchParams.get("day") || localDay(Date.now());
  if (!DAY_RE.test(day)) throw bad("Tag ungültig");
  await ensureCare(env);
  const [tasks, cats, logs, stock] = await Promise.all([
    careTasks(env),
    catsList(env),
    env.DB.prepare("SELECT * FROM care_logs WHERE day=? ORDER BY at").bind(day).all(),
    listStock(env).catch(() => []),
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
    stock,
    status: statusPayload(tasks, last, counts, cats, now, await statusExtras(env, stock, now)),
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

async function defaultCats(env, task) {
  if (task.cat_id) return task.cat_id;
  const rows = (await env.DB.prepare("SELECT id FROM cats WHERE active=1 AND auto_tick=1 ORDER BY sort, created_at").all()).results || [];
  return rows.map((r) => r.id).join(",") || null;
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
  // Ohne Angabe (Knopf „Erledigt“, Wochenplaner): Katze der Aufgabe bzw. alle Katzen mit „automatisch abhaken“
  const cats = Array.isArray(b.cats) ? (await validCats(env, b.cats)) || null : await defaultCats(env, task);
  const id = newId(), t = nowIso();
  await env.DB.prepare("INSERT INTO care_logs (id,task_id,at,day,note,cats,user_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(id, task.id, new Date(ms).toISOString(), day, clip(b.note, 500), cats, me.id, t, t).run();
  await countUp(env, me, task.id);
  await useStock(env, task.id, 1);
  await refreshTask(env, task.id);
  await bumpRev(env);
  after();
  return { log: shapeLog(await env.DB.prepare("SELECT * FROM care_logs WHERE id=?").bind(id).first()) };
}

export async function editLog(request, env, id, after) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  const l = await env.DB.prepare("SELECT * FROM care_logs WHERE id=?").bind(id).first();
  if (!l) throw Object.assign(new Error("Eintrag nicht gefunden"), { status: 404 });
  const ms = b.at !== undefined ? parseAt(b.at) : null;
  const at = ms != null ? new Date(ms).toISOString() : l.at;
  const cats = b.cats !== undefined ? await validCats(env, b.cats) : l.cats;
  const note = b.note !== undefined ? clip(b.note, 500) : l.note;
  await env.DB.prepare("UPDATE care_logs SET at=?, day=?, note=?, cats=?, updated_at=? WHERE id=?")
    .bind(at, localDay(Date.parse(at)), note, cats || null, nowIso(), id).run();
  await refreshTask(env, l.task_id);
  await bumpRev(env);
  after();
  return { log: shapeLog(await env.DB.prepare("SELECT * FROM care_logs WHERE id=?").bind(id).first()) };
}

export async function deleteLog(env, me, id, after) {
  const l = await env.DB.prepare("SELECT task_id, user_id FROM care_logs WHERE id=?").bind(id).first();
  if (!l) return { ok: true };
  await env.DB.prepare("DELETE FROM care_logs WHERE id=?").bind(id).run();
  // Zähler der Person, die eingetragen hat (alte Einträge ohne Person: wer löscht)
  await countDown(env, l.user_id || me.id, l.task_id);
  await useStock(env, l.task_id, -1);
  await refreshTask(env, l.task_id);
  await bumpRev(env);
  after();
  return { ok: true };
}

/** Verlauf einer Aufgabe: die letzten Einträge über alle Tage (mit Person). */
export async function taskHistory(env, taskId, url) {
  const task = await env.DB.prepare("SELECT * FROM care_tasks WHERE id=?").bind(taskId).first();
  if (!task) throw Object.assign(new Error("Aufgabe nicht gefunden"), { status: 404 });
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 40, 1), 200);
  const rows = (await env.DB.prepare("SELECT * FROM care_logs WHERE task_id=? ORDER BY at DESC LIMIT ?").bind(taskId, limit + 1).all()).results || [];
  const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM care_logs WHERE task_id=?").bind(taskId).first();
  return { task: shapeTask(task, localDay(Date.now())), logs: rows.slice(0, limit).map(shapeLog), more: rows.length > limit, total: (total && total.n) || 0 };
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
    env.DB.prepare("SELECT id, task_id, day, at FROM care_logs WHERE day BETWEEN ? AND ? ORDER BY at").bind(start, end).all(),
  ]);
  return {
    items: tasks.filter((t) => !Number(t.paused)).map((t) => ({ id: t.id, name: t.name, icon: t.icon, sort: t.sort })),
    marks: (logs.results || []).map((l) => ({ id: l.id, item_id: l.task_id, day: l.day, created_at: l.at })),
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
    cat_id: ID_RE.test(String(pick("cat_id") || "")) ? String(pick("cat_id")) : null,
    off_n: num(pick("off_n"), 0, 365),
    paused: (b.paused !== undefined ? !!b.paused : !!(ex && Number(ex.paused))) ? 1 : 0,
  };
  if (recurrence === "on_off" && o.off_n == null) o.off_n = o.interval_n;
  if (recurrence !== "on_off") o.off_n = null;
  const th = [o.warn_h, o.alarm_h, o.critical_h].filter((x) => x != null);
  for (let i = 1; i < th.length; i++) if (th[i] <= th[i - 1]) throw bad("Gelb < Rot < Schwarz bitte aufsteigend");
  if (!!o.quiet_start !== !!o.quiet_end) throw bad("Ruhezeit: Beginn und Ende angeben");
  return o;
}

export async function saveTask(request, env, id) {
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
    await env.DB.prepare(`INSERT INTO care_tasks (id,name,icon,kind,times_per_day,recurrence,interval_n,off_n,paused,weekdays,start_date,warn_h,alarm_h,critical_h,quiet_start,quiet_end,cat_id,sort,active,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`)
      .bind(id, v.name, v.icon, v.kind, v.times_per_day, v.recurrence, v.interval_n, v.off_n, v.paused, v.weekdays, v.start_date, v.warn_h, v.alarm_h, v.critical_h, v.quiet_start, v.quiet_end, v.cat_id, (max.s || 0) + 1, t, t).run();
  } else {
    await env.DB.prepare(`UPDATE care_tasks SET name=?,icon=?,kind=?,times_per_day=?,recurrence=?,interval_n=?,off_n=?,paused=?,weekdays=?,start_date=?,warn_h=?,alarm_h=?,critical_h=?,quiet_start=?,quiet_end=?,cat_id=?,updated_at=? WHERE id=?`)
      .bind(v.name, v.icon, v.kind, v.times_per_day, v.recurrence, v.interval_n, v.off_n, v.paused, v.weekdays, v.start_date, v.warn_h, v.alarm_h, v.critical_h, v.quiet_start, v.quiet_end, v.cat_id, t, id).run();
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

export async function deleteTask(env, id) {
  // Nur ausblenden – Einträge bleiben erhalten
  await env.DB.prepare("UPDATE care_tasks SET active=0, updated_at=? WHERE id=?").bind(nowIso(), id).run();
  await bumpRev(env);
  return { ok: true };
}

export async function renameTask(env, id, name) {
  name = clip(name, 40);
  if (!name) throw bad("Name fehlt");
  await env.DB.prepare("UPDATE care_tasks SET name=?, updated_at=? WHERE id=?").bind(name, nowIso(), id).run();
  await bumpRev(env);
  return { ok: true };
}

export async function quickTask(env, name) {
  name = clip(name, 40);
  if (!name) throw bad("Name fehlt");
  const max = await env.DB.prepare("SELECT COALESCE(MAX(sort),0) AS s FROM care_tasks").first();
  const id = newId(), t = nowIso();
  await env.DB.prepare(`INSERT INTO care_tasks (id,name,icon,kind,times_per_day,recurrence,interval_n,start_date,sort,active,created_at,updated_at)
    VALUES (?,?,NULL,'task',1,'daily',1,?,?,1,?,?)`).bind(id, name, localDay(Date.now()), (max.s || 0) + 1, t, t).run();
  await bumpRev(env);
  return { item: { id, name } };
}

// ---------- Katzen ----------
const INFO_KEYS = { sex: 10, neutered: 5, breed: 60, coat: 60, chip: 40, vet: 200, food: 300, notes: 2000 };
function cleanInfo(obj, old) {
  const o = { ...(old || {}) };
  for (const [k, n] of Object.entries(INFO_KEYS)) if (obj && obj[k] !== undefined) {
    const v = clip(obj[k] == null ? null : String(obj[k]), n);
    if (v) o[k] = v; else delete o[k];
  }
  return o;
}
function cleanOptions(list) {
  if (!Array.isArray(list)) return null;
  const out = [...new Set(list.map((x) => clip(x, 60)).filter(Boolean))].slice(0, 30);
  return out;
}

/** Geburtstag als jährlicher, ganztägiger Termin der Katze (wird automatisch angelegt/geändert/entfernt). */
async function syncBirthday(env, me, cat) {
  const ev = await env.DB.prepare("SELECT id FROM events WHERE cat_id=? AND kind='birthday'").bind(cat.id).first();
  if (!cat.birthday || !cat.active) {
    if (ev) await env.DB.prepare("DELETE FROM events WHERE id=?").bind(ev.id).run();
    return;
  }
  const start = new Date(parseLocal(cat.birthday)).toISOString();
  const title = "🎂 " + cat.name + " hat Geburtstag";
  const next = nextReminder({ start_at: start, all_day: 1, remind_minutes: 0, recurrence: "yearly" }, Date.now());
  const nextIso = next ? new Date(next.at).toISOString() : null;
  const t = nowIso();
  if (ev) {
    await env.DB.prepare("UPDATE events SET title=?, start_at=?, end_at=NULL, all_day=1, recurrence='yearly', remind_minutes=0, next_remind_at=?, updated_at=? WHERE id=?")
      .bind(title, start, nextIso, t, ev.id).run();
  } else {
    await env.DB.prepare(`INSERT INTO events (id,title,notes,start_at,end_at,all_day,created_by,for_user,remind_minutes,next_remind_at,recurrence,cat_id,kind,created_at,updated_at)
      VALUES (?,?,NULL,?,NULL,1,?,NULL,0,?,'yearly',?,'birthday',?,?)`).bind(newId(), title, start, me.id, nextIso, cat.id, t, t).run();
  }
}

export async function saveCat(request, env, me, id, after) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  const t = nowIso();
  let c = null;
  if (id) {
    c = await env.DB.prepare("SELECT * FROM cats WHERE id=?").bind(id).first();
    if (!c) throw Object.assign(new Error("Katze nicht gefunden"), { status: 404 });
  }
  const name = b.name !== undefined ? clip(b.name, 30) : c && c.name;
  if (!name) throw bad("Name fehlt");
  const emoji = b.emoji !== undefined ? clip(b.emoji, 16) || "🐈" : (c && c.emoji) || "🐈";
  const color = b.color !== undefined ? (/^#[0-9a-fA-F]{6}$/.test(b.color || "") ? b.color : null) : c && c.color;
  let birthday = c ? c.birthday : null;
  if (b.birthday !== undefined) {
    birthday = b.birthday ? String(b.birthday) : null;
    if (birthday && (!DAY_RE.test(birthday) || birthday > localDay(Date.now()))) throw bad("Geburtstag ungültig");
  }
  const photo = b.photo_id !== undefined ? (ID_RE.test(String(b.photo_id || "")) ? b.photo_id : null) : c && c.photo_id;
  const info = JSON.stringify(cleanInfo(b.info, c && c.info ? JSON.parse(c.info) : {}));
  const opts = b.status_options !== undefined ? JSON.stringify(cleanOptions(b.status_options)) : c && c.status_options;
  const auto = b.auto_tick !== undefined ? (b.auto_tick ? 1 : 0) : c ? Number(c.auto_tick) || 0 : 1;
  let st = c ? c.status_text : null, sat = c ? c.status_at : null;
  if (b.status_text !== undefined) { st = clip(b.status_text, 60); sat = t; }
  if (!id) {
    const max = await env.DB.prepare("SELECT COALESCE(MAX(sort),0) AS s FROM cats").first();
    id = newId();
    await env.DB.prepare("INSERT INTO cats (id,name,emoji,color,status_text,status_at,birthday,photo_id,info,status_options,auto_tick,sort,active,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?)")
      .bind(id, name, emoji, color || null, st, sat, birthday, photo || null, info, opts || null, auto, (max.s || 0) + 1, t).run();
  } else {
    await env.DB.prepare("UPDATE cats SET name=?, emoji=?, color=?, status_text=?, status_at=?, birthday=?, photo_id=?, info=?, status_options=?, auto_tick=? WHERE id=?")
      .bind(name, emoji, color || null, st, sat, birthday, photo || null, info, opts || null, auto, id).run();
  }
  if (!c || c.birthday !== birthday || c.name !== name) await syncBirthday(env, me, { id, name, birthday, active: 1 });
  await bumpRev(env);
  after();
  return { cat: shapeCat(await env.DB.prepare("SELECT " + CAT_COLS + " FROM cats WHERE id=?").bind(id).first()) };
}

export async function deleteCat(env, id, after) {
  await env.DB.prepare("UPDATE cats SET active=0 WHERE id=?").bind(id).run();
  await env.DB.prepare("DELETE FROM events WHERE cat_id=? AND kind='birthday'").bind(id).run();
  await bumpRev(env);
  after();
  return { ok: true };
}

// ---------- Gesundheit & Notizen pro Katze ----------
export const RECORD_KINDS = ["illness", "medication", "allergy", "vaccination", "vet", "weight", "note"];

export async function listCats(env) {
  await ensureCare(env);
  const [cats, recs] = await Promise.all([
    catsList(env),
    env.DB.prepare("SELECT r.* FROM cat_records r JOIN cats c ON c.id=r.cat_id WHERE c.active=1 ORDER BY COALESCE(r.start_date, r.created_at) DESC, r.created_at DESC").all(),
  ]);
  return { cats, records: recs.results || [] };
}

function recordInput(b, ex) {
  const pick = (k) => (b[k] !== undefined ? b[k] : ex ? ex[k] : undefined);
  const kind = String(pick("kind") || "note");
  if (!RECORD_KINDS.includes(kind)) throw bad("Art ungültig");
  let value = pick("value");
  value = value === "" || value == null ? null : Number(String(value).replace(",", "."));
  if (value != null && (!Number.isFinite(value) || value < 0 || value > 100)) throw bad("Wert ungültig");
  if (kind === "weight" && value == null) throw bad("Gewicht fehlt");
  const title = clip(pick("title"), 120) || (kind === "weight" ? "Gewicht" : null);
  if (!title) throw bad("Titel fehlt");
  const day = (k) => { const v = pick(k); if (!v) return null; if (!DAY_RE.test(String(v))) throw bad("Datum ungültig"); return String(v); };
  const start_date = day("start_date") || localDay(Date.now());
  const end_date = day("end_date");
  if (end_date && end_date < start_date) throw bad("Ende liegt vor dem Beginn");
  return { kind, title, value, start_date, end_date, notes: clip(pick("notes"), 2000) };
}

export async function saveRecord(request, env, catId, id) {
  const b = await request.json().catch(() => { throw bad("ungültiges JSON"); });
  let ex = null;
  if (id) {
    ex = await env.DB.prepare("SELECT * FROM cat_records WHERE id=?").bind(id).first();
    if (!ex) throw Object.assign(new Error("Eintrag nicht gefunden"), { status: 404 });
    catId = ex.cat_id;
  } else {
    const c = await env.DB.prepare("SELECT id FROM cats WHERE id=? AND active=1").bind(catId).first();
    if (!c) throw Object.assign(new Error("Katze nicht gefunden"), { status: 404 });
  }
  const v = recordInput(b, ex);
  const t = nowIso();
  if (!id) {
    id = newId();
    await env.DB.prepare("INSERT INTO cat_records (id,cat_id,kind,title,value,start_date,end_date,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .bind(id, catId, v.kind, v.title, v.value, v.start_date, v.end_date, v.notes, t, t).run();
  } else {
    await env.DB.prepare("UPDATE cat_records SET kind=?, title=?, value=?, start_date=?, end_date=?, notes=?, updated_at=? WHERE id=?")
      .bind(v.kind, v.title, v.value, v.start_date, v.end_date, v.notes, t, id).run();
  }
  await bumpRev(env);
  return { record: await env.DB.prepare("SELECT * FROM cat_records WHERE id=?").bind(id).first() };
}

export async function deleteRecord(env, id) {
  await env.DB.prepare("DELETE FROM cat_records WHERE id=?").bind(id).run();
  await bumpRev(env);
  return { ok: true };
}

// ---------- Miau ----------
export async function sendMiau(env, me, toIds) {
  return notifyUsers(env, toIds, {
    title: "🐱 Miau!",
    body: (me.avatar ? me.avatar + " " : "") + me.name + " miaut dich an",
    channel: "miau", sound: "miau", tag: "miau-" + me.id, data: { type: "miau", sender: me.id }, // "from" ist bei FCM reserviert
  });
}

// ---------- Statusleiste (stille Datennachricht an alle Android-Geräte) ----------
export async function pushStatus(env, force = false, nowMs = Date.now()) {
  if (!fcmConfigured(env)) return { sent: 0 };
  const st = await currentStatus(env, nowMs);
  const sig = [st.title, st.text, st.icon_text, st.when, st.level, st.worst, st.lines, st.widget].join("|");
  if (!force && sig === (await getState(env, "status_sig"))) return { sent: 0, same: true };
  await setState(env, "status_sig", sig);
  // An alle Android-Geräte: auch bei ausgeschalteter Statusleiste braucht das Widget die Daten (das Handy entscheidet, was es zeigt)
  const rows = (await env.DB.prepare("SELECT token FROM fcm_tokens WHERE COALESCE(platform,'android')='android'").all()).results || [];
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
  const stock = await runStock(env, nowMs).catch((e) => { console.log("Vorrat fehlgeschlagen:", e && e.message); return 0; });
  const st = await pushStatus(env, false, nowMs);
  return { alerts, stock, status: st.sent || 0 };
}
