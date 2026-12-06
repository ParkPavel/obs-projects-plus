import { v5 as uuid } from "uuid";
import type { LocalReminder } from "./localReminders";

const utf8 = new TextEncoder();

function dateTime(at: number): string | undefined {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999) return;
  return date.toISOString().replace(/[-:]|\.\d{3}/g, "");
}

function calendarText(value: string): string {
  return value.replace(/[\\;,]/g, character => "\\" + character)
    .replace(/\r\n|[\n\r]/g, "\\n")
    // eslint-disable-next-line no-control-regex -- iCalendar TEXT excludes control characters.
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "");
}

function fold(line: string): string {
  let width = 0;
  let result = "";
  for (const character of line) {
    const bytes = utf8.encode(character).length;
    if (width + bytes > 75) {
      result += "\r\n ";
      width = 1;
    }
    result += character;
    width += bytes;
  }
  return result;
}

export function exportReminderCalendar(
  reminders: readonly LocalReminder[],
  namespace: string,
  now: number,
  label: (reminder: LocalReminder) => string,
): string | undefined {
  const generated = dateTime(now);
  if (!generated) return;
  const events = new Map<string, string[]>();
  for (const reminder of reminders) {
    if (reminder.state !== "scheduled" || reminder.unavailable || reminder.sharedIssue || reminder.at <= now) continue;
    const minutes = reminder.event?.beforeMinutes ?? 0;
    const start = dateTime(reminder.at + minutes * 60_000);
    if (!start) continue;
    const id = uuid(reminder.shared ? `shared:${reminder.shared.id}` : `note:${reminder.path}`, namespace);
    const title = calendarText(label(reminder));
    events.set(id, [
      "BEGIN:VEVENT", `UID:${id}@projects-plus`, `DTSTAMP:${generated}`, `DTSTART:${start}`,
      `SUMMARY:${title}`, "CLASS:PRIVATE", "TRANSP:TRANSPARENT", "BEGIN:VALARM",
      "ACTION:DISPLAY", `TRIGGER:${minutes ? "-" : ""}PT${minutes}M`, `DESCRIPTION:${title}`, "END:VALARM",
      "END:VEVENT",
    ]);
  }
  if (!events.size) return;
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Projects Plus//Reminders//EN",
    ...[...events.values()].flat(), "END:VCALENDAR", ""].map(fold).join("\r\n");
}
