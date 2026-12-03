import { readReminders, transitionReminders } from "../localReminders";
import { compactAgenda, compactAgendaTarget } from "../compactAgenda";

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

it("prefers events on the selected day and ignores past completed entries classified as upcoming", () => {
  const row = (id: string, day = "2026-12-04") => ({ id, day, title: id, time: "12:00", extra: "not part of the card" });
  const groups = {
    today: [row("today")],
    allday: [row("today"), row("all-day")],
    multiday: [{ ...row("span"), dateStr: "2 Dec", spanInfo: "2 Dec – 5 Dec" }],
    upcoming: [row("completed", "2026-12-02"), row("future"), row("another")],
  };
  const snapshot = compactAgenda("project", "2026-12-03", groups, 42);
  expect(snapshot).toMatchObject({ version: 1, projectId: "project", day: "2026-12-03", updatedAt: 42 });
  expect(snapshot.entries.map(item => item.id)).toEqual(["today", "all-day", "span", "future"]);
  expect(snapshot.entries[2]?.dateStr).toBe("2 Dec – 5 Dec");
  expect(snapshot.entries[0]).not.toHaveProperty("extra");
});

it("clips long labels without splitting emoji and rejects actions from a replaced snapshot", () => {
  const groups = {
    today: [{ id: "a.md", title: `${"a".repeat(158)}💡 longer`, time: "12:00" }],
    allday: [], multiday: [], upcoming: [],
  };
  const original = compactAgenda("first", "2026-12-03", groups, 42);
  const current = compactAgenda("first", "2026-12-04", groups, 43);
  const entry = original.entries[0];
  if (!entry) throw new Error("Missing projected entry");
  expect(entry.title).toBe(`${"a".repeat(158)}…`);
  expect(compactAgendaTarget(original, "first", entry)).toBe("a.md");
  expect(compactAgendaTarget(original, "other", entry)).toBeUndefined();
  expect(compactAgendaTarget(current, "first", entry)).toBeUndefined();
});
