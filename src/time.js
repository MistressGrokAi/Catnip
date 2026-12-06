// Zeit-Hilfen: gespeichert wird in UTC, gedacht und angezeigt in Ortszeit (Europe/Berlin).
// Funktioniert im Worker und in Node (nur Intl, keine Bibliothek).

export const TZ = "Europe/Berlin";

const _fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

/** Ortszeit-Bestandteile eines Zeitpunkts (ms). month: 1-12 */
export function localParts(ms) {
  const p = {};
  for (const x of _fmt.formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = Number(x.value);
  return { y: p.year, m: p.month, d: p.day, h: p.hour % 24, mi: p.minute, s: p.second };
}

/** Abstand Ortszeit - UTC in ms für einen Zeitpunkt. */
function offsetAt(ms) {
  const p = localParts(ms);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/** Ortszeit (Berlin) -> UTC-ms. Überläufe (z. B. Tag 32) werden wie bei Date.UTC normalisiert. */
export function localToUtc(y, m, d, h = 0, mi = 0) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - offsetAt(guess);
  const o2 = offsetAt(t);
  if (guess - o2 !== t) t = guess - o2; // Sommer-/Winterzeit-Grenze
  return t;
}

/** "2026-12-24" bzw. "2026-12-24T18:30" (Ortszeit) -> UTC-ms; null bei Unsinn. */
export function parseLocal(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(String(str || "").trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4] || 0, m[5] || 0].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  return localToUtc(y, mo, d, h, mi);
}

const pad = (n) => String(n).padStart(2, "0");

/** UTC-ms -> "YYYY-MM-DD" in Ortszeit */
export function localDay(ms) {
  const p = localParts(ms);
  return p.y + "-" + pad(p.m) + "-" + pad(p.d);
}

/** UTC-ms -> "YYYY-MM-DDTHH:MM" in Ortszeit */
export function localDateTime(ms) {
  const p = localParts(ms);
  return p.y + "-" + pad(p.m) + "-" + pad(p.d) + "T" + pad(p.h) + ":" + pad(p.mi);
}

const DAYS_IN = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * n-tes Vorkommen eines wiederkehrenden Termins (n=0: der Termin selbst), in Ortszeit gerechnet,
 * damit "jeden Montag 18 Uhr" auch nach der Zeitumstellung 18 Uhr bleibt.
 * Monatlich am 31. -> in kürzeren Monaten der letzte Tag.
 */
export function nthOccurrence(startMs, recurrence, n) {
  if (!n) return startMs;
  const p = localParts(startMs);
  switch (recurrence) {
    case "daily": return localToUtc(p.y, p.m, p.d + n, p.h, p.mi);
    case "weekly": return localToUtc(p.y, p.m, p.d + 7 * n, p.h, p.mi);
    case "biweekly": return localToUtc(p.y, p.m, p.d + 14 * n, p.h, p.mi);
    case "monthly": {
      const tot = p.m - 1 + n;
      const y = p.y + Math.floor(tot / 12), m = (tot % 12) + 1;
      return localToUtc(y, m, Math.min(p.d, DAYS_IN(y, m)), p.h, p.mi);
    }
    case "yearly": {
      const y = p.y + n;
      return localToUtc(y, p.m, Math.min(p.d, DAYS_IN(y, p.m)), p.h, p.mi);
    }
    default: return null;
  }
}

const APPROX = { daily: 864e5, weekly: 7 * 864e5, biweekly: 14 * 864e5, monthly: 28 * 864e5, yearly: 365 * 864e5 };
export const RECURRENCES = Object.keys(APPROX);

/**
 * Alle Vorkommen, die den Zeitraum [fromMs, toMs) berühren.
 * durationMs: Länge eines Vorkommens (0 bei Terminen ohne Ende).
 * @returns {number[]} Startzeitpunkte (UTC-ms)
 */
export function occurrencesBetween(startMs, durationMs, recurrence, fromMs, toMs, max = 400) {
  const out = [];
  if (!recurrence || !APPROX[recurrence]) {
    if (startMs < toMs && startMs + Math.max(durationMs, 0) >= fromMs) out.push(startMs);
    return out;
  }
  // Grob vorspringen (sicher zu früh), dann genau weiterzählen
  let n = Math.max(0, Math.floor((fromMs - durationMs - startMs) / APPROX[recurrence]) - 2);
  if (recurrence === "monthly" || recurrence === "yearly") n = Math.max(0, Math.floor(n * 0.9) - 1);
  for (let guard = 0; guard < 5000 && out.length < max; guard++, n++) {
    const s = nthOccurrence(startMs, recurrence, n);
    if (s >= toMs) break;
    if (s + Math.max(durationMs, 0) >= fromMs) out.push(s);
  }
  return out;
}

/** Erstes Vorkommen mit Start > afterMs (oder null). */
export function nextOccurrenceAfter(startMs, recurrence, afterMs) {
  if (!recurrence || !APPROX[recurrence]) return startMs > afterMs ? startMs : null;
  if (startMs > afterMs) return startMs;
  let n = Math.max(0, Math.floor((afterMs - startMs) / APPROX[recurrence]) - 2);
  if (recurrence === "monthly" || recurrence === "yearly") n = Math.max(0, Math.floor(n * 0.9) - 1);
  for (let guard = 0; guard < 5000; guard++, n++) {
    const s = nthOccurrence(startMs, recurrence, n);
    if (s > afterMs) return s;
  }
  return null;
}

/**
 * Bezugszeit einer Erinnerung für ein Vorkommen: der Start, bei ganztägigen Terminen 9:00 Uhr am Tag.
 */
export function reminderBase(occStartMs, allDay) {
  if (!allDay) return occStartMs;
  const p = localParts(occStartMs);
  return localToUtc(p.y, p.m, p.d, 9, 0);
}

/**
 * Nächster Erinnerungszeitpunkt (UTC-ms) nach afterMs, oder null.
 * Liefert auch das zugehörige Vorkommen.
 */
export function nextReminder(ev, afterMs) {
  if (ev.remind_minutes == null || ev.remind_minutes === "") return null;
  const start = Date.parse(ev.start_at);
  const lead = Number(ev.remind_minutes) * 60000;
  // Ein Vorkommen, dessen Erinnerung nach afterMs liegt, beginnt frühestens bei afterMs + lead - 1 Tag (ganztägig)
  let probe = afterMs + lead - 864e5 - 1;
  for (let i = 0; i < 400; i++) {
    const occ = nextOccurrenceAfter(start, ev.recurrence, probe);
    if (occ == null) return null;
    const at = reminderBase(occ, !!ev.all_day) - lead;
    if (at > afterMs) return { at, occ };
    probe = occ;
  }
  return null;
}

/** Lesbar für Benachrichtigungen, z. B. "Sa 24.12. 18:30" / "Sa 24.12. (ganztägig)" */
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
export function humanWhen(ms, allDay) {
  const p = localParts(ms);
  const wd = WD[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()];
  const date = wd + " " + pad(p.d) + "." + pad(p.m) + ".";
  return allDay ? date + " (ganztägig)" : date + " " + pad(p.h) + ":" + pad(p.mi);
}
