import { get } from "svelte/store";
import { TFile, type App } from "obsidian";
import { DataFieldType, type DataField, type DataRecord } from "src/lib/dataframe/dataframe";
import { getAPI } from "src/lib/datasources/dataview/host";
import { resolveExternalFrame, type ResolveContext } from "src/lib/externalFrameResolver";
import { applyFilter } from "src/lib/engine/filterEvaluator";
import { ObsidianFileSystem } from "src/lib/filesystem/obsidian/filesystem";
import { eventStart, validReminderMinutes, type EventTimeMapping } from "src/lib/reminders/eventTime";
import type { LocalReminder } from "src/lib/reminders/localReminders";
import { calendarHistoryAge } from "src/lib/reminders/calendarDelivery";
import { settings } from "src/lib/stores/settings";
import { calendarRecordDates } from "./calendarRecordDates";
import type { CalendarConfig } from "./types";
import { calendarReminderViews } from "./calendarReminderScope";

export function calendarEventReminderMapping(
  record: DataRecord, config: CalendarConfig | undefined, fields: readonly DataField[], writeFormat?: string,
): EventTimeMapping | undefined {
  return prepareReminderMapping(config, fields, writeFormat)(record);
}

function prepareReminderMapping(
  config: CalendarConfig | undefined, fields: readonly DataField[], writeFormat?: string,
): (record: DataRecord) => EventTimeMapping | undefined {
  const dateFields = fields.filter(f => f.type === DataFieldType.Date && !f.repeated);
  const fallback = ["startDate", "date", "deadline", "dueDate"]
    .find(key => dateFields.some(field => field.name === key)) ?? dateFields[0]?.name;
  const derived = new Set(fields.filter(field => field.derived).map(field => field.name));
  return record => {
    const dates = calendarRecordDates(record, config, writeFormat, fallback);
    const dateField = dates.startDate ? dates.startField : dates.endField;
    if (!dateField || dateField === "name" || derived.has(dateField)) return;
    const timeField = (!dates.startDate && config?.endTimeField) || config?.startTimeField || "startTime";
    if (derived.has(timeField)) return;
    return { dateField, timeField, timezone: config?.timezone ?? "local", ...(writeFormat && { writeFormat }) };
  };
}

export async function collectCalendarReminders(
  app: App, now: number, isCurrent: () => boolean = () => true,
): Promise<LocalReminder[]> {
  const { projects, preferences } = get(settings);
  const deps = { projects, preferences, fileSystem: new ObsidianFileSystem(app), dataviewApi: getAPI(app), app };
  const snapshot: ResolveContext = { trail: [], acquired: new Map() };
  const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const candidates = new Map<string, { start: number; reminder: LocalReminder }>();
  const cachedProperties = new Map<string, Record<string, unknown> | undefined>();
  const owners = projects.map(project => ({
    project,
    views: calendarReminderViews(project),
  })).filter(owner => owner.views.length);
  for (const { project, views } of owners) {
    if (!isCurrent()) return [];
    const frame = await resolveExternalFrame(project.id, deps, snapshot);
    if (!isCurrent()) return [];
    if (!frame) continue;
    for (const view of views) {
      const config = view.config as CalendarConfig;
      const beforeMinutes = config.reminderLeadMinutes;
      if (!validReminderMinutes(beforeMinutes)) continue;
      const mapReminder = prepareReminderMapping(config, frame.fields, project.dateFormat?.writeFormat);
      let sliceStarted = performance.now();
      for (const record of applyFilter(frame, view.filter).records) {
        if (performance.now() - sliceStarted >= 12) {
          await new Promise<void>(resolve => window.setTimeout(resolve, 0));
          if (!isCurrent()) return [];
          sliceStarted = performance.now();
        }
        if (!record.id.toLowerCase().endsWith(".md")) continue;
        if (!cachedProperties.has(record.id)) {
          const file = app.vault.getAbstractFileByPath(record.id);
          const frontmatter = file instanceof TFile ? app.metadataCache.getFileCache(file)?.frontmatter : undefined;
          cachedProperties.set(record.id, frontmatter);
        }
        const properties = cachedProperties.get(record.id);
        if (!properties) continue;
        const mapping = mapReminder(record);
        if (!mapping) continue;
        const start = eventStart(mapping, properties, localTimeZone);
        if (start === undefined || start < now - calendarHistoryAge) continue;
        const at = start - beforeMinutes * 60_000;
        const previous = candidates.get(record.id);
        // Keep a single lead time per event even when its first alert has fired.
        // Notes projected with different event dates favor an upcoming event.
        if (previous) {
          const previousFuture = previous.start >= now, candidateFuture = start >= now;
          if (previousFuture === candidateFuture ? previous.reminder.at <= at : previousFuture) continue;
        }
        candidates.set(record.id, {
          start, reminder: {
            path: record.id, at, state: "scheduled", event: { ...mapping, beforeMinutes },
            calendar: view.name,
          },
        });
      }
    }
  }
  return [...candidates.values()].map(({ reminder }) => reminder).sort((a, b) => {
    const aFuture = a.at > now, bFuture = b.at > now;
    return aFuture === bFuture ? a.at - b.at : aFuture ? -1 : 1;
  });
}
