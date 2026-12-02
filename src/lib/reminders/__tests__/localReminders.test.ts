import { readReminders, transitionReminders } from "../localReminders";
import { compactAgenda } from "../compactAgenda";

it("delivers a recent due reminder once and records older reminders as missed", () => {
  const initial = readReminders(JSON.stringify([
    { path: "recent.md", at: 199000, state: "scheduled" },
    { path: "old.md", at: 10000, state: "scheduled" },
    { path: "future.md", at: 201000, state: "scheduled" },
    { path: "wrong.md", at: "bad", state: "scheduled" },
  ]));
  const first = transitionReminders(initial, 200000, true);
  expect(first.deliver.map(row => row.path)).toEqual(["recent.md"]);
  expect(first.rows.map(row => row.state)).toEqual(["due", "missed", "scheduled"]);
  const next = transitionReminders(first.rows, 202000, true);
  expect(next.deliver.map(row => row.path)).toEqual(["future.md"]);
  expect(transitionReminders(next.rows, 204000, true).changed).toBe(false);
});

it("reconciles after restart without sending a batch of expired notices", () => {
  const next = transitionReminders([{ path: "file.md", at: 500, state: "scheduled" }], 501, false);
  expect(next.rows[0]?.state).toBe("missed");
  expect(next.deliver).toEqual([]);
  expect(readReminders("{invalid")).toEqual([]);
});

it("keeps the calendar's ordering, excludes duplicate records and bounds the compact card", () => {
  const row = (id: string) => ({ id, title: id, time: "12:00", extra: "not part of the card" });
  const compact = compactAgenda([row("today")], [row("today"), row("all-day")], [row("a"), row("b"), row("c")]);
  expect(compact.map(item => item.id)).toEqual(["today", "all-day", "a", "b"]);
  expect(compact[0]).not.toHaveProperty("extra");
});
