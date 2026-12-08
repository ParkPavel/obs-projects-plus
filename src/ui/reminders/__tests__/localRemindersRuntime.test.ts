import { TFile } from "obsidian";
type Plugin = import("obsidian").Plugin;
import { loadAppLocal, saveAppLocal } from "src/lib/appStorage";
import { SHARED_REMINDER_KEY } from "src/lib/reminders/sharedReminder";
import { installReminders } from "../reminders";
import { get } from "svelte/store";
import { settings } from "src/lib/stores/settings";
import { DEFAULT_PROJECT } from "src/settings/settings";
import { collectCalendarReminders } from "src/ui/views/Calendar/calendarReminderRules";

jest.mock("obsidian", () => ({
  ...jest.requireActual<typeof import("src/__mocks__/obsidian")>("src/__mocks__/obsidian"),
  getFrontMatterInfo: (json: string) => ({ exists: true, frontmatter: json }),
  parseYaml: (json: string): unknown => JSON.parse(json) as unknown,
}));
jest.mock("src/lib/appStorage", () => ({
  loadAppLocal: jest.fn(),
  saveAppLocal: jest.fn(),
}));
jest.mock("src/ui/components/fields/DateField.svelte", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("src/ui/views/Calendar/calendarReminderRules", () => ({ collectCalendarReminders: jest.fn() }));

it("keeps a calendar alert silent when its rule changes during the final vault read", async () => {
  const previous = get(settings);
  jest.useFakeTimers();
  jest.mocked(saveAppLocal).mockClear();
  const unregister: Array<() => void> = [];
  try {
    const now = Date.UTC(2026, 11, 4, 12);
    jest.setSystemTime(now);
    const path = "Visit.md";
    const file = Object.assign(Object.create(TFile.prototype) as object, { path });
    const row = {
      path, state: "scheduled" as const, calendar: "Day", at: now + 10_000,
      event: { dateField: "date", timezone: "UTC", beforeMinutes: 0 },
    };
    const project = { ...DEFAULT_PROJECT, id: "p", name: "Visits", views: [
      { id: "calendar", name: "Day", type: "calendar", config: { reminderLeadMinutes: 0 },
        filter: { conditions: [] }, colors: { conditions: [] }, sort: { criteria: [] } },
    ], dataSource: { kind: "folder" as const, config: { path: "", recursive: false } } };
    settings.set({ ...previous, projects: [project] });
    jest.mocked(collectCalendarReminders).mockClear().mockResolvedValue([row]);
    jest.mocked(loadAppLocal).mockReturnValue(null);
    let readDone!: (data: string) => void;
    let focus!: () => void;
    let metadataChanged!: (file: { path: string }, data: string) => void;
    const read = jest.fn(() => new Promise<string>(resolve => { readDone = resolve; }));
    installReminders({
      app: {
        workspace: { containerEl: document.body, onLayoutReady: (run: () => void) => run() },
        vault: { getAbstractFileByPath: () => file, on: jest.fn(), read },
        metadataCache: { on: (_type: string, run: typeof metadataChanged) => { metadataChanged = run; } },
      },
      registerInterval: jest.fn(),
      registerDomEvent: (_target: unknown, type: string, run: () => void) => { if (type === "focus") focus = run; },
      registerEvent: jest.fn(),
      register: (cleanup: () => void) => unregister.push(cleanup),
    } as unknown as Plugin);
    await jest.advanceTimersByTimeAsync(5000);
    expect(saveAppLocal).toHaveBeenLastCalledWith("local-reminders.v1", JSON.stringify([row]));
    focus();
    await jest.advanceTimersByTimeAsync(0);
    expect(collectCalendarReminders).toHaveBeenCalledTimes(1);
    const unrelated = { path: "Archive/Old.md" };
    for (let edit = 0; edit < 200; edit++) metadataChanged(unrelated, "");
    await jest.advanceTimersByTimeAsync(5_000);
    expect(collectCalendarReminders).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    settings.set({ ...previous, projects: [] });
    readDone(JSON.stringify({ date: new Date(row.at).toISOString() }));
    await jest.advanceTimersByTimeAsync(5000);
    expect(saveAppLocal).toHaveBeenLastCalledWith("local-reminders.v1", "[]");
    expect(jest.mocked(saveAppLocal).mock.calls.some(([, value]) => value?.includes('"state":"due"'))).toBe(false);
  } finally {
    unregister.forEach(cleanup => cleanup());
    settings.set(previous);
    jest.useRealTimers();
  }
});

it("keeps the running reminder bound through rename and retires expired items after restart", () => {
  jest.useFakeTimers();
  try {
    const at = Date.now();
    const file = Object.assign(Object.create(TFile.prototype) as object, {
      path: "After/Event.md",
      name: "Event.md",
    });
    jest.mocked(loadAppLocal).mockImplementation(key => key === "local-reminders.v1" ?
      JSON.stringify([
        { path: "Old/Expired.md", at: at - 1000, state: "scheduled" },
        { path: "Before/Event.md", at: at + 5000, state: "scheduled" },
      ]) : null);
    const renameListeners: ((file: { path: string }, oldPath: string) => void)[] = [];
    const plugin = {
      app: {
        workspace: { containerEl: document.body },
        vault: {
          getAbstractFileByPath: (path: string) => path === file.path ? file : null,
          on: (event: string, callback: (file: { path: string }, oldPath: string) => void) => {
            if (event === "rename") renameListeners.push(callback);
          },
        },
      },
      registerInterval: jest.fn(),
      registerDomEvent: jest.fn(),
      registerEvent: jest.fn(),
      register: jest.fn(),
    };
    installReminders(plugin as unknown as Plugin);
    renameListeners[0]?.({ path: "After" }, "Before");
    jest.advanceTimersByTime(5000);
    expect(saveAppLocal).toHaveBeenLastCalledWith("local-reminders.v1", JSON.stringify([
      { path: "Old/Expired.md", at: at - 1000, state: "missed" },
      { path: "After/Event.md", at: at + 5000, state: "due" },
    ]));
    const writes = jest.mocked(saveAppLocal).mock.calls.length;
    jest.advanceTimersByTime(5000);
    expect(saveAppLocal).toHaveBeenCalledTimes(writes);
  } finally {
    jest.useRealTimers();
  }
});

it("checks the live file before firing and follows a date through deletion and restoration", async () => {
  jest.useFakeTimers();
  jest.mocked(saveAppLocal).mockClear();
  try {
    const base = Date.parse("2026-12-02T10:00:00Z");
    jest.setSystemTime(base);
    const path = "Event.md";
    const file = Object.assign(Object.create(TFile.prototype) as object, { path, name: path });
    const event = { dateField: "date", timezone: "UTC", beforeMinutes: 0 };
    const rule = { path, state: "scheduled", at: base + 5000, event };
    let note = JSON.stringify({ date: "2026-12-02T10:00:20Z" });
    const changed: ((file: object, data: string) => void)[] = [];
    jest.mocked(loadAppLocal).mockImplementation(key => key === "local-reminders.v1" ? JSON.stringify([rule]) : null);
    const plugin = {
      app: {
        workspace: { containerEl: document.body },
        vault: {
          on: jest.fn(),
          getAbstractFileByPath: (value: string) => value === path ? file : null,
          read: jest.fn(() => Promise.resolve(note)),
        },
        metadataCache: { on: (_event: string, callback: (file: object, data: string) => void) => changed.push(callback) },
      },
      registerInterval: jest.fn(),
      registerDomEvent: jest.fn(),
      registerEvent: jest.fn(),
      register: jest.fn(),
    };
    installReminders(plugin as unknown as Plugin);
    await jest.advanceTimersByTimeAsync(5000);
    const moved = { ...rule, at: base + 20000 };
    expect(saveAppLocal).toHaveBeenLastCalledWith("local-reminders.v1", JSON.stringify([moved]));
    note = "{}";
    changed[0]?.(file, note);
    expect(saveAppLocal).toHaveBeenLastCalledWith("local-reminders.v1", JSON.stringify([{ ...moved, unavailable: true }]));
    await jest.advanceTimersByTimeAsync(20000);
    note = JSON.stringify({ date: "2026-12-02T10:00:35Z" });
    changed[0]?.(file, note);
    const restored = { ...rule, at: base + 35000 };
    expect(saveAppLocal).toHaveBeenLastCalledWith("local-reminders.v1", JSON.stringify([restored]));
    await jest.advanceTimersByTimeAsync(10000);
    expect(saveAppLocal).toHaveBeenLastCalledWith("local-reminders.v1", JSON.stringify([{ ...restored, state: "due" }]));
    const writes = jest.mocked(saveAppLocal).mock.calls.length;
    await jest.advanceTimersByTimeAsync(5000);
    expect(saveAppLocal).toHaveBeenCalledTimes(writes);
  } finally {
    jest.useRealTimers();
  }
});

it("reads a synced cancellation at delivery time even before Obsidian reports a metadata change", async () => {
  jest.useFakeTimers();
  jest.mocked(saveAppLocal).mockClear();
  try {
    const path = "Shared.md";
    const at = Date.now() + 5000;
    const id = "00000000-0000-4000-8000-000000000001";
    const rule = { path, at, state: "scheduled", shared: { id, revision: 1, change: id } };
    const cancellation = { id, revision: 2, change: "00000000-0000-4000-8000-000000000002" };
    const file = Object.assign(Object.create(TFile.prototype) as object, { path, name: path });
    const read = jest.fn(() => Promise.resolve(JSON.stringify({
      [SHARED_REMINDER_KEY]: JSON.stringify({ ...cancellation, kind: "cancelled", version: 1 }),
    })));
    jest.mocked(loadAppLocal).mockImplementation(key => key === "local-reminders.v1" ? JSON.stringify([rule]) : null);
    const plugin = {
      app: {
        workspace: { containerEl: document.body },
        vault: { on: jest.fn(), getAbstractFileByPath: () => file, read },
      },
      registerInterval: jest.fn(),
      registerDomEvent: jest.fn(),
      registerEvent: jest.fn(),
      register: jest.fn(),
    };
    installReminders(plugin as unknown as Plugin);
    await jest.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(saveAppLocal).toHaveBeenCalledTimes(1);
    expect(saveAppLocal).toHaveBeenLastCalledWith("local-reminders.v1", JSON.stringify([
      { path, at, state: "missed", shared: cancellation, sharedIssue: "cancelled" },
    ]));
    await jest.advanceTimersByTimeAsync(5000);
    expect(saveAppLocal).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it("pauses a shared rule through file replacement and ignores metadata from the removed file", async () => {
  jest.useFakeTimers();
  jest.mocked(saveAppLocal).mockClear();
  try {
    const start = Date.now();
    const path = "Sync/Shared.md";
    const id = "00000000-0000-4000-8000-000000000001";
    const change = "00000000-0000-4000-8000-000000000002";
    const original = { path, at: start + 5000, state: "scheduled", shared: { id, revision: 1, change: id } };
    const oldFile = Object.assign(Object.create(TFile.prototype) as object, { path, name: "Shared.md" });
    const replacement = Object.assign(Object.create(TFile.prototype) as object, { path, name: "Shared.md" });
    let currentFile: object | null = oldFile;
    const removed: ((file: { path: string }) => void)[] = [];
    const changed: ((file: object, data: string) => void)[] = [];
    const stored = () => JSON.parse(jest.mocked(saveAppLocal).mock.lastCall?.[1] ?? "[]") as unknown;
    const noteWith = (rule: object) => JSON.stringify({ [SHARED_REMINDER_KEY]: JSON.stringify(rule) });
    const next = { version: 1, id, revision: 2, change, kind: "fixed", at: start + 20000 };
    const note = noteWith(next);
    jest.mocked(loadAppLocal).mockImplementation(key => key === "local-reminders.v1" ? JSON.stringify([
      original, { path: "Sync/Local.md", at: start + 5000, state: "scheduled" },
    ]) : null);
    installReminders({
      app: {
        workspace: { containerEl: document.body },
        vault: {
          on: (event: string, callback: (file: { path: string }) => void) => { if (event === "delete") removed.push(callback); },
          getAbstractFileByPath: (value: string) => value === path ? currentFile : null,
          read: jest.fn(() => Promise.resolve(note)),
        },
        metadataCache: { on: (_event: string, callback: (file: object, data: string) => void) => changed.push(callback) },
      },
      registerInterval: jest.fn(), registerDomEvent: jest.fn(), registerEvent: jest.fn(), register: jest.fn(),
    } as unknown as Plugin);
    currentFile = null;
    removed[0]?.({ path: "Sync" });
    expect(stored()).toEqual([{ ...original, sharedIssue: "missing" }]);
    await jest.advanceTimersByTimeAsync(5000);
    expect(stored()).toEqual([{ ...original, sharedIssue: "missing" }]);
    currentFile = replacement;
    changed[0]?.(replacement, noteWith({ ...next, id: change }));
    changed[0]?.(oldFile, note);
    expect(stored()).toEqual([{ ...original, sharedIssue: "missing" }]);
    changed[0]?.(replacement, note);
    const restored = { ...original, at: next.at, shared: { id, revision: 2, change } };
    expect(stored()).toEqual([restored]);
    await jest.advanceTimersByTimeAsync(15000);
    expect(stored()).toEqual([{ ...restored, state: "due" }]);
  } finally {
    jest.useRealTimers();
  }
});
