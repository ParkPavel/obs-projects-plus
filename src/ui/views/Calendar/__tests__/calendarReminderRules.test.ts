import { TFile } from "obsidian";
import { get } from "svelte/store";
import { resolveExternalFrame } from "src/lib/externalFrameResolver";
import { DataFieldType } from "src/lib/dataframe/dataframe";
import { settings } from "src/lib/stores/settings";
import { DEFAULT_PROJECT, DEFAULT_SETTINGS } from "src/settings/settings";
import { collectCalendarReminders } from "../calendarReminderRules";
import { calendarReminderScope } from "../calendarReminderScope";
type App = import("obsidian").App;
type ProjectDefinition = import("src/settings/settings").ProjectDefinition;

jest.mock("src/lib/externalFrameResolver", () => ({ resolveExternalFrame: jest.fn() }));

afterEach(() => settings.set(DEFAULT_SETTINGS));

it("filters the saved calendar and uses the earliest eligible rule for a note in two views", async () => {
  const project: ProjectDefinition = {
    ...DEFAULT_PROJECT,
    id: "events",
    name: "Events",
    views: [
      { id: "closer", name: "Team", type: "calendar", config: { reminderLeadMinutes: 5, timezone: "UTC" }, colors: { conditions: [] }, sort: { criteria: [] },
        filter: { conditions: [{ field: "status", operator: "is", value: "active", enabled: true }] } },
      { id: "earlier", name: "Upcoming", type: "calendar", config: { reminderLeadMinutes: 15, timezone: "UTC" }, colors: { conditions: [] }, sort: { criteria: [] },
        filter: { conditions: [{ field: "status", operator: "is", value: "active", enabled: true }] } },
    ],
  };
  settings.set({ ...get(settings), projects: [project] });
  const frame = {
    fields: [{ name: "status", type: DataFieldType.String, repeated: false, derived: false, identifier: false }],
    records: [
      { id: "yes.md", values: { startDate: "2026-12-05", startTime: "12:00", status: "active" } },
      { id: "no.md", values: { startDate: "2026-12-05", startTime: "12:00", status: "archived" } },
      { id: "all-day.md", values: { startDate: "2026-12-05", status: "active" } },
    ],
  };
  jest.mocked(resolveExternalFrame).mockResolvedValue(frame);
  const app = {
    vault: { getAbstractFileByPath: (path: string) => Object.assign(Object.create(TFile.prototype), { path }) },
    metadataCache: { getFileCache: (file: { path: string }) => ({ frontmatter: frame.records.find(record => record.id === file.path)?.values }) },
  } as unknown as App;
  const expected = [
    { path: "yes.md", at: Date.parse("2026-12-05T11:45:00Z"), state: "scheduled", calendar: "Upcoming",
      event: { dateField: "startDate", timeField: "startTime", timezone: "UTC", beforeMinutes: 15, writeFormat: "YYYY-MM-DD" } },
  ];
  expect(await collectCalendarReminders(app, Date.parse("2026-12-05T11:00:00Z"))).toEqual(expected);
  expect(await collectCalendarReminders(app, Date.parse("2026-12-05T11:50:00Z"))).toEqual(expected);
});

it("stops a superseded calendar scan after yielding without publishing partial results", async () => {
  const project: ProjectDefinition = {
    ...DEFAULT_PROJECT, id: "events", name: "Events",
    views: [{ id: "day", name: "Day", type: "calendar", config: { reminderLeadMinutes: 15, timezone: "UTC" },
      colors: { conditions: [] }, sort: { criteria: [] }, filter: { conditions: [] } }],
  };
  settings.set({ ...DEFAULT_SETTINGS, projects: [project] });
  const values = { date: "2026-12-05", startTime: "12:00" };
  jest.mocked(resolveExternalFrame).mockResolvedValue({
    fields: [], records: Array.from({ length: 1_000 }, (_, i) => ({ id: `Event-${i}.md`, values })),
  });
  const read = jest.fn(() => ({ frontmatter: values }));
  const app = {
    vault: { getAbstractFileByPath: (path: string) => Object.assign(Object.create(TFile.prototype), { path }) },
    metadataCache: { getFileCache: read },
  } as unknown as App;
  let elapsed = 0;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => elapsed += 7);
  let current = true;
  const retire = setTimeout(() => { current = false; }, 0);
  try {
    expect(await collectCalendarReminders(app, Date.parse("2026-12-05T11:00:00Z"), () => current)).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    clearTimeout(retire);
    clock.mockRestore();
  }

  const folderProject: ProjectDefinition = {
    ...project, dataSource: { kind: "folder", config: { path: "Events", recursive: true } },
  };
  expect(calendarReminderScope(app, { ...DEFAULT_SETTINGS, projects: [folderProject] }).includes("Archive/Note.md")).toBe(false);
  const tagged: ProjectDefinition = {
    ...folderProject, additionalSources: [{ kind: "tag", config: { tag: "#visit", hierarchy: false } }],
  };
  expect(calendarReminderScope(app, { ...DEFAULT_SETTINGS, projects: [tagged] }).includes("Archive/Note.md")).toBe(true);
});
