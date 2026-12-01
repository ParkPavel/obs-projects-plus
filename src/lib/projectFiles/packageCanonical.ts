import type { ProjectDefinition } from "src/settings/settings";
import { resolveProject } from "src/settings/v4/settings";
import { emptyDashboardConfig, migrateTableConfig } from "src/ui/views/Dashboard/migration";
import { checkProjectCoreJson } from "./projectCoreCheck";

/** Deterministic runtime canonicalization, only after the original shape passes validation. */
export function canonicalPackageProject(input: ProjectDefinition): ProjectDefinition {
  const copy = JSON.parse(JSON.stringify(input)) as ProjectDefinition & { path?: unknown };
  // Earlier demo exports duplicated the authoritative folder path at the root.
  // Only an exact redundant value can be dropped without changing meaning.
  if (typeof copy.path === "string" && copy.dataSource?.kind === "folder" && copy.dataSource.config?.path === copy.path) delete copy.path;
  if (checkProjectCoreJson(JSON.stringify(copy)).issues.length) return copy;
  return resolveProject({ ...copy, views: copy.views.map(view => {
    if (view.type !== "table") return view;
    const config = view.config;
    if (Array.isArray(config['widgets']) && typeof config['layoutVersion'] === "number") return { ...view, type: "dashboard" };
    // Exactly empty pages stay empty. A scoped fixed identity keeps repeated
    // previews stable; the ordinary import identity allocator remaps it later.
    return { ...view, type: "dashboard", config: { ...(Object.keys(config).length ? migrateTableConfig(config, "legacy-table") : emptyDashboardConfig()) } };
  }) });
}
