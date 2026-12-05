import { prepareFormulaMigration, migrateFormulaSettings } from "src/lib/formula/settingsMigration";
import dayjs from "dayjs";
import { migrateLegacyFavorites } from "src/lib/stores/palettes";
import { installCrashLog, installLongTaskWatch } from "src/lib/errors/crashLog";
import isoWeek from "dayjs/plugin/isoWeek";
import localizedFormat from "dayjs/plugin/localizedFormat";

// Импорт локалей dayjs - должен быть до i18n
import "dayjs/locale/ru";
import "dayjs/locale/uk";
import "dayjs/locale/zh-cn";

// Design tokens CSS — the single source (#165). R0.13 asserts this import.
import "./ui/tokens/tokens.css";

import { either } from "fp-ts";
import { Plugin, TFile, TFolder, WorkspaceLeaf, addIcon, Notice, type App } from "obsidian";
import { createDataRecord, createProject } from "src/lib/dataApi";
import { api } from "src/lib/stores/api";
import { i18n, syncLocale } from "src/lib/stores/i18n";
import { app, plugin } from "src/lib/stores/obsidian";
import { watchViewport } from "src/lib/stores/ui";
import { settings } from "src/lib/stores/settings";
import { refreshPendingImportIsolation, samePendingImport } from "src/lib/projectFiles/pendingImportIsolation";
import { CreateNoteModal } from "src/ui/modals/createNoteModal";
import { closeNoteScanner, openNoteScanner } from "src/ui/noteScanner/noteScannerModal";
import { receiptSectionForNote } from "src/ui/noteScanner/receiptSection";
import { installReminders, openNoteReminder, openReminders } from "src/ui/reminders/reminders";
import { CreateProjectModal } from "src/ui/modals/createProjectModal";
import { createDemoWithNotices } from "src/ui/app/onboarding/demoRun";
import { startupReport } from "src/lib/startup/startupReport";
import { hasCanvasCommandTarget } from "src/ui/views/Dashboard/dashboardCommands";
import { commandBus, emitCommand } from "src/lib/stores/commandBus";
import {
  VIEW_TYPE_VISUALIZER_PANE,
  RetiredVisualizerPaneView,
} from "src/ui/views/VisualizerPane/visualizerPaneView";
import { NotePropertiesManager } from "src/ui/properties/notePropertiesManager";
import NotePropertiesBlock from "src/ui/properties/NotePropertiesBlock.svelte";
import {
  RelationPickerModal,
  pathFromFile,
} from "src/ui/views/VisualizerPane/RelationPickerModal";
import { appendRelationToFile } from "src/lib/visualizer/relationsWriter";
import { CommandManager } from "src/managers/CommandManager";
import {
  createInverseIndexStore,
  type InverseIndexStore,
} from "src/lib/relations/inverseIndexStore";
import { get, type Unsubscriber } from "svelte/store";
import {
  createSettingsWriter,
  SETTINGS_WRITE_REFUSED,
  type SettingsWriter,
} from "src/lib/settings/settingsWriter";
import { saveCheckedSettings } from "src/lib/settings/settingsCheckedSave";
import {
  onSaveFailureEpisode,
  saveStatus,
  setSaveRetryHandler,
} from "src/lib/settings/saveStatus";
import { versionOnDisk } from "src/lib/settings/settingsVersion";
import {
  readRawSettings,
  settingsFilePath,
  writeBrokenCopy,
  writeConflictCopy,
  writeConflictNote,
} from "src/lib/settings/brokenBackup";
import {
  carriesAVersion,
  reconcileSettings,
} from "src/lib/settings/settingsReconcile";
import {
  episodeOutcome,
  type EpisodeReport,
  type Preservation,
} from "src/lib/settings/settingsEpisode";
import { canonical, classifyDisk } from "src/lib/settings/settingsVerify";
import { ProjectFilesController } from "src/ui/projectFiles/controller";
import type {
  EpisodeEntry,
  WriteOutcome,
  WriteVerdict,
} from "src/lib/settings/settingsWriter";
import { noticeFor, withCode } from "src/lib/errors/errorText";
import {
  logError,
  logErrorAbout,
  logWarning,
  logWarningAbout,
} from "src/lib/errors/errorLog";
import { registerFileEvents } from "./events";
import { ObsidianFileSystemWatcher } from "./lib/filesystem/obsidian/filesystem";
import { ProjectsSettingTab } from "./ui/settings/settings";
import {
  DEFAULT_SETTINGS,
  migrateSettings,
  type LatestProjectsPluginSettings,
  type ProjectDefinition,
  type ProjectId,
  type ShowCommand,
  type ViewId,
} from "./settings/settings";
import { ProjectsView, VIEW_TYPE_PROJECTS } from "./view";

dayjs.extend(isoWeek);
dayjs.extend(localizedFormat);

/**
 * #202 — the settings events this file can report. Written as literals so the
 * number a user quotes from their console can be grepped straight to the line
 * that raised it; R0.21 refuses a `PPP-nnn` that is not in the registry, so a
 * typo fails a gate instead of reaching a screen.
 */
const SETTINGS_SUPERSEDED = "PPP-102";
const SETTINGS_UNREADABLE = "PPP-103";
const SETTINGS_CORRUPTED = "PPP-104";
/** #200 — the file was replaced and the two versions could not be reconciled. */
const SETTINGS_CONFLICT = "PPP-105";
/** #200 — the same, with the copy of the other version refused. */
const SETTINGS_CONFLICT_UNCOPIED = "PPP-106";
/**
 * #200 — how long a settings file is allowed to be mid-write before the bytes
 * are treated as somebody's real version rather than as a synchroniser caught
 * between two writes. Long enough that an ordinary write completes, short
 * enough to beat the user's next change to the file.
 */
const SETTINGS_UNPARSABLE_RECHECK_MS = 2000;
/**
 * #212 — how many times an episode may wait for a file that says nothing yet.
 *
 * A writer that truncates before filling leaves `data.json` empty for an
 * instant, and one look is enough for that. A synchroniser that leaves it empty
 * for longer needs more, and releasing early lets a queued edit land the moment
 * the real payload arrives — the review found that. The count is bounded
 * because waiting forever is the ownership model `PLAN_200` §2 rejected: the
 * user's change must reach the disk eventually, even if the other writer never
 * finishes.
 */
const SETTINGS_EMPTY_FILE_LOOKS = 3;

export default class ProjectsPlusPlugin extends Plugin {
  unsubscribeSettings?: Unsubscriber;
  unsubscribeCommandBus?: Unsubscriber;
  unsubscribeSaveStatus?: Unsubscriber;
  inverseIndexStore?: InverseIndexStore;
  propertiesManager?: NotePropertiesManager;
  /** REFACTOR-008: command registration is delegated to a dedicated manager. */
  private commandManager?: CommandManager;
  /** REFACTOR-205: stored so the lifecycle is explicit and reload-safe. */
  private fileSystemWatcher?: ObsidianFileSystemWatcher;
  /** #185: the only thing in the plugin that writes `data.json`. */
  private settingsWriter?: SettingsWriter<LatestProjectsPluginSettings>;
  projectFiles?: ProjectFilesController;
  /**
   * #185: the exact object `loadSettings` put into the store. The writer is
   * primed with THIS reference, so the echo firing is recognised by identity
   * rather than by assuming nothing mutates the store in between.
   */
  private loadedSettings?: LatestProjectsPluginSettings;
  /** #185: version found on disk when it differed from the current one. */
  private migratedFromVersion: number | null = null;
  private formulaSettingsMigrated = false;
  private transferNormalizationBase: string | null = null;
  /**
   * #199: the canonical form of what `data.json` last held, as far as this
   * plugin knows. It is what separates "our write did not land" from "someone
   * else wrote something else" when the read-back does not match.
   */
  private confirmedOnDisk: string | null = null;
  /** Recovery's exact bytes when the seen version is not parseable JSON. */
  private confirmedRawOnDisk: string | null = null;
  /**
   * #212: what an adoption decided inside the lease, to be published to the
   * store after it. It is not a second source of truth — it is only read when
   * the writer reports that the adoption was actually applied, and the fence
   * guarantees one episode at a time.
   */
  /** #212: at most one reconciliation queued from a refused write. */
  private reconcileScheduled = false;
  private pendingAdoption: {
    settings: LatestProjectsPluginSettings;
    base: string | null;
    carried: boolean;
    formulasMigrated: boolean;
  } | null = null;

  /**
   * onload runs when the plugin is enabled.
   */
  async onload(): Promise<void> {
    // w4-p12: the first mark is also the time Obsidian took before the plugin.
    startupReport.mark("onload start");
    this.app.workspace.onLayoutReady(() => startupReport.mark("layout ready"));
    // i2-schema (D13): a crash on the phone leaves a readable trace in the vault.
    const crashPath = `${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/crash.log`;
    this.register(installCrashLog(window, this.app.vault.adapter, crashPath, this.manifest.id));
    // 17.10: a freeze throws nothing — long main-thread tasks are logged with what was mounted.
    this.register(installLongTaskWatch(window, this.app.vault.adapter, crashPath));
    await this.loadSettings();
    startupReport.mark("settings loaded");

    // Re-detect locale now that Obsidian app is fully initialized
    syncLocale();

    // Helper function for translation.
    const { t } = get(i18n);

    // Existing views must not acquire incomplete imports during restoration.
    let pendingImportReported = false;
    let initialImportState = true;
    this.register(settings.subscribe(value => {
      const state = refreshPendingImportIsolation(value.preferences.projectFiles, this.app.vault.configDir);
      const invalid = state === "invalid";
      if (invalid && !pendingImportReported) new Notice(t("project-files.pending-invalid"), 15000);
      else if (initialImportState && state === "pending") new Notice(t("project-files.pending-recovery"), 15000);
      pendingImportReported = invalid;
      initialImportState = false;
    }));

    this.addSettingTab(new ProjectsSettingTab(this.app, this));

    addIcon(
      "projects-icon",
      `
      <g>
        <path d="m84.42478,20.01081l10.10281,0l0,74.55223l-74.55082,0l0,-10.17944l10.14538,0l0,0.03689l54.26005,0l0,-0.03689l0.04257,0l0,-64.37279zm-18.92858,10.14255l-35.37403,0l0,35.29883l-10.10281,0l0,-45.44137l45.47685,0l0,10.14255l0,-0.00001z" fill="currentColor"/>
          <g transform="matrix(0.676126 0 0 0.676126 -406.678 -7.59132)">
            <path d="m719.83653,129.53201l-110.26,0l0,-110.263l110.26,0l0,110.263zm-15,-95.263l-80.26,0l0,80.263l80.26,0l0,-80.263z" fill="currentColor"/>
          </g>
      </g>
      `
    );

    this.addRibbonIcon("projects-icon", t("obsidian.ribbon-tooltip"), () => {
      void this.activateView();
    });

    this.registerView(
      VIEW_TYPE_PROJECTS,
      (leaf) => new ProjectsView(leaf, this)
    );

    // 3.7.2 B2 — the Visualizer side pane is retired; a leaf restored from a
    // saved workspace closes itself. Properties live in the note header.
    this.registerView(
      VIEW_TYPE_VISUALIZER_PANE,
      (leaf) => new RetiredVisualizerPaneView(leaf),
    );

    // R2.4 — single shared inverse-relation index for all Visualizer panes
    // and (future) Database widgets. Lifecycle is bound to the plugin so
    // we never duplicate event handlers.
    this.inverseIndexStore = createInverseIndexStore(this.app);
    // The first value is the empty index; the next one is the first build.
    let indexValues = 0;
    const unsubscribeIndexMark = this.inverseIndexStore.subscribe(() => {
      if (++indexValues === 2) startupReport.mark("relations index built");
    });
    this.register(unsubscribeIndexMark);
    startupReport.mark("views and index registered");

    this.registerHoverLinkSource(VIEW_TYPE_PROJECTS, {
      defaultMod: true,
      display: t("obsidian.hover-link-settings"),
    });

    // Allow the user to create a project by right-clicking a folder in the
    // File explorer. R0.4a: also expose Visualizer / relation entry points
    // for individual files. Concrete handlers live in subscribers (Visualizer
    // leaf — R1, Database canvas — Stage A.10) reached through the command bus.
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (file instanceof TFolder) {
          menu.addItem((item) => {
            item
              .setTitle(t("menus.project.create.title"))
              .setIcon("folder-plus")
              .onClick(() => {
                const project = createProject();

                new CreateProjectModal(
                  this.app,
                  t("modals.project.create.title"),
                  t("modals.project.create.cta"),
                  (project) => settings.addProject(project),
                  {
                    ...project,
                    name: file.name,
                    dataSource: {
                      kind: "folder",
                      config: {
                        path: file.path,
                        recursive: false,
                      },
                    },
                  }
                ).open();
              });
          });
        } else if (file instanceof TFile && file.extension === "md") {
          this.addNoteScannerItem(menu, file);
          menu.addItem(item => item.setTitle(t("reminders.edit")).setIcon("bell")
            .onClick(() => openNoteReminder(this.app, file)));
          menu.addItem((item) => {
            item
              .setTitle(t("menus.file.open-in-visualizer.title"))
              .setIcon("layout-list")
              .onClick(() => {
                emitCommand("open-visualizer-for-file", { filePath: file.path });
              });
          });
          menu.addItem((item) => {
            item
              .setTitle(t("menus.file.add-relation.title"))
              .setIcon("link")
              .onClick(() => {
                emitCommand("add-relation", { filePath: file.path });
              });
          });
        }
      })
    );
    this.registerEvent(this.app.workspace.on("editor-menu", (menu, _editor, view) => {
      if (view.file?.extension === "md") this.addNoteScannerItem(menu, view.file);
    }));

    // Command to show the Projects view.
    this.addCommand({
      id: "show-projects",
      name: t("commands.show-projects.name"),
      callback: () => {
        void this.activateView();
      },
    });

    // Command to create a new project.
    this.addCommand({
      id: "create-project",
      name: t("commands.create-project.name"),
      callback: () => this.openProjectCreator(),
    });

    // w4-p12: where the start-up's time went, as text a phone can paste.
    this.addCommand({
      id: "startup-report",
      name: t("commands.startup-report.name"),
      callback: () => {
        // The report is measurements, not interface text; only the note is.
        const report = startupReport.text();
        void navigator.clipboard?.writeText(report).catch(() => undefined);
        const message = [report, t("commands.startup-report.copied")].join("\n\n");
        new Notice(message, 15000);
      },
    });

    // Command to create a new note.
    this.addCommand({
      id: "create-note",
      name: t("commands.create-note.name"),
      // checkCallback because we don't want to create notes if there are no
      // projects.
      checkCallback: (checking) => {
        const project = get(settings).projects[0];

        if (project) {
          if (!checking) {
            new CreateNoteModal(
              this.app,
              project,
              (name, templatePath, project, scan) => {
                const record = createDataRecord(name, project);
                const section = scan?.section;
                return get(api).createNote(record, [], templatePath, undefined, scan?.fields, undefined,
                  section ? content => {
                    const updated = receiptSectionForNote(content, section);
                    if (updated === undefined) throw new Error(t("note-scanner.receipt-target-mismatch"));
                    return updated;
                  } : undefined);
              },
              // The general command is the one place a project is picked.
              { chooseProject: true }
            ).open();
          }

          return true;
        }

        return false;
      },
    });

    this.addCommand({
      id: "fill-note-with-scanner",
      name: t("note-scanner.title"),
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) openNoteScanner(this.app, { file, isWritable: () => true });
        return true;
      },
    });
    this.addCommand({
      id: "projects-reminders",
      name: t("reminders.centre"),
      callback: () => this.openReminderCentre(),
    });

    // ── Stage A.10 — Database schema commands ─────────────────
    // These dispatch into whichever Database view is currently active via
    // the global command-bus. checkCallback gates visibility on the
    // presence of a Projects leaf so the palette stays clean when no
    // project is open.
    this.addCommand({
      id: "open-schema",
      name: t("commands.open-schema.name"),
      checkCallback: (checking) => {
        // Only a mounted dashboard handles it (catalogue audit C4).
        if (!hasCanvasCommandTarget()) return false;
        if (!checking) emitCommand("open-schema");
        return true;
      },
    });

    this.addCommand({
      id: "add-field",
      name: t("commands.add-field.name"),
      checkCallback: (checking) => {
        if (!hasCanvasCommandTarget()) return false;
        if (!checking) emitCommand("add-field");
        return true;
      },
    });

    // ── R0.4a — Visualizer / Formula / Relation skeleton commands ────────
    // Always-available palette entries. Concrete handlers (Visualizer leaf,
    // Formula editor modal, sub-base canvas) attach in later R-phases.
    // Until then these emit no-op messages so palette discoverability is in
    // place without partial UX.
    this.addCommand({
      id: "toggle-visualizer-pane",
      name: t("commands.toggle-visualizer-pane.name"),
      callback: () => {
        emitCommand("toggle-visualizer-pane");
      },
    });

    this.addCommand({
      id: "open-visualizer-for-file",
      name: t("commands.open-visualizer-for-file.name"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) emitCommand("open-visualizer-for-file", { filePath: file.path });
        return true;
      },
    });

    this.addCommand({
      id: "add-relation",
      name: t("commands.add-relation.name"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) emitCommand("add-relation", { filePath: file.path });
        return true;
      },
    });

    // «Open formula editor» was removed (catalogue audit C4): it emitted an
    // action nothing handled. Formulas are edited in the field dialog and the
    // dashboard's formula bar.

    // #043 / feedback-demo-api-bridge — programmatic demo regen so REST API
    // automation and QA scripts can rebuild the onboarding demo without the
    // welcome modal. The underlying `createDemoProject` is idempotent on
    // files (vault.create catches "already exists"), but it always calls
    // `settings.addProject`, so re-running on a vault that already has a
    // "Демо-проект" entry will produce a second project with a fresh UUID.
    // Caller is responsible for deleting the prior copy first if they want
    // a clean slate; the command surfaces this as a Notice rather than
    // silently duplicating state.
    this.addCommand({
      id: "create-demo-project",
      name: t("commands.create-demo-project.name"),
      callback: async () => {
        // 3.6.1: the three linked demo projects. Creating is also repairing:
        // only missing notes are written and only projects missing by name are
        // registered; the practice's overview opens when it is ready.
        await createDemoWithNotices(this.app.vault, (projectId, viewId) => {
          void this.activateView(projectId, viewId);
        });
      },
    });

    // Initialize Svelte stores so that Svelte components can access the App and
    // Plugin objects.
    app.set(this.app);
    installReminders(this);
    this.register(watchViewport());
    plugin.set(this);

    // REFACTOR-008: instantiate the command manager and wire the activate-view
    // callback before settings drive the first sync cycle below.
    this.commandManager = new CommandManager(this.app);
    this.commandManager.setActivateViewFunction((projectId, viewId) => {
      this.activateView(projectId, viewId);
    });

    // One writer owns data.json. Its injected save checks the base inside the
    // adapter's queue (#213); the status remains out of band under coalescing.
    const writer = createSettingsWriter<LatestProjectsPluginSettings>({
      save: (value, guard) => this.saveSettingsWithCheck(value, guard),
      // #199: a host write resolving is a claim, not a fact. A live run with
      // `data.json` made read-only had it report success while the file did
      // not change — and #185's whole visibility hangs off a rejection that
      // never arrived. So the file is read back and compared.
      verify: (value) => this.settingsAreOnDisk(value),
      // #212, from the live run: the file is checked BEFORE the write too. The
      // post-write check proves our bytes landed; it cannot see what they
      // landed on, and a version written by somebody else while our write sat
      // in its debounce was being erased before Obsidian dispatched its change
      // event — no copy, no notice, no trace.
      beforeWrite: () => this.settingsAreStillOurs(),
      onStatus: (status) => saveStatus.set(status),
    });
    this.settingsWriter = writer;
    const flushProjectSettings = async (explicit = false) => {
      await writer.flush();
      const loaded = this.loadedSettings;
      if (!explicit || this.settingsWriter !== writer || !loaded || get(settings) !== loaded || writer.hasPending() ||
          this.transferNormalizationBase === null || this.transferNormalizationBase !== this.confirmedOnDisk) return;
      // An explicit transfer needs a confirmed revision. The existing writer
      // verifies the original bytes again before persisting the load defaults.
      this.transferNormalizationBase = null;
      writer.pushNow(loaded);
      await writer.flush();
    };
    this.projectFiles = new ProjectFilesController(this, flushProjectSettings, () => this.confirmedOnDisk, {
      read: async () => {
        await flushProjectSettings(true);
        const value = get(settings), path = settingsFilePath(this.manifest.dir);
        if (!path || this.settingsWriter !== writer) throw new Error("Project settings unavailable");
        const raw: unknown = JSON.parse(await this.app.vault.adapter.read(path));
        if (this.settingsWriter !== writer || get(settings) !== value || canonical(raw) !== canonical(value) || canonical(raw) !== this.confirmedOnDisk) throw new Error("Project settings not confirmed");
        return value;
      },
      commit: (expected, candidate, guard = () => true) => writer.commitCandidate(expected, candidate,
        () => this.settingsWriter === writer && get(settings) === expected && this.confirmedOnDisk === canonical(expected) && guard(),
        value => { if (this.settingsWriter !== writer || !guard()) throw new Error("Project operation retired"); settings.set(value); }),
      pending: expected => {
        const preferences = get(settings).preferences.projectFiles;
        return this.settingsWriter === writer && !!preferences && expected.journal.startsWith(preferences.root + "/Incoming/") && samePendingImport(preferences.pendingImport, expected);
      },
    }, id => {
      this.activateView(id);
      const host = this.app as App & { setting?: { activeTab?: { id?: string }; close?: () => void } };
      if (host.setting?.activeTab?.id === this.manifest.id) host.setting.close?.();
    });
    setSaveRetryHandler(() => writer.retry());

    // The chip lives in `CompactNavBar`, which exists only inside the Projects
    // view — settings also change from Obsidian's own settings tab. One Notice
    // per episode covers that; the chip is what remains visible afterwards.
    // #202: the code the status carries, not one fixed here — so the notice,
    // the standing mark and the console line are the same event by
    // construction rather than by three call sites agreeing.
    this.unsubscribeSaveStatus = onSaveFailureEpisode((status) => {
      new Notice(noticeFor(status.code), 15000);
    });

    // The store fires immediately on subscribe, with the value `loadSettings`
    // just read from disk. That echo used to be written straight back — and on
    // the corruption path it overwrote the `__broken_backup` keys the Notice
    // had just told the user to look for. Priming with the same object makes
    // the first firing a no-op.
    if (this.loadedSettings) {
      writer.prime(this.loadedSettings);
      if (this.migratedFromVersion !== null || this.formulaSettingsMigrated) {
        // …but that echo was also the ONLY thing persisting a migration.
        // Skipping it alone would leave a v1 file on disk indefinitely, so the
        // migration is written here by name: because the version changed, not
        // because the plugin was opened.
        writer.pushNow(this.loadedSettings);
      }
    }

    // Save settings to disk whenever settings has been updated.
    this.unsubscribeSettings = settings.subscribe((value) => {
      this.ensureCommands(value.preferences.commands, value.projects);
      writer.push(value);
    });
    migrateLegacyFavorites(this.confirmedOnDisk !== null);

    // Best effort on shutdown: the last coalesced write is torn off the
    // debounce. Obsidian documents this event as "not guaranteed to actually
    // run", so it closes the common case and nothing more — a change that is
    // still failing to write when the window closes is lost, and the standing
    // indicator is what warns the user before that happens.
    this.registerEvent(
      this.app.workspace.on("quit", (tasks) => {
        tasks.addPromise(writer.flush());
      })
    );

    // R1.1 — subscribe to global command-bus for Visualizer-pane lifecycle.
    // The bus carries actions emitted from palette / file-menu / toolbar;
    // here we react to the ones that need plugin-level workspace access
    // (creating/revealing the right sidebar leaf). View-scoped actions
    // continue to be handled by their own subscribers (e.g. DatabaseViewCanvas
    // for `open-schema` / `add-field`).
    let lastBusTs = 0;
    this.unsubscribeCommandBus = commandBus.subscribe((msg) => {
      if (!msg || msg.ts <= lastBusTs) return;
      lastBusTs = msg.ts;
      if (msg.action === "toggle-visualizer-pane") {
        this.toggleVisualizerPane();
      } else if (msg.action === "open-visualizer-for-file") {
        const payload = msg.payload as { filePath?: string } | undefined;
        void this.revealVisualizerPane(payload?.filePath);
      } else if (msg.action === "add-relation") {
        const payload = msg.payload as { filePath?: string } | undefined;
        void this.openRelationPicker(payload?.filePath);
      }
    });

    this.fileSystemWatcher = new ObsidianFileSystemWatcher(this);

    registerFileEvents(this.fileSystemWatcher);

    // 3.7.2 B2 — properties block in the header of every Markdown note.
    const inverseIndexStore = this.inverseIndexStore;
    const propertiesManager = new NotePropertiesManager(
      this.app,
      () => get(settings).preferences.propertiesInNoteHeader !== false,
      (target, file) => {
        const block = new NotePropertiesBlock({
          target,
          props: { app: this.app, file, inverseIndexStore },
        });
        return {
          setFile: (next) => block.$set({ file: next }),
          destroy: () => block.$destroy(),
        };
      },
    );
    this.propertiesManager = propertiesManager;
    if (this.app.workspace.layoutReady) propertiesManager.start();
    else this.app.workspace.onLayoutReady(() => propertiesManager.start());
    // Reading mode re-renders sections; re-place the block after it does.
    this.registerMarkdownPostProcessor(() => propertiesManager.schedule());
    startupReport.mark("onload end");
    let lastPropsSetting: boolean | null = null;
    const unsubscribeProps = settings.subscribe((value) => {
      const next = value.preferences.propertiesInNoteHeader !== false;
      if (next === lastPropsSetting) return;
      lastPropsSetting = next;
      propertiesManager.schedule();
    });
    this.register(unsubscribeProps);
  }

  /**
   * onunload runs when the plugin is disabled. Use it to clean up any resources
   * you've allocated in the onload method.
   */
  onunload(): void {
    closeNoteScanner(this.app);
    if (this.unsubscribeSettings) {
      this.unsubscribeSettings();
    }
    if (this.unsubscribeSaveStatus) {
      this.unsubscribeSaveStatus();
    }
    setSaveRetryHandler(null);
    // #185, second pass: the status store is module-global and outlives the
    // plugin instance if the host keeps the module cached across a
    // disable/enable. Left standing, the chip would survive into a session
    // whose writer knows nothing about it — its retry reaching a clean writer
    // and doing nothing, which is a control that lies. Reset with the handler
    // it belongs to.
    saveStatus.set({ kind: "idle" });
    if (this.settingsWriter) {
      // Order is load-bearing, and `flush` is deliberately allowed to outlive
      // `dispose`: it starts the pending write synchronously and keeps its
      // licence to run the one follow-up write queued behind an in-flight one,
      // while `dispose` stops the writer from scheduling anything new. What it
      // does not do is wait out a retry delay — a change made while the disk is
      // refusing writes is still lost on quit, and #185 promises only that the
      // user was warned by something that does not fade before they got here.
      void this.settingsWriter.flush();
      this.settingsWriter.dispose();
      delete this.settingsWriter;
    }
    if (this.unsubscribeCommandBus) {
      this.unsubscribeCommandBus();
    }
    if (this.propertiesManager) {
      this.propertiesManager.dispose();
      delete this.propertiesManager;
    }
    if (this.inverseIndexStore) {
      this.inverseIndexStore.destroy();
      delete this.inverseIndexStore;
    }
    // REFACTOR-205: drop the watcher reference. Obsidian's plugin
    // lifecycle auto-disposes events registered via `registerEvent`,
    // but releasing the closure-holding instance lets GC reclaim
    // anything captured by datasource callbacks across reload cycles.
    if (this.fileSystemWatcher) {
      delete this.fileSystemWatcher;
    }
  }

  private addNoteScannerItem(menu: import("obsidian").Menu, file: TFile) {
    menu.addItem(item => item.setTitle(get(i18n).t("note-scanner.title")).setIcon("scan-line")
      .onClick(() => openNoteScanner(this.app, { file, isWritable: () => true })));
  }

  openReminderCentre(): void {
    openReminders(this.app);
  }

  /**
   * 3.7.2 B2 — `toggle-visualizer-pane`: turn the properties block in the
   * note header on or off (the setting "Properties in the note header").
   */
  toggleVisualizerPane(): void {
    const prefs = get(settings).preferences;
    settings.updatePreferences({
      ...prefs,
      propertiesInNoteHeader: prefs.propertiesInNoteHeader === false,
    });
  }

  /**
   * 3.7.2 B2 — `open-visualizer-for-file`: open the note (when given) and
   * bring its properties block into view. Turns the block on if it was off.
   */
  async revealVisualizerPane(filePath?: string): Promise<void> {
    const prefs = get(settings).preferences;
    if (prefs.propertiesInNoteHeader === false) {
      settings.updatePreferences({ ...prefs, propertiesInNoteHeader: true });
    }
    if (filePath) {
      const file = this.app.vault.getAbstractFileByPath(filePath);
      if (file instanceof TFile) {
        const active = this.app.workspace.getActiveFile();
        if (active?.path !== file.path) {
          await this.app.workspace.getLeaf("tab").openFile(file);
        }
      }
    }
    this.propertiesManager?.sync();
    const leaf = this.app.workspace.getMostRecentLeaf();
    const host = leaf?.view.containerEl.querySelector<HTMLElement>(
      ".ppp-note-props-host",
    );
    host?.scrollIntoView({ block: "start" });
  }

  /**
   * R1.3 — Open the relation-picker modal for the given (or active) file.
   * On choice, appends a wikilink under the default relation key.
   */
  async openRelationPicker(filePath?: string): Promise<void> {
    const target = filePath
      ? this.app.vault.getAbstractFileByPath(filePath)
      : this.app.workspace.getActiveFile();
    if (!(target instanceof TFile) || target.extension !== "md") return;

    const modal = new RelationPickerModal(
      this.app,
      (chosen) => {
        void appendRelationToFile(this.app, target, {
          path: pathFromFile(chosen),
        });
      },
      { excludePath: target.path },
    );
    modal.open();
  }

  /**
   * #212 — is `data.json` still what this session last confirmed?
   *
   * `false` stops the write and turns it into a divergence, and reconciliation
   * is scheduled at once rather than waited for: the host's change event is
   * what we were racing, so depending on it here would reproduce the defect.
   *
   * This early check defers unknown or unreadable bases to the checked save.
   * That save requires a confirmed canonical or exact recovery base; an
   * unknown base never authorizes a blind write.
   */
  private async settingsAreStillOurs(): Promise<boolean> {
    if (this.confirmedOnDisk === null) return true;
    // A fresh vault: the load confirmed "no file yet" (`canonical(null)`), and
    // the file still not existing is that same state, not a change. Reading it
    // anyway fails with ENOENT and used to warn about our own first write.
    if (this.confirmedOnDisk === canonical(null)) {
      const path = settingsFilePath(this.manifest.dir);
      if (path !== null && !(await this.app.vault.adapter.exists(path))) return true;
    }
    const raw = await this.readSettingsFile();
    if (raw === null) return true;
    let onDisk: string | null;
    try {
      onDisk = canonical(JSON.parse(raw));
    } catch {
      // Mid-write, or corrupt. Either way it is not what we confirmed, and
      // writing over it would take whatever it holds with it.
      onDisk = null;
    }
    if (onDisk === this.confirmedOnDisk) return true;
    console.warn(
      "[Projects+] the settings file changed before our write; reconciling instead of overwriting"
    );
    this.scheduleSettingsReconciliation();
    return false;
  }

  private scheduleSettingsReconciliation(): void {
    if (this.reconcileScheduled) return;
    this.reconcileScheduled = true;
    // Not awaited, and not called directly: this runs inside the write, and the
    // lease waits for writes in flight — awaiting it here would wait for
    // ourselves.
    window.setTimeout(() => {
      this.reconcileScheduled = false;
      void this.onExternalSettingsChange();
    }, 0);
  }

  /** The writer's only mutation primitive; refusal keeps its queued value. */
  private async saveSettingsWithCheck(
    value: LatestProjectsPluginSettings,
    guard?: () => boolean
  ): Promise<void | typeof SETTINGS_WRITE_REFUSED> {
    const path = settingsFilePath(this.manifest.dir);
    if (path === null) throw new Error("cannot determine the plugin settings path");
    const result = await saveCheckedSettings(this.app.vault.adapter, path, {
      canonical: this.confirmedOnDisk,
      raw: this.confirmedRawOnDisk,
    }, value, guard);
    if (result === SETTINGS_WRITE_REFUSED) this.scheduleSettingsReconciliation();
    return result;
  }

  /**
   * #200/#212 — somebody else wrote `data.json`.
   *
   * Obsidian calls this when the file changes on disk from outside the app: a
   * second window, a synchroniser, a hand edit. It exists on every host this
   * plugin claims (`Plugin#onExternalSettingsChange`, v1.5.7; `minAppVersion`
   * is v1.5.7). The earlier saveData spike confirmed external notification;
   * checked adapter writes must also tolerate notifications for their own
   * changes. Reconciliation compares the file instead of assuming its origin.
   *
   * #212: this method is wiring and nothing else. The decision lives in
   * `settingsReconcile.ts`, how the episode ends lives in `settingsEpisode.ts`,
   * and who may write while it is being decided lives in the writer's lease —
   * three modules that can be tested on synthetic input, around a file that
   * cannot be tested at all. What used to be here was eight release sites and
   * four fence sites in that untestable file, and six of the #211 findings were
   * one of them forgetting something.
   */
  async onExternalSettingsChange(): Promise<void> {
    const writer = this.settingsWriter;
    // Same blind spot as the write verification: `manifest.dir` is optional in
    // Obsidian's own typing, and without it there is no file to read. Recorded
    // in the plan's risks rather than papered over.
    if (writer === undefined || settingsFilePath(this.manifest.dir) === null) {
      return;
    }

    this.pendingAdoption = null;
    // The lease fences before its first await, finishes any write already in
    // flight, and releases in a `finally` whatever the body does or throws.
    // PPP-102 is the code it fences under: the file HAS been changed from
    // outside, which is true from this moment; what happens about it is the
    // outcome's business.
    const ended = await writer.withExclusive(SETTINGS_SUPERSEDED, (entry) =>
      this.decideExternalChange(entry)
    );

    const adoption = this.takeAdoption();
    if (ended.kind !== "adopted" || adoption === null) return;
    // Published only on the writer's own answer. An adoption refused by the
    // epoch guard — the user changed something while we were deciding — comes
    // back as a release, and the store must not be set behind that refusal.
    // The writer has already taken the adopted value as its own, so the
    // subscription's firing here is a no-op, which is what #185 needed `prime`
    // for.
    this.loadedSettings = adoption.settings;
    // The FILE's canonical form, not the resolved one: this is the record of
    // what is on disk, and normalisation happens only in memory — exactly as at
    // load, which does not rewrite the file for filling in a default.
    this.confirmedOnDisk = adoption.base;
    this.confirmedRawOnDisk = null;
    this.transferNormalizationBase = !adoption.carried && !adoption.formulasMigrated && canonical(adoption.settings) !== adoption.base
      ? adoption.base : null;
    settings.set(adoption.settings);
    if (adoption.carried || adoption.formulasMigrated) {
      // The one merged field (user's decision, 2026-09-07): a project's
      // `uniqueIdCounter` was higher here than on disk. Memory now holds the
      // higher one, and the file must too — otherwise the next window to adopt
      // this file reissues identifiers that are already in notes. A verified
      // formula migration also owes a write; the store subscription skips the
      // just-adopted reference. The existing checked writer retains disk guards.
      writer.pushNow(adoption.settings);
    }
    console.debug("[Projects+] settings adopted from disk");
  }

  /** Read the adoption the lease decided on, and clear it in the same move. */
  private takeAdoption(): {
    settings: LatestProjectsPluginSettings;
    base: string | null;
    carried: boolean;
    formulasMigrated: boolean;
  } | null {
    const adoption = this.pendingAdoption;
    this.pendingAdoption = null;
    return adoption;
  }

  /**
   * One decision, taken inside the lease, returning how the episode ends.
   *
   * Every path returns a `WriteOutcome`; there is no path that returns nothing,
   * which is what makes "a branch forgot to release" unrepresentable rather
   * than merely unlikely.
   */
  private async decideExternalChange(
    entry: EpisodeEntry
  ): Promise<WriteOutcome<LatestProjectsPluginSettings>> {
    const raw = await this.readSettingsFile();
    if (raw === null) return { kind: "release" };

    const decision = reconcileSettings<LatestProjectsPluginSettings>({
      diskRaw: raw,
      memory: get(settings),
      base: this.confirmedOnDisk,
      // Taken at the START of the episode, by the lease. Asking the writer
      // here would ask about the lease itself: the fence publishes `diverged`,
      // which counts as unsaved work, so every decision would see a conflict
      // and adoption would never happen again.
      pending: entry.pending,
      expectedVersion: DEFAULT_SETTINGS.version,
    });

    const preservation: Preservation =
      decision.kind === "conflict"
        ? await this.preserveConflicting(raw, decision.reason)
        : { kind: "not-needed" };

    const episode = episodeOutcome(decision, preservation);
    this.announce(episode.report);

    switch (episode.outcome.kind) {
      case "release":
        // The episode looked at the file and found nothing to do — an echo of
        // our own write, or somebody arriving at the value we already hold. It
        // still has to record what it saw: without that the pre-write check
        // keeps comparing against a base from before this change, refuses the
        // queued write, reconciles to the same answer, and repeats every
        // debounce for as long as the session lasts. Found by the gate as a
        // livelock, and it is the cost of a guard that trusts a base nobody
        // updates.
        this.noteFileAsSeen(raw);
        console.debug(`[Projects+] settings file changed; ${decision.kind}`);
        return { kind: "release" };

      case "extend":
        // A file caught between truncate and fill says nothing yet. The fence
        // stays up for the wait — which is the eleventh finding's fix made
        // structural: nothing of ours can land in that window, so the bytes
        // cannot be erased by us while we wait to look again.
        return {
          kind: "extend",
          after: SETTINGS_UNPARSABLE_RECHECK_MS,
          // The bytes we saw travel with the episode. If the file becomes
          // unreadable later, they are the only copy of the other version left
          // in our hands, and releasing without them would let a queued edit
          // take the file.
          next: (again) => this.settleUnreadable(again, raw),
        };

      case "hold":
        return { kind: "hold", code: SETTINGS_CONFLICT_UNCOPIED };

      case "restore":
        // The episode has LOOKED at the file, so the pre-write check must not
        // refuse the restore that ends it. Without this the guard added for the
        // live-run defect turns reconciliation into a loop: refuse, reconcile,
        // preserve, restore, refuse — 237 conflict copies in one stand run.
        this.noteFileAsSeen(raw);
        return { kind: "restore", settings: get(settings) };

      case "adopted": {
        // Adoption goes through the SAME resolver the load path uses: a payload
        // can carry `version: 4` and nothing else, and putting that raw object
        // into the store hands every consumer a shape it does not expect.
        const resolved = migrateSettings(episode.outcome.settings);
        if (either.isLeft(resolved)) {
          logWarning(
            SETTINGS_CONFLICT,
            "external payload did not resolve:",
            resolved.left
          );
          return this.refuseAsConflict(raw, "unresolvable");
        }
        const adopted = await this.prepareCurrentFormulas(resolved.right, JSON.parse(raw));
        this.pendingAdoption = {
          settings: adopted,
          base: canonical(JSON.parse(raw)),
          carried: episode.outcome.carried,
          formulasMigrated: adopted !== resolved.right,
        };
        return { kind: "adopted", settings: adopted };
      }
    }
  }

  /**
   * The continuation of an extended episode: the file was mid-write, and this
   * is the look that decides whether it settled.
   */
  private async settleUnreadable(
    entry: EpisodeEntry,
    seen: string,
    look = 1
  ): Promise<WriteOutcome<LatestProjectsPluginSettings>> {
    const raw = await this.readSettingsFile();
    if (raw === null) {
      // The file cannot be read — a synchroniser holding it, most likely. This
      // is NOT a resolution: nothing of the other version has been preserved,
      // and releasing here schedules the queued edit straight over it.
      if (look < SETTINGS_EMPTY_FILE_LOOKS) {
        return {
          kind: "extend",
          after: SETTINGS_UNPARSABLE_RECHECK_MS,
          next: (again) => this.settleUnreadable(again, seen, look + 1),
        };
      }
      // Out of looks and still blind. What we saw is the only copy of the other
      // version we hold, so it is preserved and memory becomes the file.
      return this.refuseAsConflict(seen, "unreadable-after-wait");
    }
    if (!carriesAVersion(raw)) {
      // Still nothing. There is no version in these bytes to preserve — but
      // there will be one, and releasing here schedules the queued edit to land
      // exactly as it arrives. So the episode waits again, a bounded number of
      // times: `keep` says the file has not settled, and the fence is what that
      // sentence means.
      if (look < SETTINGS_EMPTY_FILE_LOOKS) {
        console.debug(
          `[Projects+] the settings file is still empty; look ${look} of ${SETTINGS_EMPTY_FILE_LOOKS}`
        );
        return {
          kind: "extend",
          after: SETTINGS_UNPARSABLE_RECHECK_MS,
          next: (again) => this.settleUnreadable(again, seen, look + 1),
        };
      }
      // Out of looks. The other writer may never finish, and the user's change
      // must reach the disk: waiting forever is the model the plan rejected.
      console.debug(
        "[Projects+] the settings file stayed empty; releasing the episode"
      );
      // The bounded wait accepted exactly these empty bytes. Carry that base
      // into the checked save; a completed external version still refuses it.
      this.noteFileAsSeen(raw);
      return { kind: "release" };
    }
    try {
      JSON.parse(raw);
    } catch {
      // Still not settings after the wait. Whatever those bytes are, they are
      // the only copy of what somebody else wrote, and our next save would take
      // the file — so they are preserved and memory becomes the file, which
      // also leaves a `data.json` that parses.
      return this.refuseAsConflict(raw, "unparsable");
    }
    // It settled into somebody's readable version: run the ordinary decision on
    // it rather than adopting here by a second, less careful path. The entry
    // state is the episode's, not a fresh reading of a writer the lease has
    // since changed.
    return this.decideExternalChange(entry);
  }

  /**
   * Keep the other version, then keep memory — the conflict ending, reached
   * from the two places that decide they cannot take the disk.
   */
  private async refuseAsConflict(
    raw: string,
    reason: string
  ): Promise<WriteOutcome<LatestProjectsPluginSettings>> {
    const preservation = await this.preserveConflicting(raw, reason);
    const episode = episodeOutcome(
      { kind: "conflict", reason: "unknown-version", resolves: false },
      preservation
    );
    this.announce(episode.report);
    if (episode.outcome.kind === "restore") {
      this.noteFileAsSeen(raw);
      return { kind: "restore", settings: get(settings) };
    }
    return { kind: "hold", code: SETTINGS_CONFLICT_UNCOPIED };
  }

  /**
   * Record what the file holds right now, as this session's base.
   *
   * Called by an episode that has read the file and decided to write over it:
   * from that moment the pre-write check has nothing to warn about, because the
   * change it would warn about is the one just handled. Unparsable bytes keep
   * their exact recovery base for the checked save, rather than allowing any
   * unknown version to be overwritten.
   */
  private noteFileAsSeen(raw: string): void {
    this.confirmedRawOnDisk = raw;
    try {
      this.confirmedOnDisk = canonical(JSON.parse(raw));
    } catch {
      this.confirmedOnDisk = null;
    }
  }

  /** The settings file as text, or `null` when it cannot be read at all. */
  private async readSettingsFile(): Promise<string | null> {
    const path = settingsFilePath(this.manifest.dir);
    if (path === null) return null;
    try {
      return await this.app.vault.adapter.read(path);
    } catch (err) {
      console.warn(
        "[Projects+] could not read the settings file:",
        err
      );
      return null;
    }
  }

  /**
   * #212 — the user's half of an episode, from the same value as the writer's.
   *
   * One code, one set of params, one decision about whether the mark keeps it:
   * the notice and the standing mark cannot disagree, because neither is
   * written here.
   */
  private announce(report: EpisodeReport): void {
    if (report.code === null) return;
    // A standing report is the one nothing could be done about, so it is the
    // one that goes to the console as an error.
    // #207: the params fill the caption's placeholders, so the console line and
    // the notice carry the same sentence with the same path in it.
    if (report.standing) {
      logErrorAbout(report.code, report.params, "episode ended unresolved");
    } else {
      logWarningAbout(report.code, report.params, "episode resolved");
    }
    new Notice(noticeFor(report.code, report.params), 15000);
  }

  /**
   * #200 — keep the version this session refused, and say where it is.
   *
   * The copy is what makes the conflict branch non-destructive, so whether it
   * was actually written decides which message the user gets. #195 learned that
   * one level down: a notice naming a backup that was never written sends the
   * user to look for a file that does not exist.
   */
  private async preserveConflicting(
    raw: string,
    reason: string
  ): Promise<Preservation> {
    const copiedTo = await writeConflictCopy(
      this.app.vault.adapter,
      this.manifest.dir,
      raw,
      new Date()
    );
    if (copiedTo === null) {
      // #211: before giving up on a file, try one a phone can open. The console
      // fallback below is desktop-only and `isDesktopOnly` is false, so for a
      // mobile user it is not a recovery path at all. This also covers the
      // blind spot the plan named: with `manifest.dir` undefined there is no
      // plugin folder to write beside, and the vault root is still there.
      const noteAt = await writeConflictNote(
        this.app.vault.adapter,
        raw,
        new Date(),
        settingsFilePath(this.manifest.dir),
        this.app.vault
      );
      if (noteAt !== null) {
        console.debug(
          `[Projects+] other version kept as a note at ${noteAt} (reason: ${reason})`
        );
        return { kind: "preserved", path: noteAt };
      }
      // The last channel left. Nothing could be written anywhere, and pointing
      // the user at `data.json` is a promise this branch cannot keep, so the
      // bytes go where nothing else can take them from: verbatim into the
      // console, which is where the notice sends them.
      console.error(
        "[Projects+] PPP-106 the version that could not be copied, verbatim below:\n" +
          raw
      );
      return { kind: "unpreserved" };
    }
    console.debug(
      `[Projects+] other version kept at ${copiedTo} (reason: ${reason})`
    );
    return { kind: "preserved", path: copiedTo };
  }

  /**
   * loadSettings loads settings from disk, migrates it to the latest version,
   * and updates the Svelte store for settings.
   *
   * P0 safety: a migration failure (corrupted JSON, unknown version, partial
   * data mutated by another plugin) MUST NOT crash plugin onload. Fall back
   * to DEFAULT_SETTINGS, surface a Notice, and persist a backup of the raw
   * payload for forensic recovery.
   */
  /**
   * #199 — is `value` what `data.json` now holds?
   *
   * An unknown plugin folder cannot confirm a save. Any other doubt —
   * unreadable file, mismatch, unparseable text —
   * is reported as a failed write, because a half-written file is exactly the
   * case worth catching.
   */
  private async settingsAreOnDisk(
    value: LatestProjectsPluginSettings
  ): Promise<WriteVerdict> {
    const path = settingsFilePath(this.manifest.dir);
    if (path === null) return "not-written";
    // A mismatch is looked at more than once before it is believed. The host
    // may resolve its write before the bytes land, and a check that raced it
    // would raise the "not saved" chip on perfectly good saves — a control
    // that cries wolf is worse than the silence it replaces, because the user
    // learns to ignore it.
    for (const delayMs of [0, 250, 750]) {
      if (delayMs > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, delayMs));
      }
      let raw: string;
      try {
        raw = await this.app.vault.adapter.read(path);
      } catch (err) {
        console.error("[Projects+] Could not read settings back to verify:", err);
        continue;
      }
      const verdict = classifyDisk(value, raw, this.confirmedOnDisk);
      if (verdict === "confirmed") {
        this.confirmedOnDisk = canonical(value);
        this.confirmedRawOnDisk = null;
        this.projectFiles?.onConfirmed(value);
        return "confirmed";
      }
      if (verdict === "superseded") {
        // Someone else — a second window, a synchroniser — replaced the file.
        // Retrying would overwrite their change with a value they never asked
        // for, so this writer stops here. It does NOT report success quietly:
        // a silent host failure can hide inside this case (write refused, then
        // an external write lands), and the honest thing is to say the state
        // is unknown rather than to pick a side. #200 covers reconciling it.
        logWarning(SETTINGS_SUPERSEDED, "not retrying");
        this.confirmedOnDisk = null;
        this.confirmedRawOnDisk = null;
        new Notice(noticeFor(SETTINGS_SUPERSEDED), 15000);
        // #200 step 1: this used to return `true` — the writer filed a write it
        // could not confirm as a success. Every argument about who owns the
        // file rested on that status, so it stops saying something untrue
        // before anything is built on top of it.
        return "diverged";
      }
    }
    return "not-written";
  }

  /**
   * #195 — copy the unreadable settings file next to itself, and say where.
   *
   * Returns the path written or `null`. The caller MUST branch on that: a notice
   * naming a file that was never written is the same broken promise the copy
   * exists to prevent, one level down.
   */
  private async copyBrokenSettings(reason: string): Promise<string | null> {
    // Observing damaged bytes does not authorize replacing their only copy.
    // Clear stale permission before recovery; grant an exact base only after
    // the sibling copy has been written AND read back without alteration.
    this.confirmedOnDisk = null;
    this.confirmedRawOnDisk = null;
    const adapter = this.app.vault.adapter;
    const dir = this.manifest.dir;
    const raw = await readRawSettings(adapter, dir);
    if (raw === null) {
      console.error(
        "[Projects+] Could not read the settings file back for a forensic copy"
      );
      return null;
    }
    const path = await writeBrokenCopy(adapter, dir, raw, reason, new Date());
    if (path === null) {
      console.error("[Projects+] Failed to write the forensic copy of settings");
    } else {
      this.confirmedRawOnDisk = raw;
    }
    return path;
  }

  async loadSettings(): Promise<void> {
    let raw: unknown = null;
    try {
      raw = await this.loadData();
    } catch (err) {
      logError(SETTINGS_UNREADABLE, err);
      // #195: this is the COMMONEST corruption — a truncated write leaves JSON
      // that Obsidian's own parse rejects, so there is no object to migrate and
      // the previous version made no copy at all. The bytes on disk are the only
      // evidence, and the first settings change the user makes overwrites them.
      const copiedTo = await this.copyBrokenSettings(
        err instanceof Error ? err.message : String(err)
      );
      // The same event has two outcomes: only a verified copy grants a raw
      // recovery base. Without one, checked persistence refuses the overwrite.
      new Notice(
        withCode(
          copiedTo === null
            ? "Projects+: failed to load settings — using defaults. The original could NOT be copied and verified. It is left untouched; changes cannot be saved until a recovery copy is verified. Check storage access and keep a manual backup. See the console."
            : `Projects+: failed to load settings — using defaults. The unreadable file was copied to "${copiedTo}".`,
          SETTINGS_UNREADABLE
        ),
        15000
      );
      this.publishSettings(Object.assign({}, DEFAULT_SETTINGS));
      return;
    }

    const result = migrateSettings(raw);
    if (either.isLeft(result)) {
      logError(SETTINGS_CORRUPTED, result.left, "raw payload:", raw);
      // Persist a backup of the broken payload so the user can recover manually.
      // #185, second pass: whether this SUCCEEDED decides what the notice may
      // claim. The previous version swallowed the rejection and promised a
      // backup regardless — sending the user to look for keys that were never
      // written, which is the same defect this ticket exists to close, one
      // level down.
      // #195: and the copy no longer goes INSIDE data.json. That file is
      // rewritten whole by every ordinary save, so the copy used to survive only
      // until the next one — which a live run showed arriving immediately, since
      // an empty project list sends the user through onboarding and creating the
      // demo project saves settings over it.
      const copiedTo = await this.copyBrokenSettings(result.left.message);
      new Notice(
        withCode(
          copiedTo !== null
            ? `Projects+: settings file is corrupted (${result.left.message}). Defaults restored; the original payload was copied to "${copiedTo}".`
            : `Projects+: settings file is corrupted (${result.left.message}). Defaults are used in this session, but the original could NOT be copied and verified. It is left untouched; changes cannot be saved until a recovery copy is verified. Check storage access and keep a manual backup. See the console.`,
          SETTINGS_CORRUPTED
        ),
        15000
      );
      // #185: the defaults must NOT be written back here — the file on disk is
      // the forensic copy, and rewriting it is what used to delete the backup
      // the Notice above points at.
      this.publishSettings(Object.assign({}, DEFAULT_SETTINGS));
      return;
    }

    this.migratedFromVersion = versionOnDisk(raw, DEFAULT_SETTINGS.version);
    // #199: the file's own content is the starting point for telling "our write
    // did not land" from "someone else replaced the file". Only set on the path
    // where `raw` really is what is on disk — the corruption paths publish
    // defaults, which the file does NOT hold.
    this.confirmedOnDisk = canonical(raw);
    this.confirmedRawOnDisk = null;
    const migration = await this.prepareCurrentFormulas(result.right, raw);
    this.formulaSettingsMigrated = migration !== result.right;
    if (raw !== null && this.migratedFromVersion === null && !this.formulaSettingsMigrated && canonical(migration) !== this.confirmedOnDisk) {
      this.transferNormalizationBase = this.confirmedOnDisk;
    }
    this.publishSettings(migration);
  }

  /**
   * #185 — put `value` into the store and remember the exact object, so the
   * writer can be primed with the reference that is already on disk.
   */
  private async prepareCurrentFormulas(value: LatestProjectsPluginSettings, expectedDisk: unknown): Promise<LatestProjectsPluginSettings> {
    if (!migrateFormulaSettings(value).changed) return value;
    const dir = this.manifest.dir;
    if (!dir) throw new Error("Cannot determine formula migration backup directory");
    const rawText = await this.readSettingsFile();
    if (rawText === null || canonical(JSON.parse(rawText)) !== canonical(expectedDisk)) {
      throw new Error("Cannot verify original formula settings; reopen the plugin");
    }
    const migration = await prepareFormulaMigration(this.app.vault.adapter, dir, rawText, value);
    if (migration.reportPath) new Notice(get(i18n).t("formula-migration.completed", { path: migration.reportPath }), 15000);
    return migration.settings;
  }

  private publishSettings(value: LatestProjectsPluginSettings): void {
    this.loadedSettings = value;
    settings.set(value);
  }

  openProjectCreator(): void {
    const t = get(i18n).t;
    new CreateProjectModal(this.app, t("modals.project.create.title"), t("modals.project.create.cta"),
      project => settings.addProject(project), createProject()).open();
  }

  /** Opens the main Projects view in a workspace leaf. */
  activateView(projectId?: ProjectId, viewId?: ViewId): void {
    const leaf = this.getOrCreateLeaf();

    void leaf.setViewState({
      type: VIEW_TYPE_PROJECTS,
      active: true,
      state: {
        projectId,
        viewId,
      },
    });
  }

  /**
   * getOrCreateLeaf returns a new leaf, or returns an existing leaf if
   * Projects is already open.
   */
  getOrCreateLeaf(): WorkspaceLeaf {
    const existingLeaves =
      this.app.workspace.getLeavesOfType(VIEW_TYPE_PROJECTS);

    if (existingLeaves[0]) {
      return existingLeaves[0];
    }

    return this.app.workspace.getLeaf("tab");
  }

  /**
   * ensureCommands syncs enabled and registered show commands for individual
   * views and projects.
   *
   * REFACTOR-008: this is a thin facade over `managers/CommandManager`.
   * Behavior contract is preserved — settings.subscribe still calls this
   * — but the diff/registration logic now lives in a single class that
   * is independently unit-tested.
   */
  ensureCommands(
    enabledCommands: ShowCommand[],
    projects: ProjectDefinition[]
  ): void {
    if (!this.commandManager) {
      // Defensive: settings store can fire synchronously during onload
      // before commandManager is constructed in some test harnesses.
      this.commandManager = new CommandManager(this.app);
      this.commandManager.setActivateViewFunction((projectId, viewId) => {
        this.activateView(projectId, viewId);
      });
    }
    this.commandManager.ensureCommands(enabledCommands, projects);
    this.commandManager.finalizeRegistrations(this);
  }
}

