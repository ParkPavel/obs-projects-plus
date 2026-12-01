import type {
  FieldConfig,
  FilterDefinition,
  ProjectId,
  ProjectsPluginPreferences,
  ShowCommand,
  ViewDefinition,
} from "../base/settings";
import { DEFAULT_VIEW } from "../base/settings";
import { defaultModeForFunction } from "src/lib/database/rollupMode";

/**
 * Date format preset types for convenient configuration
 */
export type DateFormatPreset = 
  | "iso"           // YYYY-MM-DD (default)
  | "us"            // MM/DD/YYYY
  | "eu"            // DD.MM.YYYY
  | "uk"            // DD/MM/YYYY
  | "japan"         // YYYY年MM月DD日
  | "custom";       // User-defined format

/**
 * Configuration for date formatting in a project
 */
export type DateFormatConfig = {
  // Format used when WRITING dates to frontmatter
  readonly writeFormat: string;              // e.g., "YYYY-MM-DD", "MM/DD/YYYY", "DD.MM.YYYY"
  
  // Optional: Format for DISPLAY (if different from write)
  readonly displayFormat?: string;           // If not set, uses writeFormat
  
  // Optional: Include time component
  readonly includeTime?: boolean;            // If true, appends time: "YYYY-MM-DD HH:mm"
  
  // Preset name (for UI convenience)
  readonly preset?: DateFormatPreset;
};

/**
 * Default date format configuration (ISO 8601)
 */
export const DEFAULT_DATE_FORMAT: DateFormatConfig = {
  writeFormat: "YYYY-MM-DD",
  preset: "iso",
};

// ============================================================================
// Agenda 2.0 Types (v3.1.0+)
// ============================================================================

/**
 * Agenda display mode
 * - 'standard': Inherits calendar view filters
 * - 'custom': User-defined lists with custom filters (future)
 */
export type AgendaMode = 'standard' | 'custom';

/**
 * Agenda icon configuration
 */
export type AgendaIcon = {
  readonly type: 'lucide' | 'emoji' | 'obsidian-icon';
  readonly value: string;
};

/**
 * Filter mode: visual (UI) or advanced (formulas)
 */
export type AgendaFilterMode = 'visual' | 'advanced';

/**
 * Filter operators for agenda custom lists
 * Comprehensive set covering all field types
 */
export type AgendaFilterOperator = 
  // Base (for all types)
  | 'is-empty'
  | 'is-not-empty'
  // String
  | 'is'
  | 'is-not'
  | 'contains'
  | 'not-contains'
  | 'starts-with'
  | 'ends-with'
  | 'regex'
  // Number
  | 'eq'
  | 'neq'
  | 'lt'
  | 'gt'
  | 'lte'
  | 'gte'
  // Boolean
  | 'is-checked'
  | 'is-not-checked'
  // Date
  | 'is-on'
  | 'is-not-on'
  | 'is-before'
  | 'is-after'
  | 'is-on-and-before'
  | 'is-on-and-after'
  | 'is-today'
  | 'is-this-week'
  | 'is-this-month'
  | 'is-this-quarter'
  | 'is-this-year'
  | 'is-past-week'
  | 'is-past-month'
  | 'is-past-year'
  | 'is-next-week'
  | 'is-next-month'
  | 'is-next-year'
  | 'is-last-n-days'
  | 'is-next-n-days'
  | 'is-overdue'
  | 'is-upcoming'
  // List/Tags
  | 'has-any-of'
  | 'has-all-of'
  | 'has-none-of'
  | 'has-keyword';

/**
 * Single filter condition for agenda custom list
 */
export type AgendaFilter = {
  readonly id: string;
  readonly field: string;
  readonly operator: AgendaFilterOperator;
  readonly value: string | number | boolean | string[] | null;
  /** Whether this filter condition is active. Defaults to true if omitted (backward compat). */
  readonly enabled?: boolean;
};

/**
 * Filter group with nested filters and groups
 * Supports complex logical structures: (A AND B) OR (C AND D)
 */
export type AgendaFilterGroup = {
  readonly id: string;
  readonly conjunction: 'AND' | 'OR';
  readonly filters: AgendaFilter[];
  readonly groups: AgendaFilterGroup[];
};

/**
 * Custom agenda list definition
 * Supports both visual (UI) and advanced (formula) filter modes
 */
export type AgendaCustomList = {
  readonly id: string;
  readonly name: string;
  readonly icon: AgendaIcon;
  readonly filterMode: AgendaFilterMode;
  // Visual mode: structured filter groups
  readonly filterGroup?: AgendaFilterGroup;
  // Advanced mode: formula string
  readonly filterFormula?: string;
  readonly formulaVersion?: string;
  readonly order: number;
  readonly collapsed?: boolean;
  readonly color?: string;
};

/**
 * Agenda configuration for a project
 */
export type AgendaConfig = {
  readonly mode: AgendaMode;
  
  // Standard mode settings
  readonly standard?: {
    readonly inheritCalendarFilters: boolean;
  };
  
  // Custom mode settings (future)
  readonly custom?: {
    readonly lists: AgendaCustomList[];
  };
};

/**
 * Default agenda configuration
 */
export const DEFAULT_AGENDA_CONFIG: AgendaConfig = {
  mode: 'standard',
  standard: {
    inheritCalendarFilters: true,
  },
};

// ============================================================================
// Date Format Presets
// ============================================================================

/**
 * Predefined date format presets for common regional formats
 */
export const DATE_FORMAT_PRESETS: Record<DateFormatPreset, DateFormatConfig> = {
  iso: {
    writeFormat: "YYYY-MM-DD",
    preset: "iso",
  },
  us: {
    writeFormat: "MM/DD/YYYY",
    preset: "us",
  },
  eu: {
    writeFormat: "DD.MM.YYYY",
    preset: "eu",
  },
  uk: {
    writeFormat: "DD/MM/YYYY",
    preset: "uk",
  },
  japan: {
    writeFormat: "YYYY年MM月DD日",
    preset: "japan",
  },
  custom: {
    writeFormat: "YYYY-MM-DD", // User must override
    preset: "custom",
  },
};

export type ProjectDefinition<ViewDef> = {
  readonly name: string;
  readonly id: ProjectId;

  readonly fieldConfig: { [field: string]: FieldConfig };
  readonly views: ViewDef[];
  readonly defaultName: string;
  readonly templates: string[];
  readonly excludedNotes: string[];
  readonly isDefault: boolean;
  readonly dataSource: DataSource;
  readonly additionalSources?: DataSource[];
  readonly newNotesFolder: string;
  
  // Date format configuration for this project
  readonly dateFormat?: DateFormatConfig;  // Optional: defaults to ISO 8601
  
  // Autosave mode for note editing modal (v3.0.4)
  // true = automatic save on change (default)
  // false = manual save with button
  readonly autosave?: boolean;
  
  // Agenda configuration (v3.1.0+)
  // Controls agenda display mode and custom lists
  readonly agenda?: AgendaConfig;
};

export type DataSource =
  | FolderDataSource
  | TagDataSource
  | DataviewDataSource
  | NativeQueryDataSource
  | DerivedDataSource;

/**
 * A saved filter, stored as one of the project's sources (#170 step 2).
 *
 * This is scene 5's "named saved filter opened as a source", and it is a
 * SOURCE rather than a fourth entity beside project/view/widget because the
 * project already is a container of sources — see
 * `SAVED_SELECTION_BRIEF_159.md`, Revision 3, for why that turned out to be
 * true and what it cost the alternative.
 *
 * **It is not acquired, and that is the whole design.** Every other source
 * reads the vault; this one reads the project's own records. `where` is
 * evaluated at axis A of the consuming view, over the ENRICHED frame — after
 * relations and rollups exist. Resolving it in the datasource layer instead
 * would make it an acquisition filter, and `FILTER_MODEL.md` is explicit that
 * those run before a frame exists: a `where` naming a rollup would then match
 * nothing. That is the Gate 0 refutation that killed revision 1 of the brief,
 * and `derivedSource.test.ts` pins it so it cannot come back as an
 * optimisation.
 */
export type DerivedDataSource = DataSourceIdentity & {
  readonly kind: "derived";
  readonly config: {
    /**
     * What it narrows: the `id` of a sibling source, or `"project"` for the
     * merge of them all. A name that no longer resolves makes the source
     * BROKEN and says so, rather than quietly narrowing nothing.
     */
    readonly from: string;
    /** Runs through the one filter engine, like every other filter here. */
    readonly where: FilterDefinition;
  };
};

/**
 * Identity for a source inside a project's container (#170 step 1).
 *
 * A project has held several sources since v3 (`additionalSources`), and
 * `DataFrameProvider` merges them into one frame. They had no way to be named
 * or referred to, so "one theme, several record sets" was expressible in
 * storage and invisible everywhere else — which is what made a fourth entity
 * look necessary (see SAVED_SELECTION_BRIEF_159.md, Revision 3).
 *
 * Both fields are OPTIONAL and absent means exactly today's behaviour: an
 * unnamed source, merged. That is what makes this step migrate nothing — a
 * new `data.json` still opens in an older build, showing the merge.
 */
export type DataSourceIdentity = {
  /** Stable across renames. Absent on every source stored before #170. */
  readonly id?: string;
  /** What the user calls it. A label, never an identifier. */
  readonly name?: string;
};

export type FolderDataSource = DataSourceIdentity & {
  readonly kind: "folder";
  readonly config: {
    readonly path: string;
    readonly recursive: boolean;
  };
};

export type TagDataSource = DataSourceIdentity & {
  readonly kind: "tag";
  readonly config: {
    readonly tag: string;
    readonly hierarchy: boolean;
    readonly folder?: string;
  };
};

export type DataviewDataSource = DataSourceIdentity & {
  readonly kind: "dataview";
  readonly config: {
    readonly query: string;
    /**
     * Optional canonical filter applied to the DataFrame returned by the
     * Dataview query, BEFORE the frame leaves the datasource layer.
     *
     * Goes through {@link applyFilter} from `src/lib/engine/filterEvaluator`
     * — the single canonical filter engine (CLAUDE.md invariant). DQL native
     * WHERE still runs first inside the Dataview plugin; this layer adds
     * unified semantic parity with folder/tag sources for predicates the
     * user wants applied independently of (or in addition to) DQL.
     *
     * Introduced by ticket #045.5 — Unified DV filter semantics
     * (Gap 6, M-DATAVIEW-BRIDGE). Backward-compatible: undefined or empty
     * `conditions` is a no-op.
     */
    readonly filter?: FilterDefinition;
  };
};

/**
 * Filter-based ("virtual") database persisted as a project datasource.
 *
 * Introduced by ticket #048 (M-UX). Executes through the pure
 * `executeNativeQuery` layer (#045.2): records are acquired from a
 * folder/tag source, then narrowed via the canonical `filterEvaluator`
 * (`where`) and optionally truncated (`limit`). Works without Dataview.
 */
export type NativeQueryDataSource = DataSourceIdentity & {
  readonly kind: "native-query";
  readonly config: {
    readonly from:
      | {
          readonly kind: "folder";
          readonly path: string;
          readonly recursive: boolean;
        }
      | {
          readonly kind: "tag";
          readonly tag: string;
          readonly hierarchy: boolean;
          readonly folder?: string;
        };
    readonly where?: FilterDefinition;
    readonly limit?: number;
  };
};

export type UnsavedProjectDefinition = Omit<
  ProjectDefinition<ViewDefinition>,
  "name" | "id"
>;

export type ProjectsPluginSettings<T, P> = {
  readonly version: 3;
  readonly projects: T[];
  readonly archives: T[];
  readonly preferences: P;
};

export const DEFAULT_PROJECT: UnsavedProjectDefinition = {
  fieldConfig: {},
  defaultName: "",
  templates: [],
  excludedNotes: [],
  isDefault: false,
  dataSource: {
    kind: "folder",
    config: {
      path: "",
      recursive: false,
    },
  },
  newNotesFolder: "",
  views: [],
  dateFormat: DEFAULT_DATE_FORMAT,
  autosave: true, // v3.0.4: Enable autosave by default
};

export const DEFAULT_SETTINGS: ProjectsPluginSettings<
  ProjectDefinition<ViewDefinition>,
  ProjectsPluginPreferences
> = {
  version: 3,
  projects: [],
  archives: [],
  preferences: {
    projectSizeLimit: 1000,
    frontmatter: {
      quoteStrings: "PLAIN",
    },
    locale: {
      firstDayOfWeek: "default",
    },
    commands: [],
    linkBehavior: "open-editor",
    mobileCalendarView: "month",
    showViewTitles: true,
    animationBehavior: "smooth",
    disableHapticFeedback: false,
    propertiesInNoteHeader: true,
  },
};

export type UnresolvedSettings = {
  readonly version: 3;
} & Partial<
  ProjectsPluginSettings<
    Partial<ProjectDefinition<Partial<ViewDefinition>>>,
    Partial<ProjectsPluginPreferences>
  >
>;

export function resolve(
  unresolved: UnresolvedSettings
): ProjectsPluginSettings<
  ProjectDefinition<ViewDefinition>,
  ProjectsPluginPreferences
> {
  const projects = unresolved.projects?.map(resolveProject) ?? [];
  const archives = unresolved.archives?.map(resolveProject) ?? [];
  const preferences = resolvePreferences(unresolved.preferences ?? {});

  const commands = cleanUpCommands(preferences.commands, [
    ...projects,
    ...archives,
  ]);

  return {
    version: 3,
    projects,
    archives,
    preferences: {
      ...preferences,
      commands,
    },
  };
}

function resolveProject(
  unresolved: Partial<ProjectDefinition<Partial<ViewDefinition>>>
): ProjectDefinition<ViewDefinition> {
  const { name, id } = unresolved;

  if (name && id) {
    return {
      ...DEFAULT_PROJECT,
      ...unresolved,
      name,
      id,
      // REFACTOR-201: backfill rollup.mode from rollup.function on
      // legacy saves that pre-date the R2.1b picker.
      fieldConfig: migrateFieldConfig(unresolved.fieldConfig),
      views: unresolved.views?.map(resolveView) ?? [],
      // Ensure dateFormat has a default value (backward compatibility)
      dateFormat: unresolved.dateFormat ?? DEFAULT_DATE_FORMAT,
    };
  }

  throw new Error("Invalid project definition");
}

/**
 * REFACTOR-201 — Per-project field-config migrator.
 *
 * For every field whose `rollup` carries a `function` but no `mode`,
 * populate `mode` with the canonical default returned by
 * `defaultModeForFunction`. Idempotent: no-op when both are already
 * present, when only `mode` is present, or when neither is set.
 *
 * Does NOT enforce R2.1b invariant (no overwrite of explicit user
 * choices). Writers that mutate `mode` are responsible for syncing
 * `function` from `getRollupMode(mode).fn` per the contract on
 * `RollupFieldConfig`.
 */
function migrateFieldConfig(
  fieldConfig: { [field: string]: FieldConfig } | undefined,
): { [field: string]: FieldConfig } {
  if (!fieldConfig) return {};
  const out: { [field: string]: FieldConfig } = {};
  for (const [name, fc] of Object.entries(fieldConfig)) {
    if (fc.rollup && fc.rollup.function && !fc.rollup.mode) {
      const mode = defaultModeForFunction(fc.rollup.function);
      out[name] = mode
        ? { ...fc, rollup: { ...fc.rollup, mode } }
        : fc;
    } else {
      out[name] = fc;
    }
  }
  return out;
}

function resolveView(unresolved: Partial<ViewDefinition>): ViewDefinition {
  const { name, id } = unresolved;
  // v4.0 (REFACTOR-004): legacy `"table"` and `"database"` view types both
  // migrate to the canonical `"dashboard"` id. The runtime view registry
  // also keeps `views["database"]` as an alias so unmigrated saves keep
  // rendering until this resolver rewrites them on next load.
  const rawType = unresolved.type;
  const type =
    rawType === "table" || rawType === "database" ? "dashboard" : rawType;

  if (name && id && type) {
    return {
      ...DEFAULT_VIEW,
      ...unresolved,
      name,
      id,
      type,
    };
  }

  throw new Error("Invalid view definition");
}

export const DEFAULT_PREFERENCES: ProjectsPluginPreferences = {
  projectSizeLimit: 1000,
  frontmatter: {
    quoteStrings: "PLAIN",
  },
  locale: {
    firstDayOfWeek: "default",
  },
  commands: [],
  linkBehavior: "open-editor",
  mobileCalendarView: "month",
  showViewTitles: true,
  animationBehavior: "smooth",
  disableHapticFeedback: false,
  propertiesInNoteHeader: true,
};

export function resolvePreferences(
  unresolved: Partial<ProjectsPluginPreferences>
): ProjectsPluginPreferences {
  return {
    ...DEFAULT_PREFERENCES,
    ...unresolved,
  };
}

const cleanUpCommands = (
  commands: ShowCommand[],
  allProjects: ProjectDefinition<ViewDefinition>[]
): ShowCommand[] => {
  const uniquified = removeDuplicateCommands(commands);
  return removeOrphanCommands(allProjects)(uniquified);
};

const removeDuplicateCommands = (commands: ShowCommand[]): ShowCommand[] =>
  commands.filter(
    (cmd, index, self) =>
      index ===
      self.findIndex(
        (other) => other.project === cmd.project && other.view === cmd.view
      )
  );

const removeOrphanCommands = (
  allProjects: ProjectDefinition<ViewDefinition>[]
): ((commands: ShowCommand[]) => ShowCommand[]) =>
  (commands) =>
    commands.filter((cmd) =>
      allProjects.some((p) => p.id === cmd.project &&
        cmd.view === undefined ? true : p.views.some((v) => v.id === cmd.view)
      )
    );
