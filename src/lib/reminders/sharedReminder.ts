import { eventStart, validEventBinding, type EventReminderBinding } from "./eventTime";
import type { LocalReminder } from "./localReminders";

export const SHARED_REMINDER_KEY = "pp_reminder";

export interface SharedReminderRevision {
  id: string;
  revision: number;
  change: string;
}

export type SharedSchedule = { kind: "fixed"; at: number } |
  { kind: "event"; event: EventReminderBinding } |
  { kind: "cancelled" };

export type SharedReminder = SharedReminderRevision & SharedSchedule & { version: 1 };
export type SharedReminderIssue = "missing" | "conflict" | "cancelled";

const token = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function validSharedRevision(value: unknown): value is SharedReminderRevision {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<SharedReminderRevision>;
  return typeof row.id === "string" && token.test(row.id) &&
    typeof row.change === "string" && token.test(row.change) &&
    typeof row.revision === "number" && Number.isSafeInteger(row.revision) && row.revision >= 1;
}

export function readSharedReminder(raw: unknown): SharedReminder | undefined {
  if (typeof raw !== "string" || raw.length > 4096) return;
  try {
    const value: unknown = JSON.parse(raw);
    if (!validSharedRevision(value)) return;
    const rule = value as SharedReminder;
    if (rule.version !== 1) return;
    const { id, revision, change } = rule;
    const header = { version: 1 as const, id, revision, change };
    switch (rule.kind) {
      case "fixed":
        return Number.isSafeInteger(rule.at) && rule.at > 0 && rule.at <= 8640000000000000 ?
          { ...header, kind: "fixed", at: rule.at } : undefined;
      case "event": {
        if (!validEventBinding(rule.event)) return;
        const { dateField, timeField, timezone, writeFormat, beforeMinutes } = rule.event;
        return { ...header, kind: "event", event: {
          dateField, timezone, beforeMinutes, ...(timeField && { timeField }), ...(writeFormat && { writeFormat }),
        } };
      }
      case "cancelled":
        return { ...header, kind: "cancelled" };
    }
  } catch { return undefined; }
}

export function reviseSharedReminder(
  previous: SharedReminder | undefined, schedule: SharedSchedule, newToken: () => string,
  floor?: SharedReminderRevision,
): SharedReminder {
  const update = previous && previous.kind !== "cancelled";
  const id = update ? previous.id : newToken();
  const revision = update ? Math.max(previous.revision, floor?.id === id ? floor.revision : 0) + 1 : 1;
  return { version: 1, id, revision, change: newToken(), ...schedule };
}

function sharedFields(rule: SharedReminder): SharedReminderRevision {
  const { id, revision, change } = rule;
  return { id, revision, change };
}

export function sharedFireAt(rule: SharedReminder, note: Readonly<Record<string, unknown>>): number | undefined {
  if (rule.kind === "fixed") return rule.at;
  if (rule.kind === "event") {
    const start = eventStart(rule.event, note);
    if (start !== undefined) return Math.max(1, start - rule.event.beforeMinutes * 60000);
  }
  return undefined;
}

function withIssue(rule: LocalReminder, issue: SharedReminderIssue): LocalReminder {
  return rule.sharedIssue === issue ? rule : { ...rule, sharedIssue: issue };
}

export function adoptSharedReminder(
  path: string, rule: SharedReminder, note: Readonly<Record<string, unknown>>, now: number,
  previous?: LocalReminder,
): LocalReminder {
  const due = sharedFireAt(rule, note);
  const at = due ?? previous?.at ?? now;
  // Don't replay an occurrence which the device already delivered. A newly
  // acquired or restored past occurrence belongs in history.
  const state = previous && previous.at === at && previous.state !== "scheduled" ?
    previous.state : at > now ? "scheduled" : "missed";
  return {
    path, at, state, shared: sharedFields(rule),
    ...(rule.kind === "event" && { event: rule.event }),
    ...(rule.kind === "event" && due === undefined && { unavailable: true }),
    ...(rule.kind === "cancelled" && { sharedIssue: "cancelled" }),
  };
}

export function reconcileSharedReminder(
  local: LocalReminder, note: Readonly<Record<string, unknown>>, now: number,
): LocalReminder {
  if (!local.shared) return local;
  const next = readSharedReminder(note[SHARED_REMINDER_KEY]);
  if (!next || next.id !== local.shared.id) return withIssue(local, "missing");
  if (next.revision < local.shared.revision ||
      (next.revision === local.shared.revision && next.change !== local.shared.change)) return withIssue(local, "conflict");
  if (next.revision === local.shared.revision && !local.sharedIssue) {
    const at = sharedFireAt(next, note);
    if (next.kind === "cancelled") return withIssue(local, "cancelled");
    // Keep the state of an unchanged, due occurrence so the scheduler can
    // deliver it. Re-adoption is only needed for a real source change.
    if ((at === undefined && local.unavailable) || (at === local.at && !local.unavailable)) return local;
  }
  if (next.kind === "cancelled" && local.sharedIssue === "cancelled" && next.revision === local.shared.revision) return local;
  return adoptSharedReminder(local.path, next, note, now, local);
}
