import { validEventBinding, type EventReminderBinding } from "./eventTime";
import { validSharedRevision, type SharedReminderIssue, type SharedReminderRevision } from "./sharedReminder";

export type ReminderState = "scheduled" | "due" | "missed";

export interface LocalReminder {
  path: string;
  at: number;
  state: ReminderState;
  event?: EventReminderBinding;
  unavailable?: true;
  shared?: SharedReminderRevision;
  sharedIssue?: SharedReminderIssue;
  calendar?: string;
}

export function readReminders(stored: string | null): LocalReminder[] {
  if (!stored || stored.length > 1024 * 1024) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    const valid = (parsed as unknown[]).filter((row): row is LocalReminder => {
      if (!row || typeof row !== "object") return false;
      const { path, at, state, event, unavailable, shared, sharedIssue, calendar } = row as Partial<LocalReminder>;
      return typeof path === "string" && path.length > 0 && typeof at === "number" &&
        Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000 &&
        (state === "scheduled" || state === "due" || state === "missed") &&
        (event === undefined || validEventBinding(event)) && (unavailable === undefined || unavailable === true && event !== undefined) &&
        (shared === undefined || validSharedRevision(shared)) &&
        (calendar === undefined || typeof calendar === "string" && calendar.length <= 512 && event !== undefined && shared === undefined) &&
        (sharedIssue === undefined || shared !== undefined && ["missing", "conflict", "cancelled"].includes(sharedIssue));
    });
    return [...new Map(valid.map(rule => [rule.path, rule])).values()].slice(0, 500);
  } catch {
    return [];
  }
}
export function reconcileEventReminder(rule: LocalReminder, start: number | undefined, now: number): LocalReminder {
  if (!rule.event) return rule;
  if (start === undefined) return rule.unavailable ? rule : { ...rule, unavailable: true };
  const at = start - rule.event.beforeMinutes * 60000;
  if (at === rule.at && !rule.unavailable) return rule;
  const { unavailable: _unavailable, ...active } = rule;
  if (at === rule.at) return active.state === "scheduled" && at <= now ? { ...active, state: "missed" } : active;
  return { ...active, at, state: at > now ? "scheduled" : "missed" };
}

export function transitionReminders(
  reminders: readonly LocalReminder[], now: number, canDeliver: boolean,
  isReady: (reminder: LocalReminder) => boolean = () => true,
) {
  const due: LocalReminder[] = [];
  const rows = reminders.map((rule): LocalReminder => {
    if (rule.unavailable || rule.sharedIssue || rule.state !== "scheduled" || rule.at > now || !isReady(rule)) return rule;
    const state = canDeliver && now - rule.at <= 60000 ? "due" : "missed";
    const changed = { ...rule, state } as const;
    due.push(changed);
    return changed;
  });
  return { rows, changed: due.length > 0, deliver: due.filter(rule => rule.state === "due") };
}
