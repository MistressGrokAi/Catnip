import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLocal, localDateTime, localDay, nthOccurrence, occurrencesBetween, nextReminder, humanWhen } from "../src/time.js";

const iso = (ms) => new Date(ms).toISOString();

test("Ortszeit <-> UTC (Winter/Sommer)", () => {
  assert.equal(iso(parseLocal("2026-12-24T18:30")), "2026-12-24T17:30:00.000Z");
  assert.equal(iso(parseLocal("2026-07-01T18:30")), "2026-07-01T16:30:00.000Z");
  assert.equal(iso(parseLocal("2026-12-24")), "2026-12-23T23:00:00.000Z");
  assert.equal(localDateTime(Date.parse("2026-07-01T16:30:00Z")), "2026-07-01T18:30");
  assert.equal(localDay(Date.parse("2026-12-23T23:30:00Z")), "2026-12-24");
  assert.equal(parseLocal("2026-13-01"), null);
});

test("Wöchentlich bleibt 18 Uhr über die Zeitumstellung", () => {
  const s = parseLocal("2026-03-23T18:00"); // Mo, Winterzeit
  const n2 = nthOccurrence(s, "weekly", 1);   // 30.3., Sommerzeit
  assert.equal(localDateTime(n2), "2026-03-30T18:00");
  assert.equal(iso(n2), "2026-03-30T16:00:00.000Z");
});

test("Monatlich am 31. -> letzter Tag", () => {
  const s = parseLocal("2026-01-31T10:00");
  assert.equal(localDateTime(nthOccurrence(s, "monthly", 1)), "2026-02-28T10:00");
  assert.equal(localDateTime(nthOccurrence(s, "monthly", 2)), "2026-03-31T10:00");
});

test("Vorkommen im Zeitraum", () => {
  const s = parseLocal("2020-01-06T09:00");
  const occ = occurrencesBetween(s, 3600e3, "weekly", parseLocal("2026-12-01"), parseLocal("2027-01-01"));
  assert.equal(occ.length, 4);
  assert.equal(localDateTime(occ[0]), "2026-12-07T09:00");
  const once = occurrencesBetween(parseLocal("2026-12-10T09:00"), 0, null, parseLocal("2026-12-01"), parseLocal("2027-01-01"));
  assert.equal(once.length, 1);
  const yearly = occurrencesBetween(parseLocal("1990-05-17"), 0, "yearly", parseLocal("2026-01-01"), parseLocal("2027-01-01"));
  assert.deepEqual(yearly.map(localDay), ["2026-05-17"]);
});

test("Erinnerungen", () => {
  const ev = { start_at: iso(parseLocal("2026-12-24T18:00")), remind_minutes: 30, recurrence: null, all_day: 0 };
  const r = nextReminder(ev, parseLocal("2026-12-01T00:00"));
  assert.equal(localDateTime(r.at), "2026-12-24T17:30");
  assert.equal(nextReminder(ev, parseLocal("2026-12-24T17:30")), null);
  const allDay = { start_at: iso(parseLocal("2026-12-24")), remind_minutes: 1440, recurrence: "yearly", all_day: 1 };
  const a = nextReminder(allDay, parseLocal("2026-12-24T12:00"));
  assert.equal(localDateTime(a.at), "2027-12-23T09:00");
  const wk = { start_at: iso(parseLocal("2026-12-07T18:00")), remind_minutes: 10, recurrence: "weekly", all_day: 0 };
  const w = nextReminder(wk, parseLocal("2026-12-14T17:50"));
  assert.equal(localDateTime(w.at), "2026-12-21T17:50");
  assert.equal(humanWhen(parseLocal("2026-12-24T18:30"), false), "Do 24.12. 18:30");
});
