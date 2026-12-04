import type { LocalReminder } from "./localReminders";

export const calendarHistoryAge = 7 * 24 * 60 * 60 * 1000;
const ledgerLimit = 5000;
type Delivery = [path: string, start: number];
const deliveryKey = ([path, start]: Delivery): string => JSON.stringify([path, start]);

function calendarEventInstant(row: LocalReminder): number | undefined {
  return row.calendar !== undefined && row.event ? row.at + row.event.beforeMinutes * 60_000 : undefined;
}

export function readCalendarDeliveries(stored: string | null, now: number): Delivery[] {
  if (!stored || stored.length > 1024 * 1024) return [];
  try {
    const data: unknown = JSON.parse(stored);
    if (!Array.isArray(data)) return [];
    return data.filter((entry: unknown): entry is Delivery => Array.isArray(entry) && entry.length === 2 &&
      typeof entry[0] === "string" && entry[0].length > 0 && typeof entry[1] === "number" &&
      Number.isSafeInteger(entry[1]) && entry[1] >= now - calendarHistoryAge).slice(-ledgerLimit);
  } catch { return []; }
}

export class CalendarDeliveries {
  private entries: Map<string, Delivery>;

  constructor(stored: string | null, previous: readonly LocalReminder[], now: number) {
    this.entries = new Map(readCalendarDeliveries(stored, now).map(entry => [deliveryKey(entry), entry]));
    for (const row of previous) if (row.state === "due") this.remember(row, now);
  }

  has(row: LocalReminder): boolean {
    const start = calendarEventInstant(row);
    return start !== undefined && this.entries.has(deliveryKey([row.path, start]));
  }

  remember(row: LocalReminder, now: number): boolean {
    const start = calendarEventInstant(row);
    if (start === undefined || start < now - calendarHistoryAge || this.has(row)) return false;
    const entry: Delivery = [row.path, start];
    this.entries.set(deliveryKey(entry), entry);
    for (const [key, [, instant]] of this.entries) {
      if (instant < now - calendarHistoryAge || this.entries.size > ledgerLimit) this.entries.delete(key);
    }
    return true;
  }

  rename(matches: (path: string) => boolean, before: string, after: string): boolean {
    const moved = [...this.entries].filter(([, [path]]) => matches(path));
    for (const [key, [path, start]] of moved) {
      const entry: Delivery = [after + path.slice(before.length), start];
      this.entries.delete(key);
      this.entries.set(deliveryKey(entry), entry);
    }
    return moved.length > 0;
  }

  serialize(): string { return JSON.stringify([...this.entries.values()]); }
}
