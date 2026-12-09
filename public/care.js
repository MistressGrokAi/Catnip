// Catnip – Pflege-Logik (gemeinsam für Server und App, damit beide dasselbe rechnen).
// Fällig-Regeln, Ampel (gelb/rot/schwarz), Ruhezeit, Katzenklo-Zustand, Text für die Statusleiste.

const TZ = "Europe/Berlin";
const _f = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

/** Ortszeit (Berlin) eines Zeitpunkts: { day: 'YYYY-MM-DD', h, mi } */
export function berlin(ms) {
  const p = {};
  for (const x of _f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { day: p.year + "-" + p.month + "-" + p.day, h: Number(p.hour) % 24, mi: Number(p.minute) };
}

const dayNum = (k) => Math.round(Date.parse(k + "T00:00:00Z") / 864e5);
const weekday = (k) => ((new Date(k + "T00:00:00Z").getUTCDay() + 6) % 7) + 1; // Mo=1 … So=7

export const RULES = {
  daily: "Täglich",
  weekly: "Wöchentlich",
  biweekly: "Alle 2 Wochen",
  monthly: "Monatlich",
  every_n_days: "Alle n Tage",
  on_off: "Im Wechsel an/aus",
};
export const LEVEL_EMOJI = ["🟢", "🟡", "🔴", "⚫"];
export const LEVEL_NAME = ["gut", "gelb", "rot", "schwarz"];

/** Ist die Aufgabe an diesem Tag fällig? */
export function isDue(t, k) {
  if (Number(t.paused)) return false;
  const start = t.start_date || k;
  if (k < start) return false;
  const days = String(t.weekdays || "").split(",").map(Number).filter(Boolean);
  const wds = days.length ? days : [weekday(start)];
  switch (t.recurrence || "daily") {
    case "daily": return true;
    case "every_n_days": return (dayNum(k) - dayNum(start)) % Math.max(1, Number(t.interval_n) || 1) === 0;
    case "on_off": return onOffPhase(t, k).on;
    case "weekly": return wds.includes(weekday(k));
    case "biweekly": {
      const mon = (x) => dayNum(x) - (weekday(x) - 1);
      return wds.includes(weekday(k)) && Math.floor((mon(k) - mon(start)) / 7) % 2 === 0;
    }
    case "monthly": {
      const want = Number(start.slice(8, 10));
      const y = Number(k.slice(0, 4)), m = Number(k.slice(5, 7));
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return Number(k.slice(8, 10)) === Math.min(want, last);
    }
    default: return true;
  }
}

/**
 * Wechsel-Regel ("7 Tage an, 7 Tage aus" ab start_date): Phase an Tag k.
 * { on: läuft gerade?, until: letzter Tag der laufenden Phase, next: erster Tag der nächsten "an"-Phase }
 */
export function onOffPhase(t, k) {
  const start = t.start_date || k;
  const on = Math.max(1, Number(t.interval_n) || 1);
  const off = Math.max(0, t.off_n == null || t.off_n === "" ? on : Number(t.off_n) || 0);
  const d = dayNum(k) - dayNum(start);
  if (d < 0) return { on: false, until: null, next: start };
  const pos = d % (on + off);
  const key = (n) => new Date((dayNum(k) + n) * 864e5).toISOString().slice(0, 10);
  return pos < on ? { on: true, until: key(on - 1 - pos), next: key(on + off - pos) } : { on: false, until: null, next: key(on + off - pos) };
}

/** Hat die Aufgabe eine Ampel (Stunden seit dem letzten Erledigen)? Pausierte Aufgaben nie. */
export const timed = (t) => !Number(t.paused) && !!(Number(t.warn_h) || Number(t.alarm_h) || Number(t.critical_h));

/** Ampelstufe 0–3 nach Stunden seit lastAt (null = noch nie erledigt -> schwarz). */
export function level(t, lastAtMs, nowMs) {
  if (!timed(t)) return null;
  const h = lastAtMs ? (nowMs - lastAtMs) / 3.6e6 : Infinity;
  if (Number(t.critical_h) && h >= Number(t.critical_h)) return 3;
  if (Number(t.alarm_h) && h >= Number(t.alarm_h)) return 2;
  if (Number(t.warn_h) && h >= Number(t.warn_h)) return 1;
  return 0;
}

/** Ruhezeit (z. B. 22:00–10:00): Status darf schlechter werden, löst aber nichts aus. */
export function inQuiet(t, nowMs) {
  const qs = t.quiet_start, qe = t.quiet_end;
  if (!qs || !qe) return false;
  const { h, mi } = berlin(nowMs);
  const cur = h * 60 + mi;
  const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const a = toMin(qs), b = toMin(qe);
  return a <= b ? cur >= a && cur < b : cur >= a || cur < b;
}

/** Katzenklo: Zustand in Prozent (100 = frisch gereinigt, 0 = Schwarz-Grenze erreicht). */
export function freshness(t, lastAtMs, nowMs) {
  const end = Number(t.critical_h) || Number(t.alarm_h) || Number(t.warn_h) || 24;
  if (!lastAtMs) return 0;
  return Math.max(0, Math.min(100, Math.round(100 * (1 - (nowMs - lastAtMs) / 3.6e6 / end))));
}

/** "3 Std. 12 Min." */
export function since(lastAtMs, nowMs) {
  if (!lastAtMs) return "noch nie";
  const m = Math.max(0, Math.floor((nowMs - lastAtMs) / 60000));
  if (m < 1) return "gerade eben";
  if (m < 60) return m + " Min.";
  const h = Math.floor(m / 60);
  if (h < 48) return h + " Std." + (m % 60 && h < 10 ? " " + (m % 60) + " Min." : "");
  return Math.floor(h / 24) + " Tagen";
}

const p2 = (n) => String(n).padStart(2, "0");
/** "08:12", "gestern 21:40" oder "3.12. 18:00" */
export function clock(ms, nowMs) {
  const a = berlin(ms), t = berlin(nowMs);
  const hm = p2(a.h) + ":" + p2(a.mi);
  if (a.day === t.day) return hm;
  if (dayNum(t.day) - dayNum(a.day) === 1) return "gestern " + hm;
  return Number(a.day.slice(8)) + "." + Number(a.day.slice(5, 7)) + ". " + hm;
}

/**
 * Inhalt der dauerhaften Statusleisten-Benachrichtigung.
 * tasks: aktive Aufgaben (sortiert), last: {task_id: lastAtMs}, counts: {task_id: Anzahl heute}, cats: [{name, emoji, status_text}]
 */
export function statusPayload(tasks, last, counts, cats, nowMs, extra = {}) {
  const ex = Array.isArray(extra) ? { lines: extra, items: [] } : extra || {};
  const today = berlin(nowMs).day;
  const tt = tasks.filter((t) => timed(t));
  const primary = tt.find((t) => t.kind !== "litter") || tt[0] || null;
  const parts = [];
  // Ausgeklappte Übersicht (auch auf dem Sperrbildschirm): eine Zeile pro Aufgabe, Katzen, Termin, Vorrat
  const lines = [];
  let worst = 0;
  for (const t of tt) {
    const lv = level(t, last[t.id], nowMs);
    const la = last[t.id] || 0;
    const ico = t.icon ? t.icon + " " : "";
    worst = Math.max(worst, lv || 0);
    if (t.kind === "litter") lines.push(LEVEL_EMOJI[lv] + " " + (t.icon || "🚽") + " " + t.name + " · " + freshness(t, la, nowMs) + " % frisch");
    else {
      const n = isDue(t, today) && Number(t.times_per_day) > 0 ? (counts[t.id] || 0) + "/" + t.times_per_day + " · " : "";
      lines.push(LEVEL_EMOJI[lv] + " " + ico + t.name + " · " + n + (la ? clock(la, nowMs) : "noch nie"));
    }
    if (t === primary) continue;
    if (t.kind === "litter") parts.push((t.icon || "🚽") + " " + t.name + " " + freshness(t, la, nowMs) + "% " + LEVEL_EMOJI[lv]);
    else parts.push((t.icon || "") + " " + t.name + " " + LEVEL_EMOJI[lv]);
  }
  for (const t of tasks) {
    if (timed(t) || !isDue(t, today) || !(Number(t.times_per_day) > 0)) continue;
    const n = counts[t.id] || 0, want = Number(t.times_per_day);
    parts.push((t.icon || "") + " " + t.name + " " + n + "/" + want);
    lines.push((n >= want ? "✅" : "⬜") + " " + (t.icon ? t.icon + " " : "") + t.name + " · " + n + "/" + want);
  }
  const catText = cats.filter((c) => c.status_text).map((c) => (c.emoji || "🐈") + " " + c.name + ": " + c.status_text);
  lines.push(...catText, ...(ex.lines || []));
  let title = "Catnip", iconText = "🐾", when = 0, lv = 0;
  if (primary) {
    const la = last[primary.id] || 0;
    lv = level(primary, la, nowMs);
    const h = la ? Math.floor((nowMs - la) / 3.6e6) : null;
    iconText = h == null ? "–" : h > 99 ? "!" : h + "h";
    when = la;
    const due = isDue(primary, today) && Number(primary.times_per_day) > 0 ? " · " + (counts[primary.id] || 0) + "/" + primary.times_per_day + " heute" : "";
    // Keine Minuten-Angabe im Titel (sonst müsste jede Minute neu gesendet werden) – die Uhr in der Benachrichtigung zählt selbst
    title = LEVEL_EMOJI[lv] + " " + (primary.icon ? primary.icon + " " : "") + primary.name + " · " + (la ? "zuletzt " + clock(la, nowMs) : "noch nie") + due;
  }
  return {
    title,
    text: parts.concat(catText).join(" · ") || "Alles im Blick 🐾",
    icon_text: iconText,
    when: String(when || 0),
    level: String(lv || 0),
    worst: String(worst),
    lines: lines.join("\n"),
    widget: JSON.stringify({ items: widgetItems(tasks, last, counts, cats, nowMs).concat(ex.items || []) }),
  };
}

/**
 * Daten fürs Android-Widget: alle (nicht pausierten) Aufgaben und alle Katzen mit fertigem Text.
 * Welche davon das Widget zeigt, stellt jede Person auf ihrem Handy ein (Schlüssel k:id).
 * l = Punkt: 0–3 Ampel, 5 erledigt, -1 offen, -2 heute nicht dran; ohne l kein Punkt.
 */
export function widgetItems(tasks, last, counts, cats, nowMs) {
  const today = berlin(nowMs).day;
  const out = [];
  for (const t of tasks) {
    if (Number(t.paused)) continue;
    const la = last[t.id] || 0;
    const due = isDue(t, today);
    const want = Number(t.times_per_day) || 0, n = counts[t.id] || 0;
    const cat = t.cat_id ? cats.find((c) => c.id === t.cat_id) : null;
    let v, l;
    if (timed(t)) {
      l = level(t, la, nowMs);
      v = t.kind === "litter" ? freshness(t, la, nowMs) + " %" : (due && want ? n + "/" + want + " · " : "") + (la ? clock(la, nowMs) : "noch nie");
    } else if (due && want) { l = n >= want ? 5 : -1; v = n + "/" + want; }
    else if (due) { l = -1; v = la ? clock(la, nowMs) : "–"; }
    else { l = -2; v = "heute nicht"; }
    out.push({ k: "t", id: t.id, i: t.icon || "✅", n: t.name + (cat ? " · " + cat.name : ""), v, l });
  }
  for (const c of cats) out.push({ k: "c", id: c.id, i: c.emoji || "🐈", n: c.name, v: c.status_text || "–" });
  return out;
}

if (typeof window !== "undefined") {
  window.CatnipCare = { berlin, isDue, onOffPhase, timed, level, inQuiet, freshness, since, clock, statusPayload, RULES, LEVEL_EMOJI, LEVEL_NAME };
}
