export type ReminderState = "scheduled" | "due" | "missed";

export interface LocalReminder {
  path: string;
  at: number;
  state: ReminderState;
}

export function readReminders(stored: string | null): LocalReminder[] {
  if (!stored || stored.length > 1024 * 1024) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    const valid = (parsed as unknown[]).filter((row): row is LocalReminder => {
      if (!row || typeof row !== "object") return false;
      const { path, at, state } = row as Partial<LocalReminder>;
      return typeof path === "string" && path.length > 0 && typeof at === "number" &&
        Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000 &&
        (state === "scheduled" || state === "due" || state === "missed");
    });
    return [...new Map(valid.map(rule => [rule.path, rule])).values()].slice(0, 500);
  } catch {
    return [];
  }
}
export function transitionReminders(reminders: readonly LocalReminder[], now: number, canDeliver: boolean) {
  const due: LocalReminder[] = [];
  const rows = reminders.map((rule): LocalReminder => {
    if (rule.state !== "scheduled" || rule.at > now) return rule;
    const state = canDeliver && now - rule.at <= 60000 ? "due" : "missed";
    const changed = { ...rule, state } as const;
    due.push(changed);
    return changed;
  });
  return { rows, changed: due.length > 0, deliver: due.filter(rule => rule.state === "due") };
}
