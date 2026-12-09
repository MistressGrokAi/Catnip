import test from "node:test";
import assert from "node:assert/strict";
import { isDue, onOffPhase, timed, level, inQuiet, freshness, statusPayload, clock } from "../public/care.js";

const H = 3.6e6;
const at = (s) => Date.parse(s); // UTC

test("Regeln: täglich, wöchentlich, alle 2 Wochen, monatlich, alle n Tage", () => {
  assert.equal(isDue({ recurrence: "daily", start_date: "2026-12-01" }, "2026-12-06"), true);
  assert.equal(isDue({ recurrence: "daily", start_date: "2026-12-07" }, "2026-12-06"), false);
  // 2026-12-07 ist ein Montag
  const wk = { recurrence: "weekly", weekdays: "1,4", start_date: "2026-12-01" };
  assert.equal(isDue(wk, "2026-12-07"), true);
  assert.equal(isDue(wk, "2026-12-10"), true);
  assert.equal(isDue(wk, "2026-12-08"), false);
  const bi = { recurrence: "biweekly", weekdays: "1", start_date: "2026-12-07" };
  assert.equal(isDue(bi, "2026-12-07"), true);
  assert.equal(isDue(bi, "2026-12-14"), false);
  assert.equal(isDue(bi, "2026-12-21"), true);
  const mo = { recurrence: "monthly", start_date: "2026-01-31" };
  assert.equal(isDue(mo, "2026-02-28"), true);
  assert.equal(isDue(mo, "2026-03-31"), true);
  assert.equal(isDue(mo, "2026-03-30"), false);
  const n3 = { recurrence: "every_n_days", interval_n: 3, start_date: "2026-12-01" };
  assert.equal(isDue(n3, "2026-12-04"), true);
  assert.equal(isDue(n3, "2026-12-05"), false);
});

test("Ampel: 6 h gelb, 8 h rot, 10 h schwarz", () => {
  const t = { warn_h: 6, alarm_h: 8, critical_h: 10 };
  const now = at("2026-12-06T12:00:00Z");
  assert.equal(level(t, now - 5.9 * H, now), 0);
  assert.equal(level(t, now - 6 * H, now), 1);
  assert.equal(level(t, now - 8.5 * H, now), 2);
  assert.equal(level(t, now - 10 * H, now), 3);
  assert.equal(level(t, 0, now), 3);
  assert.equal(level({}, now, now), null);
});

test("Ruhezeit 22:00–10:00 (Berlin, über Mitternacht)", () => {
  const t = { quiet_start: "22:00", quiet_end: "10:00" };
  // Dezember: Berlin = UTC+1
  assert.equal(inQuiet(t, at("2026-12-06T21:30:00Z")), true);  // 22:30
  assert.equal(inQuiet(t, at("2026-12-06T08:59:00Z")), true);  // 09:59
  assert.equal(inQuiet(t, at("2026-12-06T09:00:00Z")), false); // 10:00
  assert.equal(inQuiet(t, at("2026-12-06T20:59:00Z")), false); // 21:59
  // Sommer: UTC+2
  assert.equal(inQuiet(t, at("2026-07-06T07:30:00Z")), true);  // 09:30
  assert.equal(inQuiet(t, at("2026-07-06T08:30:00Z")), false); // 10:30
});

test("Katzenklo-Zustand sinkt mit der Zeit", () => {
  const t = { kind: "litter", warn_h: 24, alarm_h: 36, critical_h: 48 };
  const now = at("2026-12-06T12:00:00Z");
  assert.equal(freshness(t, now, now), 100);
  assert.equal(freshness(t, now - 24 * H, now), 50);
  assert.equal(freshness(t, now - 60 * H, now), 0);
});

test("Statusleiste ändert sich nicht jede Minute", () => {
  const tasks = [
    { id: "f", name: "Futter", icon: "🍽️", times_per_day: 3, recurrence: "daily", start_date: "2026-12-01", warn_h: 6, alarm_h: 8, critical_h: 10 },
    { id: "k", name: "Katzenklo", icon: "🧹", kind: "litter", times_per_day: 0, warn_h: 24, alarm_h: 36, critical_h: 48 },
    { id: "a", name: "Augen", icon: "👁️", times_per_day: 2, recurrence: "daily", start_date: "2026-12-01" },
  ];
  const last = { f: at("2026-12-06T07:12:00Z"), k: at("2026-12-06T06:00:00Z") };
  const cats = [{ name: "Feline", emoji: "🐈", status_text: "im Zimmer" }];
  const a = statusPayload(tasks, last, { f: 1, a: 1 }, cats, at("2026-12-06T09:01:00Z"));
  const b = statusPayload(tasks, last, { f: 1, a: 1 }, cats, at("2026-12-06T09:02:00Z"));
  assert.deepEqual(a, b);
  assert.equal(a.icon_text, "1h");
  assert.match(a.title, /Futter · zuletzt 08:12 · 1\/3 heute/);
  assert.match(a.text, /Augen 1\/2/);
  assert.match(a.text, /Feline: im Zimmer/);
  // Mini-Übersicht (ausgeklappt / Sperrbildschirm): eine Zeile pro Aufgabe + Katzen + Zusatzzeilen
  const ov = statusPayload(tasks, last, { f: 1, a: 1 }, cats, at("2026-12-06T09:01:00Z"), ["📅 Morgen 10:00 · Tierarzt"]).lines.split("\n");
  assert.deepEqual(ov, ["🟢 🍽️ Futter · 1/3 · 08:12", "🟢 🧹 Katzenklo · 94 % frisch", "⬜ 👁️ Augen · 1/2", "🐈 Feline: im Zimmer", "📅 Morgen 10:00 · Tierarzt"]);
  // Widget: alle Aufgaben und Katzen mit Schlüssel, Text und Punkt
  const w = JSON.parse(statusPayload(tasks, last, { f: 1, a: 1 }, [{ id: "c1", ...cats[0] }], at("2026-12-06T09:01:00Z"),
    { lines: [], items: [{ k: "e", i: "📅", n: "Tierarzt", v: "Morgen 10:00" }] }).widget).items;
  assert.deepEqual(w, [
    { k: "t", id: "f", i: "🍽️", n: "Futter", v: "1/3 · 08:12", l: 0 },
    { k: "t", id: "k", i: "🧹", n: "Katzenklo", v: "94 %", l: 0 },
    { k: "t", id: "a", i: "👁️", n: "Augen", v: "1/2", l: -1 },
    { k: "c", id: "c1", i: "🐈", n: "Feline", v: "im Zimmer" },
    { k: "e", i: "📅", n: "Tierarzt", v: "Morgen 10:00" },
  ]);
  assert.equal(clock(at("2026-12-05T20:40:00Z"), at("2026-12-06T09:00:00Z")), "gestern 21:40");
});

test("Wechsel-Regel: 7 Tage an, 7 Tage aus (Pilz) und Pause", () => {
  const pilz = { recurrence: "on_off", interval_n: 7, off_n: 7, start_date: "2026-11-19" };
  assert.equal(isDue(pilz, "2026-11-25"), true);
  assert.equal(isDue(pilz, "2026-11-26"), false);
  assert.equal(isDue(pilz, "2026-12-02"), false);
  assert.equal(isDue(pilz, "2026-12-03"), true);
  assert.deepEqual(onOffPhase(pilz, "2026-12-06"), { on: true, until: "2026-12-09", next: "2026-12-17" });
  assert.deepEqual(onOffPhase(pilz, "2026-12-12"), { on: false, until: null, next: "2026-12-17" });
  const augen = { recurrence: "daily", start_date: "2026-12-01", paused: 1, warn_h: 6 };
  assert.equal(isDue(augen, "2026-12-06"), false);
  assert.equal(timed(augen), false);
});
