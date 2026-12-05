/**
 * w4-calendar-draft (report 27.10, R06/R07) — the event a hold, a drag or a
 * click on the time grid creates BEFORE anything is written.
 *
 * Release used to open the create window and write at once. Now it opens a
 * draft: the calendar draws it as a temporary record, the same finger (or the
 * mouse) can still move and stretch it behind the bottom form, and one explicit
 * confirm writes exactly one note. Cancel, Escape, a project or mapping change
 * and the end of the view write nothing.
 *
 * Pure apart from the store: CalendarView hands in the mapping and the save,
 * this module decides the values. A move goes through the same
 * `buildRecordChangeUpdates` a stored event's drag does, so a draft and a note
 * answer a drag the same way.
 *
 * ## Sessions
 *
 * Every draft has a session number. A save remembers it; when it settles and
 * the current draft is another one (cancelled, replaced, the view destroyed),
 * the late result changes nothing.
 */
import dayjs from "dayjs";
import { writable, type Readable } from "svelte/store";

import type { DataField, DataRecord, DataValue, Optional } from "src/lib/dataframe/dataframe";
import { toNumber } from "src/lib/engine/numeric";
import { buildRecordChangeUpdates } from "../dnd/recordChangeUpdates";
import { DND_CONSTANTS, type RecordChangeOptions } from "../dnd/types";
import type { CalendarConfig } from "../types";

type Dayjs = dayjs.Dayjs;
type Values = Record<string, Optional<DataValue>>;

const DAY = "YYYY-MM-DD";
const CLOCK = "HH:mm";
const LEADING_DAY = /^\d{4}-\d{2}-\d{2}\s*/;

/** Never a vault path: no note can be opened, renamed or deleted under it. */
export const DRAFT_ID_PREFIX = "ppp-calendar-draft://";

export function isDraftId(id: unknown): boolean {
  return typeof id === "string" && id.startsWith(DRAFT_ID_PREFIX);
}

/** The view's field names a draft writes, resolved the way the calendar reads them. */
export interface DraftMapping {
  readonly start: string;
  readonly end: string;
  readonly startTime: string;
  readonly endTime: string;
  /** The note's creation date: today, never the event's start. */
  readonly creation?: string | undefined;
  readonly color?: string | undefined;
  readonly icon?: string | undefined;
  /** The done checkbox (checkField): the status the calendar already shows. */
  readonly check?: string | undefined;
  readonly status?: string | undefined;
  /** Computed fields: shown, never written. */
  readonly computed: readonly string[];
}

export interface DraftMappingInput {
  config: CalendarConfig | undefined;
  fields: readonly DataField[];
  /** The start field CalendarView resolved (configured, common name or first date). */
  start?: string | undefined;
  end?: string | undefined;
  creation?: string | undefined;
  check?: string | undefined;
}

export function draftMapping({ config, fields, start, end, creation, check }: DraftMappingInput): DraftMapping {
  const candidateStart = start ?? (config?.startDateField || "startDate");
  const endName = end ?? (config?.endDateField || "endDate");
  // A lone end/due property is an implicit end, not two explicit mappings.
  const startName = !config?.startDateField && !config?.endDateField && candidateStart === endName
    ? "startDate" : candidateStart;
  return {
    start: startName,
    end: endName,
    startTime: config?.startTimeField || "startTime",
    endTime: config?.endTimeField || "endTime",
    creation: creation && creation !== startName && creation !== "name" ? creation : undefined,
    color: config?.eventColorField || undefined,
    icon: config?.iconField || undefined,
    check: check ?? (config?.checkField || undefined),
    status: config?.statusField || undefined,
    computed: fields.filter((f) => f.derived).map((f) => f.name),
  };
}

/** One key per mapping: a draft begun under another mapping is not this view's. */
export function mappingKey(m: DraftMapping): string {
  return JSON.stringify([m.start, m.end, m.startTime, m.endTime, m.creation, m.color, m.icon, m.check, m.status, m.computed]);
}

/** Different values cannot be safely written into the same property. */
export function conflictingDraftFields(m: DraftMapping, hasTime = true): string[] {
  const names = [
    m.start,
    m.end === m.start ? undefined : m.end,
    ...(hasTime ? [m.startTime, m.endTime] : []),
    m.creation,
    m.check,
    m.status,
    m.color,
    m.icon,
  ].filter((n): n is string => !!n);
  return [...new Set(names.filter((name, index) => names.indexOf(name) !== index))];
}

export function hasComputedDraftTime(draft: CalendarDraft): boolean {
  const m = draft.mapping;
  const mapped = draft.hasTime
    ? [m.start, m.end, m.startTime, m.endTime]
    : [m.start, m.end];
  return mapped.some((name) => m.computed.includes(name));
}

export interface CalendarDraft {
  readonly session: number;
  /** Grows on every change; with the session it keys the calendar's cache. */
  readonly revision: number;
  /** The project and mapping it was begun under. */
  readonly owner: string;
  /** Date-only creations stay all-day and do not write time properties. */
  readonly hasTime: boolean;
  readonly start: Dayjs;
  readonly end: Dayjs;
  readonly durationMinutes: number;
  readonly name: string;
  readonly templatePath: string;
  readonly color: string;
  readonly icon: string;
  readonly done: boolean;
  readonly status: string;
  readonly edited: readonly ("color" | "icon" | "status" | "done" | "allDay")[];
  /** The view's defaults (filter prefill), written under the mapped values. */
  readonly prefill: Values;
  readonly skippedPrefill: readonly string[];
  readonly extraProperties: Values;
  readonly reminder: "view" | "off" | number;
  readonly mapping: DraftMapping;
}

const reservedProperty = /^(?:name$|path$|id$|pp_|\$|__proto__$|constructor$|prototype$)/i;

export function isExtraDraftProperty(m: DraftMapping, key: string): boolean {
  return key.trim() !== "" && !reservedProperty.test(key) &&
    ![m.start, m.end, m.startTime, m.endTime, m.creation, m.check, m.status, m.color, m.icon, ...m.computed].includes(key);
}

export function suggestedDraftFields(draft: CalendarDraft): [string, string | number | boolean][] {
  return Object.entries(draft.prefill).filter((entry): entry is [string, string | number | boolean] =>
    isExtraDraftProperty(draft.mapping, entry[0]) &&
    (typeof entry[1] === "string" || typeof entry[1] === "boolean" || typeof entry[1] === "number"));
}

function writableClockFields(mapping: DraftMapping): string[] {
  const { startTime, endTime } = mapping;
  const otherFields = { ...mapping, startTime: "", endTime: "" };
  return [startTime, endTime].filter(key => isExtraDraftProperty(otherFields, key));
}

function draftPrefill(draft: CalendarDraft): Values {
  const values = { ...draft.prefill };
  for (const key of Object.keys(values)) if (reservedProperty.test(key)) delete values[key];
  for (const key of draft.skippedPrefill) delete values[key];
  if (!draft.hasTime) {
    for (const key of writableClockFields(draft.mapping)) delete values[key];
  }
  return { ...values, ...draft.extraProperties };
}

/** `HH:mm` (24:00 included) on `day`, past midnight rolling into the next day. */
export function clockOn(day: Dayjs, clock: string): Dayjs {
  const [h = 0, m = 0] = clock.split(":").map((part) => toNumber(part) ?? 0);
  return day.startOf("day").add(h * 60 + m, "minute");
}

/** The four time values in the separate model the calendar reads and writes. */
function timeValues(start: Dayjs, end: Dayjs, m: DraftMapping, hasTime: boolean): Record<string, string> {
  const values: Record<string, string> = {
    [m.start]: start.format(DAY),
    ...(m.end !== m.start ? { [m.end]: end.format(DAY) } : {}),
  };
  if (hasTime) {
    values[m.startTime] = start.format(CLOCK);
    values[m.endTime] = end.format(CLOCK);
  }
  return values;
}

const minEnd = (start: Dayjs) => start.add(DND_CONSTANTS.MIN_DURATION_MINUTES, "minute");

/**
 * Where a move or a resize puts the draft: the stored-event builder decides the
 * values, which are read back. A bottom resize keeps the end on the day it was
 * on (the builder, writing a stored note, puts it on the start's day); an end
 * that still lands on or before the start becomes the shortest event.
 */
export function movedRange(
  draft: Pick<CalendarDraft, "start" | "end" | "mapping" | "hasTime">,
  date: Dayjs,
  options?: RecordChangeOptions
): { start: Dayjs; end: Dayjs } {
  if (!draft.hasTime) {
    const start = date.startOf("day");
    const span = Math.max(0, draft.end.startOf("day").diff(draft.start.startOf("day"), "day"));
    return { start, end: start.add(span, "day") };
  }
  const m = draft.mapping;
  const values = timeValues(draft.start, draft.end, m, true);
  const { updates, newStartDate } = buildRecordChangeUpdates({
    values,
    dateFieldName: m.start,
    endDateFieldName: m.end === m.start ? undefined : m.end,
    startTimeFieldName: m.startTime,
    endTimeFieldName: m.endTime,
    targetDate: date.startOf("day"),
    options,
    originalStart: draft.start,
    originalEnd: draft.end,
  });
  const next = { ...values, ...updates };
  // The builder writes `YYYY-MM-DD`, which dayjs reads as a local day.
  const read = (dayName: string, clockName: string) => clockOn(dayjs(next[dayName]), next[clockName] ?? "00:00");
  const start = m.end === m.start ? clockOn(newStartDate, next[m.startTime] ?? "00:00") : read(m.start, m.startTime);
  let end = m.end === m.start ? clockOn(start, next[m.endTime] ?? "00:00") : read(m.end, m.endTime);
  if (m.end === m.start && end.isBefore(start)) end = end.add(1, "day");
  if (m.end === m.start && options?.endDate) end = clockOn(options.endDate, next[m.endTime] ?? "00:00");
  if (options?.endTime && !options.startTime && !options.endDate) {
    const shift = start.startOf("day").diff(draft.start.startOf("day"), "day");
    end = clockOn(draft.end.add(shift, "day"), options.endTime);
  }
  if (!end.isAfter(start)) end = minEnd(start);
  return { start, end };
}

/** The file name when the start is stored in it: the day first, once. */
export function nameWithDay(name: string, day: Dayjs, untitled: string): string {
  const prefix = day.format(DAY);
  const rest = name.trim().replace(LEADING_DAY, "");
  return rest && rest !== untitled ? `${prefix} ${rest}` : prefix;
}

/** The name the note is created under. */
export function draftFileName(draft: CalendarDraft, untitled: string): string {
  return draft.mapping.start === "name" ? nameWithDay(draft.name, draft.start, untitled) : draft.name.trim();
}

/** The temporary record the calendar draws. Its id is not a path and ends in a title. */
export function draftRecord(draft: CalendarDraft, untitled: string): DataRecord {
  const m = draft.mapping;
  const values: Values = { ...draftPrefill(draft), ...timeValues(draft.start, draft.end, m, draft.hasTime) };
  // The start stored in the name is read from the title in the id, as a note's file name is.
  if (m.start === "name") delete values["name"];
  if (m.color) values[m.color] = draft.color || null;
  if (m.icon) values[m.icon] = draft.icon.trim() || null;
  if (m.check) values[m.check] = draft.done;
  if (m.status) values[m.status] = draft.status || null;
  const title = (draftFileName(draft, untitled) || untitled).replace(/[\\/]/g, " ");
  return { id: `${DRAFT_ID_PREFIX}${draft.session}/${title}.md`, values };
}

export interface DraftPayload {
  readonly name: string;
  readonly templatePath: string;
  readonly values: Values;
  /** Fill absent properties only; template and explicit edits take precedence. */
  readonly defaults: Values;
}

/** The single-date time model can infer an overnight end, but not multiple days. */
export function draftNeedsSeparateEnd(draft: CalendarDraft): boolean {
  if (!draft.hasTime) {
    return draft.mapping.start === draft.mapping.end && !draft.end.isSame(draft.start, "day");
  }
  if (draft.mapping.start !== draft.mapping.end) return false;
  let inferred = clockOn(draft.start, draft.end.format(CLOCK));
  if (inferred.isBefore(draft.start)) inferred = inferred.add(1, "day");
  if (inferred.isSame(draft.start)) inferred = draft.start.add(1, "hour");
  return !inferred.isSame(draft.end, "minute");
}

/**
 * What confirm writes: the defaults, then start/end date and time (written even
 * when the frame has no such field yet), the creation date as today, the done
 * state as a boolean (false included), colour and icon when set. Nothing
 * computed is written, a default included.
 */
export function draftPayload(draft: CalendarDraft, today: Dayjs, untitled: string): DraftPayload {
  const m = draft.mapping;
  const values: Values = { ...draftPrefill(draft), ...timeValues(draft.start, draft.end, m, draft.hasTime) };
  if (m.start === "name") delete values["name"];
  if (m.creation) values[m.creation] = (draft.hasTime ? today : draft.start).format(DAY);
  if (m.check && (!draft.templatePath || draft.done || draft.edited.includes("done"))) values[m.check] = draft.done;
  if (m.status && (draft.status || draft.edited.includes("status"))) values[m.status] = draft.status || null;
  if (m.color && (draft.color || draft.edited.includes("color"))) values[m.color] = draft.color || null;
  if (m.icon && (draft.icon.trim() || draft.edited.includes("icon"))) values[m.icon] = draft.icon.trim() || null;
  const defaults: Values = {};
  if (!draft.hasTime && draft.edited.includes("allDay")) {
    for (const key of writableClockFields(m)) values[key] = null;
  }
  if (m.color) defaults[m.color] = null;
  if (m.icon) defaults[m.icon] = null;
  if (m.status) defaults[m.status] = null;
  if (m.check) defaults[m.check] = false;
  for (const name of m.computed) delete values[name];
  for (const name of m.computed) delete defaults[name];
  return { name: draftFileName(draft, untitled), templatePath: draft.templatePath, values, defaults };
}

export interface DraftBegin {
  readonly owner: string;
  readonly day: Dayjs;
  readonly startTime?: string | undefined;
  /** The end chosen on the grid; without it the view's creation length applies. */
  readonly endTime?: string | undefined;
  readonly durationMinutes: number;
  readonly name: string;
  readonly templatePath: string;
  readonly prefill: Values;
  readonly mapping: DraftMapping;
}

export type DraftEdit = Partial<Pick<CalendarDraft, "name" | "templatePath" | "color" | "icon" | "done" | "status" | "reminder">>;

export interface DraftState {
  readonly draft: CalendarDraft | null;
  readonly saving: boolean;
  /** The last refusal, shown beside the form until the next try. */
  readonly error: string | null;
}

export type ConfirmResult = "saved" | "failed" | "busy" | "stale" | "none" | "invalid";

export interface CalendarDraftController extends Readable<DraftState> {
  getState(): DraftState;
  owns(id: string): boolean;
  begin(input: DraftBegin): CalendarDraft | null;
  move(date: Dayjs, options?: RecordChangeOptions): void;
  edit(fields: DraftEdit): void;
  toggleSuggestedField(key: string, include: boolean): void;
  setExtraProperty(key: string, value: Optional<DataValue>): void;
  setAllDay(allDay: boolean): void;
  /** A new start keeps the length; the end follows it. */
  setStart(start: Dayjs): void;
  /** An end on or before the start becomes the shortest event after it. */
  setEnd(end: Dayjs): void;
  cancel(): void;
  confirm(save: (payload: DraftPayload, draft: CalendarDraft) => Promise<unknown>, today: Dayjs, untitled: string): Promise<ConfirmResult>;
  destroy(): void;
}

/** A stale gesture must not edit a replacement draft or reach a file API. */
export function interceptDraft(id: unknown, controller: CalendarDraftController, action: () => void): boolean {
  if (typeof id !== "string" || !isDraftId(id)) return false;
  if (controller.owns(id)) action();
  return true;
}

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

export function createCalendarDraft(): CalendarDraftController {
  let state: DraftState = { draft: null, saving: false, error: null };
  let sessions = 0;
  let alive = true;
  const store = writable<DraftState>(state);
  const set = (next: DraftState) => {
    state = next;
    store.set(next);
  };
  /** The current draft when it may change: there is one and it is not being written. */
  const editable = () => (alive && !state.saving ? state.draft : null);
  const change = (draft: CalendarDraft, fields: Partial<CalendarDraft>) =>
    set({ draft: { ...draft, ...fields, revision: draft.revision + 1 }, saving: false, error: state.error });

  return {
    subscribe: store.subscribe,
    getState: () => state,
    owns: (id) => alive && !!state.draft && id.startsWith(`${DRAFT_ID_PREFIX}${state.draft.session}/`),

    begin(input) {
      if (!alive || state.saving) return null;
      const hasTime = !!input.startTime;
      const start = hasTime ? clockOn(input.day, input.startTime ?? "00:00") : input.day.startOf("day");
      let end = hasTime
        ? input.endTime ? clockOn(input.day, input.endTime) : start.add(input.durationMinutes, "minute")
        : start;
      if (hasTime && !end.isAfter(start)) end = input.endTime ? end.add(1, "day") : minEnd(start);
      if (hasTime && !end.isAfter(start)) end = minEnd(start);
      const prior = state.draft?.owner === input.owner ? state.draft : null;
      // Holding elsewhere while a draft is open moves it: what was typed stays.
      if (prior) {
        change(prior, { hasTime, start, end, durationMinutes: input.durationMinutes });
        return state.draft;
      }
      sessions += 1;
      const { prefill, mapping } = input;
      const draft: CalendarDraft = {
        session: sessions,
        revision: 0,
        owner: input.owner,
        hasTime,
        start,
        end,
        durationMinutes: input.durationMinutes,
        name: input.name,
        templatePath: input.templatePath,
        color: mapping.color ? textOf(prefill[mapping.color]) : "",
        icon: mapping.icon ? textOf(prefill[mapping.icon]) : "",
        done: mapping.check ? prefill[mapping.check] === true : false,
        status: mapping.status ? textOf(prefill[mapping.status]) : "",
        edited: [],
        prefill,
        skippedPrefill: [],
        extraProperties: {},
        reminder: "view",
        mapping,
      };
      set({ draft, saving: false, error: null });
      return draft;
    },

    move(date, options) {
      const draft = editable();
      if (!draft || hasComputedDraftTime(draft)) return;
      if (!draft.hasTime && options?.startTime) {
        const start = clockOn(date, options.startTime);
        let end = options.endTime
          ? clockOn(options.endDate ?? date, options.endTime)
          : start.add(draft.durationMinutes, "minute");
        if (!end.isAfter(start)) end = end.add(1, "day");
        change(draft, { hasTime: true, start, end });
        return;
      }
      change(draft, movedRange(draft, date, options));
    },

    edit(fields) {
      const draft = editable();
      if (Object.keys(fields).length === 0) return;
      if (draft) {
        const touched = (["color", "icon", "status", "done"] as const).filter((key) => key in fields);
        change(draft, { ...fields, edited: [...new Set([...draft.edited, ...touched])] });
      }
    },

    toggleSuggestedField(key, include) {
      const draft = editable();
      if (!draft || !suggestedDraftFields(draft).some(([field]) => field === key)) return;
      const skipped = new Set(draft.skippedPrefill);
      if (include) skipped.delete(key);
      else skipped.add(key);
      change(draft, { skippedPrefill: [...skipped] });
    },

    setExtraProperty(key, value) {
      const draft = editable();
      if (!draft || !isExtraDraftProperty(draft.mapping, key)) return;
      const extraProperties = { ...draft.extraProperties };
      if (value === undefined) delete extraProperties[key];
      else extraProperties[key] = value;
      change(draft, { extraProperties });
    },

    setAllDay(allDay) {
      const draft = editable();
      if (!draft || draft.hasTime === !allDay || hasComputedDraftTime(draft)) return;
      const { startTime, endTime, computed } = draft.mapping;
      if (!allDay && [startTime, endTime].some(key => computed.includes(key))) return;
      const firstDay = draft.start.startOf("day");
      const lastDay = draft.end.startOf("day");
      if (allDay) {
        change(draft, { hasTime: false, start: firstDay, end: lastDay, edited: [...new Set([...draft.edited, "allDay" as const])] });
      } else {
        const start = clockOn(firstDay, "09:00");
        const end = clockOn(lastDay, "09:00").add(draft.durationMinutes, "minute");
        change(draft, { hasTime: true, start, end });
      }
    },

    setStart(start) {
      const draft = editable();
      if (!draft || hasComputedDraftTime(draft)) return;
      if (draft.hasTime) {
        change(draft, { start, end: start.add(draft.end.diff(draft.start, "minute"), "minute") });
        return;
      }
      const nextStart = start.startOf("day");
      const span = Math.max(0, draft.end.startOf("day").diff(draft.start.startOf("day"), "day"));
      change(draft, { start: nextStart, end: nextStart.add(span, "day") });
    },

    setEnd(end) {
      const draft = editable();
      if (!draft || hasComputedDraftTime(draft)) return;
      if (draft.hasTime) {
        change(draft, { end: end.isAfter(draft.start) ? end : minEnd(draft.start) });
        return;
      }
      const nextEnd = end.startOf("day");
      change(draft, { end: nextEnd.isBefore(draft.start.startOf("day")) ? draft.start.startOf("day") : nextEnd });
    },

    cancel() {
      if (state.draft || state.saving) set({ draft: null, saving: false, error: null });
    },

    async confirm(save, today, untitled) {
      const draft = state.draft;
      if (!alive || !draft) return "none";
      if (state.saving) return "busy";
      if (conflictingDraftFields(draft.mapping, draft.hasTime).length || draftNeedsSeparateEnd(draft) || hasComputedDraftTime(draft)) return "invalid";
      const session = draft.session;
      set({ draft, saving: true, error: null });
      const current = () => alive && state.draft?.session === session;
      try {
        await save(draftPayload(draft, today, untitled), draft);
      } catch (error) {
        if (!current()) return "stale";
        set({ draft: state.draft, saving: false, error: error instanceof Error ? error.message : String(error) });
        return "failed";
      }
      if (!current()) return "stale";
      set({ draft: null, saving: false, error: null });
      return "saved";
    },

    destroy() {
      alive = false;
      set({ draft: null, saving: false, error: null });
    },
  };
}
