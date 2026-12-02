import { TFile } from "obsidian";
type Plugin = import("obsidian").Plugin;
import { loadAppLocal, saveAppLocal } from "src/lib/appStorage";
import { installReminders } from "../reminders";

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
