import { CalendarDeliveries, calendarHistoryAge } from "../calendarDelivery";
import type { LocalReminder } from "../localReminders";

it("remembers a delivered event independently of the view, survives restart and follows a rename", () => {
  const start = Date.UTC(2026, 11, 4, 12);
  const event = { dateField: "date", timezone: "UTC", beforeMinutes: 15 };
  const fired: LocalReminder = { path: "Work/A.md", calendar: "Day", at: start - 900_000, event, state: "due" };
  const later: LocalReminder = {
    ...fired, calendar: "Week", state: "scheduled", at: start - 300_000, event: { ...event, beforeMinutes: 5 },
  };
  const ledger = new CalendarDeliveries(null, [fired], fired.at);
  const restored = new CalendarDeliveries(ledger.serialize(), [], fired.at);
  expect(restored.has(later)).toBe(true);
  expect(restored.has({ ...later, at: later.at + 3_600_000 })).toBe(false);
  expect(restored.rename(path => path.startsWith("Work/"), "Work", "Meetings")).toBe(true);
  expect(restored.has({ ...later, path: "Meetings/A.md" })).toBe(true);
  expect(new CalendarDeliveries(restored.serialize(), [], start + calendarHistoryAge + 1).has(later)).toBe(false);
});
