import { TextEncoder } from "node:util";
import { DEFAULT_PROJECT, DEFAULT_VIEW, DEFAULT_SETTINGS, migrateSettings } from "src/settings/settings";
import { canonicalPackageProject } from "../packageCanonical";
import { checkPackageGraph } from "../packageGraphCheck";

const saved = window.TextEncoder;
beforeAll(() => Object.defineProperty(window, "TextEncoder", { value: TextEncoder, configurable: true }));
afterAll(() => Object.defineProperty(window, "TextEncoder", { value: saved, configurable: true }));
test("historical table settings become a stable scoped data-table widget before identity remapping", () => {
  const project = { ...DEFAULT_PROJECT, id: "p", name: "P", views: [{ ...DEFAULT_VIEW, id: "v", name: "Table", type: "table", config: { fieldConfig: { Name: { width: 100, pinned: true } }, sortField: "Name", sortAsc: false, orderFields: ["Name"] } }] };
  const before = JSON.stringify(project), a = canonicalPackageProject(project), b = canonicalPackageProject(project);
  expect(a).toEqual(b); expect(a.views[0]!.type).toBe("dashboard");
  expect(a.views[0]!.config['table']).toMatchObject(project.views[0]!.config);
  expect(a.views[0]!.config['widgets']).toEqual([expect.objectContaining({ id: "legacy-table", type: "data-table" })]);
  expect(checkPackageGraph([a]).issues).toEqual([]); expect(checkPackageGraph([a]).coreChecks[0]!.check.issues).toEqual([]);
  expect(JSON.stringify(project)).toBe(before);
});
test("exactly empty pages stay empty; unsupported legacy keys remain diagnostic and lossless", () => {
  const project = { ...DEFAULT_PROJECT, id: "p", name: "P", views: [{ ...DEFAULT_VIEW, id: "v", name: "Page", type: "table", config: {} }] };
  expect(canonicalPackageProject(project).views[0]!.config['widgets']).toEqual([]);
  const unknown = { ...project, views: [{ ...project.views[0]!, config: { futureOption: 1 } }] };
  expect(canonicalPackageProject(unknown)).toEqual(unknown);
  expect(checkPackageGraph([canonicalPackageProject(unknown)]).coreChecks[0]!.check.issues.length).toBeGreaterThan(0);
});

test("legacy demos may repeat their folder path, while a conflicting path remains diagnostic", () => {
  const project = { ...DEFAULT_PROJECT, id: "tracker", name: "Tracker", path: "Demo/Tracker", dataSource: { kind: "folder" as const, config: { path: "Demo/Tracker", recursive: false } } };
  const copy = canonicalPackageProject(project);
  expect(copy).not.toHaveProperty("path");
  expect(project.path).toBe("Demo/Tracker");
  expect(checkPackageGraph([copy]).coreChecks[0]!.check.issues).toEqual([]);
  const conflicting = canonicalPackageProject({ ...project, path: "Other" } as typeof project);
  expect(checkPackageGraph([conflicting]).coreChecks[0]!.check.issues).toContainEqual({ location: ["path"], code: "unknown-field" });
});

test("validated package projects persist in the same shape used on plugin reload", () => {
  const project = { ...DEFAULT_PROJECT, id: "p", name: "P" };
  const imported = canonicalPackageProject(project);
  expect(imported.autosave).toBe(true);
  const candidate = { ...DEFAULT_SETTINGS, projects: [imported] };
  const reopened = migrateSettings(JSON.parse(JSON.stringify(candidate)));
  expect(reopened._tag).toBe("Right");
  if (reopened._tag === "Right") expect(reopened.right.projects).toEqual([imported]);
});
