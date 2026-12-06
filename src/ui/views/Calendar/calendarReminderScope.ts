import type { App } from "obsidian";
import { FolderDataSource } from "src/lib/datasources/folder/datasource";
import { ObsidianFileSystem } from "src/lib/filesystem/obsidian/filesystem";
import { validReminderMinutes } from "src/lib/reminders/eventTime";
import type { LatestProjectsPluginSettings, ProjectDefinition } from "src/settings/settings";

export function calendarReminderViews(project: ProjectDefinition) {
  return project.views.filter(view => view.type === "calendar" &&
    validReminderMinutes(view.config?.["reminderLeadMinutes"]));
}

/** Folder-only projects with local fields cannot change when an unrelated note is edited. */
export function calendarReminderScope(app: App, { projects, preferences }: LatestProjectsPluginSettings) {
  const owners = projects.filter(project => calendarReminderViews(project).length > 0);
  const sources: FolderDataSource[] = [];
  const fileSystem = new ObsidianFileSystem(app);
  for (const project of owners) {
    if (Object.values(project.fieldConfig).some(field => field.relation || field.rollup || field.formula ||
      field.type === "relation" || field.type === "formula" || field.type === "rollup")) {
      return { enabled: true, includes: () => true };
    }
    for (const source of [project.dataSource, ...(project.additionalSources ?? [])]) {
      if (source.kind !== "folder") return { enabled: true, includes: () => true };
      sources.push(new FolderDataSource(fileSystem, { ...project, dataSource: source }, preferences));
    }
  }
  return { enabled: sources.length > 0, includes: (path: string) => sources.some(source => source.includes(path)) };
}
