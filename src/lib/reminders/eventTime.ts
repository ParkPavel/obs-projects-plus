import dayjs from "dayjs";
import timezone from "dayjs/plugin/timezone";
import utc from "dayjs/plugin/utc";
import { normalizeStoredDate } from "src/lib/helpers/dateShape";
import { toNumber } from "src/lib/engine/numeric";

dayjs.extend(utc);
dayjs.extend(timezone);

export interface EventTimeMapping {
  dateField: string;
  timeField?: string;
  timezone: string;
  writeFormat?: string;
}

export interface EventReminderBinding extends EventTimeMapping {
  beforeMinutes: number;
}

export const reminderLeadTimes = [0, 5, 10, 15, 30, 60, 120, 1440] as const;

export function validReminderMinutes(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10080;
}

const clock = /^(\d{1,2})(?::(\d{2})(?::(\d{2})(\.\d{1,3})?)?)?(?:\s?([ap]m))?(Z|[+-]\d{2}:?\d{2})?$/i;
const dayTime = /^(\d{4}-\d{2}-\d{2})(?:[T ](.+))?$/;
const dayMs = 86400000;

export function validEventBinding(value: unknown): value is EventReminderBinding {
  if (!value || typeof value !== "object") return false;
  const rule = value as Partial<EventReminderBinding>;
  const field = (name: unknown) => typeof name === "string" && name.trim() !== "" && name.length <= 256;
  return field(rule.dateField) && (rule.timeField === undefined || field(rule.timeField)) &&
    field(rule.timezone) && (rule.writeFormat === undefined || field(rule.writeFormat)) &&
    validReminderMinutes(rule.beforeMinutes);
}

function parseWallDate(day: string, time: string, zone: string): number | undefined {
  const match = clock.exec(time);
  if (!match) return;
  const [, , minute = "00", second = "00", fraction = "", marker, offset] = match;
  let hour = toNumber(match[1]) ?? -1;
  if (marker) {
    if (hour < 1 || hour > 12) return;
    hour = hour % 12 + (marker.toLowerCase() === "pm" ? 12 : 0);
  }
  if (hour < 0 || hour > 23 || minute > "59" || second > "59") return;
  const wall = `${day}T${String(hour).padStart(2, "0")}:${minute}:${second}${fraction.padEnd(fraction ? 4 : 0, "0")}`;
  if (offset) {
    const instant = Date.parse(wall + offset.toUpperCase());
    return Number.isFinite(instant) ? instant : undefined;
  }
  // Test the offsets on both sides so a DST overlap is never guessed and a gap
  // is never rounded forward. A source timestamp with an offset is unambiguous.
  const naive = Date.parse(wall + "Z");
  const before = dayjs(naive - dayMs).tz(zone).utcOffset();
  const after = dayjs(naive + dayMs).tz(zone).utcOffset();
  const candidates = [...new Set([before, after])].map(offsetMinutes => naive - offsetMinutes * 60000)
    .filter(instant => dayjs(instant).tz(zone).format("YYYY-MM-DDTHH:mm:ss") === wall.slice(0, 19));
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function eventStart(
  mapping: EventTimeMapping, data: Readonly<Record<string, unknown>>, localTimeZone?: string,
): number | undefined {
  const value = data[mapping.dateField];
  if (typeof value !== "string" && !(value instanceof Date)) return;
  const separate = mapping.timeField ? data[mapping.timeField] : undefined;
  if (separate !== undefined && separate !== null && separate !== "" && typeof separate !== "string") return;
  if (value instanceof Date && !Number.isFinite(value.getTime())) return;
  const normalized = value instanceof Date ? value.toISOString() : normalizeStoredDate(value, mapping.writeFormat)?.trim();
  const parts = normalized && dayTime.exec(normalized);
  if (!parts) return;
  const day = parts[1];
  // A Date created from a date-only YAML value may appear as UTC midnight.
  const embedded = value instanceof Date && parts[2] === "00:00:00.000Z" ? undefined : parts[2];
  const time = typeof separate === "string" && separate.trim() ? separate.trim() : embedded;
  if (!time || !day) return;
  try {
    const zone = mapping.timezone === "local"
      ? localTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone : mapping.timezone;
    return parseWallDate(day, time, zone);
  } catch {
    return undefined;
  }
}
