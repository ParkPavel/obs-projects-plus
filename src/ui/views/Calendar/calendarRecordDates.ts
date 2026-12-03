import type { Dayjs } from "dayjs";
import type { DataRecord } from "src/lib/dataframe/dataframe";
import type { CalendarConfig } from "./types";
import { parseDateInTimezone } from "./calendar";
import { filenameDate } from "./calendarFilenameDate";

export type CalendarDateMapping = { [K in "startDateField" | "endDateField" | "timezone"]?: CalendarConfig[K] | undefined };

/** Explicit mappings are authoritative. Unconfigured views retain conventional/filename discovery. */
export function calendarRecordDates(record: DataRecord, mapping: CalendarDateMapping = {}, writeFormat?: string, fallbackStartField = "") {
  const timezone = mapping.timezone ?? "local";
  const parse = (value: unknown): Dayjs | null => parseDateInTimezone(value, timezone, writeFormat);
  function first(names: string[]): { date: Dayjs; field: string } | undefined {
    for (const name of names) {
      if (!name) continue;
      if (record.values[name] === undefined) continue;
      const parsed = parse(record.values[name]);
      if (parsed) return { date: parsed, field: name };
    }
    return undefined;
  }
  const start = mapping.startDateField
    ? first([mapping.startDateField])
    : first(["startDate", "date", "deadline", "dueDate", "scheduled", fallbackStartField]);
  const end = mapping.endDateField
    ? first([mapping.endDateField])
    : first(record.values["endDate"] !== undefined ? ["endDate"] : ["endDate", "end", "due"]);
  const fromFilename = !mapping.startDateField || mapping.startDateField === "name";
  return {
    startDate: start?.date ?? (fromFilename ? filenameDate(record.id, timezone) : null),
    endDate: end?.date ?? null,
    startField: start?.field,
    endField: end?.field,
  };
}
