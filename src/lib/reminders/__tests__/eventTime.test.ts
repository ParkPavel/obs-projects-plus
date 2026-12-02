import { eventStart } from "../eventTime";
import { readReminders, reconcileEventReminder, transitionReminders, type LocalReminder } from "../localReminders";

const mapping = { dateField: "eventDate", timeField: "eventTime", timezone: "Asia/Irkutsk" };
const event = { ...mapping, beforeMinutes: 15 };

it("resolves the mapped date and clock in the calendar zone and keeps explicit offsets", () => {
  expect(eventStart(mapping, { eventDate: "2026-12-02", eventTime: "13:30" })).toBe(Date.parse("2026-12-02T05:30:00Z"));
  expect(eventStart(mapping, { eventDate: "2026-12-02T13:30+03:00" })).toBe(Date.parse("2026-12-02T10:30:00Z"));
  expect(eventStart({ ...mapping, writeFormat: "DD/MM/YYYY" }, {
    eventDate: "02/12/2026", eventTime: "13:30",
  })).toBe(Date.parse("2026-12-02T05:30:00Z"));
  expect(eventStart(mapping, { eventDate: "2026-12-02" })).toBeUndefined();
  expect(eventStart(mapping, { eventDate: "2026-12-02T13:30", eventTime: "25:30" })).toBeUndefined();
  expect(eventStart(mapping, { eventDate: "2026-12-02T00:00" })).toBe(Date.parse("2026-12-01T16:00:00Z"));
});

it("rejects ambiguous and nonexistent wall times while accepting a timestamp with an offset", () => {
  const ny = { ...mapping, timezone: "America/New_York" };
  expect(eventStart(ny, { eventDate: "2026-11-01T01:30" })).toBeUndefined();
  expect(eventStart(ny, { eventDate: "2026-03-08T02:30" })).toBeUndefined();
  expect(eventStart(ny, { eventDate: "2026-11-01T01:30-04:00" })).toBe(Date.parse("2026-11-01T05:30:00Z"));
});

it("rebases, pauses and restores event rules without delivering their stale timer", () => {
  const rule: LocalReminder = { path: "Event.md", state: "scheduled", at: 1000000, event };
  const paused = reconcileEventReminder(rule, undefined, 900000);
  expect(paused.unavailable).toBe(true);
  expect(transitionReminders([paused], 1000000, true).deliver).toEqual([]);
  expect(reconcileEventReminder(paused, 1900000, 1100000).state).toBe("missed");
  const moved = reconcileEventReminder(paused, 3000000, 1100000);
  expect(moved).toEqual({ ...rule, state: "scheduled", at: 2100000 });
  expect(transitionReminders([moved], 1000000, true).deliver).toEqual([]);
  expect(readReminders(JSON.stringify([moved]))).toEqual([moved]);
  expect(readReminders(JSON.stringify([{ ...moved, event: { ...event, beforeMinutes: -1 } }]))).toEqual([]);
});
