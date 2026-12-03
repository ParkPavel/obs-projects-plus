import { TFile } from "obsidian";
import { get } from "svelte/store";
import { resolveExternalFrame } from "src/lib/externalFrameResolver";
import { DataFieldType } from "src/lib/dataframe/dataframe";
import { settings } from "src/lib/stores/settings";
import { DEFAULT_PROJECT, DEFAULT_SETTINGS } from "src/settings/settings";
import { collectCalendarReminders } from "../calendarReminderRules";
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
