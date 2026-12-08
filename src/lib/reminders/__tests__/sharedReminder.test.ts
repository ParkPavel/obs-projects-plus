import { adoptSharedReminder, readSharedReminder, reconcileSharedReminder, reviseSharedReminder, SHARED_REMINDER_KEY } from "../sharedReminder";
import { readReminders, transitionReminders } from "../localReminders";

const identifier = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const createTokens = () => {
  let sequence = 0;
  return () => identifier(++sequence);
};

it("synchronizes postponement and cancellation across only the subscribed devices", () => {
  const token = createTokens();
  const original = reviseSharedReminder(undefined, { kind: "fixed", at: 1000 }, token);
  const path = "Event.md";
  const primary = adoptSharedReminder(path, original, {}, 20);
  const secondary = adoptSharedReminder(path, original, {}, 20);
  const localOnly = { path, at: 1100, state: "scheduled" as const };
  const moved = reviseSharedReminder(original, { kind: "fixed", at: 2000 }, token);
  const note = { [SHARED_REMINDER_KEY]: JSON.stringify(moved) };
  const first = reconcileSharedReminder(primary, note, 1000);
  const second = reconcileSharedReminder(secondary, note, 1000);
  expect(first.at).toBe(2000);
  expect(second).toEqual(first);
  expect(reconcileSharedReminder(localOnly, note, 1000)).toBe(localOnly);
  expect(transitionReminders([first, second], 1000, true).deliver).toEqual([]);
  const cancelled = reviseSharedReminder(moved, { kind: "cancelled" }, token);
  const stopped = reconcileSharedReminder(second, { [SHARED_REMINDER_KEY]: JSON.stringify(cancelled) }, 1500);
  expect(stopped.sharedIssue).toBe("cancelled");
  expect(transitionReminders([stopped], 2000, true).deliver).toEqual([]);
  expect(readReminders(JSON.stringify([stopped]))).toEqual([stopped]);
  expect(reconcileSharedReminder(stopped, note, 1501).sharedIssue).toBe("conflict");
});

it("pauses different tokens with the same revision, copied identities, and missing rules", () => {
  const token = createTokens();
  const original = reviseSharedReminder(undefined, { kind: "fixed", at: 1000 }, token);
  const local = adoptSharedReminder("Event.md", original, {}, 100);
  const issue = (value: unknown) =>
    reconcileSharedReminder(local, { [SHARED_REMINDER_KEY]: value }, 200).sharedIssue;
  expect(issue(JSON.stringify({ ...original, change: identifier(99) }))).toBe("conflict");
  expect(issue(JSON.stringify({ ...original, id: identifier(99) }))).toBe("missing");
  expect(issue("{broken")).toBe("missing");
  expect(issue(undefined)).toBe("missing");
  const updated = reviseSharedReminder(original, { kind: "fixed", at: 1500 }, token, { ...original, revision: 7 });
  expect(updated.revision).toBe(8);
});

it("recalculates event rules from the note and never replays an occurrence when an edit keeps its time", () => {
  const token = createTokens();
  const baseline = Date.parse("2026-12-02T10:00:00Z");
  const rule = reviseSharedReminder(undefined, {
    kind: "event", event: { dateField: "date", timezone: "UTC", beforeMinutes: 0 },
  }, token);
  const note = { date: "2026-12-02T10:01:00Z", [SHARED_REMINDER_KEY]: JSON.stringify(rule) };
  const local = adoptSharedReminder("Event.md", rule, note, baseline);
  expect(reconcileSharedReminder(local, note, baseline + 60000)).toBe(local);
  const delivered = { ...local, state: "due" as const };
  const revised = { ...rule, revision: 2, change: token() };
  expect(reconcileSharedReminder(delivered, { ...note, [SHARED_REMINDER_KEY]: JSON.stringify(revised) }, baseline + 61000).state).toBe("due");
  const moved = reconcileSharedReminder(delivered, { ...note, date: "2026-12-02T10:02:00Z" }, baseline + 61000);
  expect(moved.at).toBe(baseline + 120000);
  expect(moved.state).toBe("scheduled");
});

it("validates file data and projects only the public schedule fields when reading it", () => {
  const token = createTokens();
  const original = reviseSharedReminder(undefined, { kind: "fixed", at: 1000 }, token);
  expect(readSharedReminder(JSON.stringify({ ...original, internal: "other note data" }))).toEqual(original);
  expect(readSharedReminder(JSON.stringify({ ...original, version: 2 }))).toBeUndefined();
  expect(readSharedReminder(JSON.stringify({ ...original, at: -1 }))).toBeUndefined();
  expect(readSharedReminder(" ".repeat(4097))).toBeUndefined();
});
