import { exportReminderCalendar } from "../calendarExport";
import type { LocalReminder } from "../localReminders";

const now = Date.parse("2026-12-07T08:00:00Z");
const namespace = "f087d449-6e6e-44e5-90c9-44786640ec55";
const reminder: LocalReminder = { path: "Private/Appointment.md", at: now + 900_000, state: "scheduled",
  event: { dateField: "date", timezone: "Europe/Moscow", beforeMinutes: 15 } };

test("exports upcoming alarms with UTC start, relative lead time and private payload", () => {
  const file = exportReminderCalendar([reminder, { ...reminder, path: "done", state: "due" },
    { ...reminder, path: "missing", unavailable: true }, { ...reminder, path: "past", at: now }],
  namespace, now, () => "Reminder");
  expect(file?.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  expect(file).toContain("DTSTART:20261207T083000Z\r\n");
  expect(file).toContain("TRIGGER:-PT15M\r\n");
  expect(file).toContain("CLASS:PRIVATE\r\n");
  expect(file).not.toContain(reminder.path);
});

test("keeps IDs through schedule edits and folds escaped UTF-8 at the byte boundary", () => {
  const first = exportReminderCalendar([reminder], namespace, now, () => "Reminder");
  const title = "Чай, кофе; 🍵".repeat(12) + "\nBEGIN:VTIMEZONE";
  const file = exportReminderCalendar([{ ...reminder, at: reminder.at + 1000 }], namespace, now, () => title)!;
  expect(file.match(/UID:.+/)?.[0]).toBe(first?.match(/UID:.+/)?.[0]);
  expect(file.split("\r\n").every(line => new TextEncoder().encode(line).length <= 75)).toBe(true);
  expect(file.replace(/\r\n /g, "")).toContain("Чай\\, кофе\\; 🍵");
  expect(file).not.toContain("\r\nBEGIN:VTIMEZONE");
  expect(exportReminderCalendar([], namespace, now, () => "Reminder")).toBeUndefined();
});
