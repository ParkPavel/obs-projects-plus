import { TFile } from "obsidian";
type Plugin = import("obsidian").Plugin;
import { loadAppLocal, saveAppLocal } from "src/lib/appStorage";
import { installReminders } from "../reminders";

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
