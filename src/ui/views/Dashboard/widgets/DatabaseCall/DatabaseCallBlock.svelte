<script lang="ts">
  /**
   * Dashboard V2 (DG-2) — database-call block MVP.
   *
   * Renders ViewTabBar + active tab's view (Table/Board/Calendar/...).
   * Each tab owns its config; switching preserves state. Sprint 2 MVP
   * reuses parent frame; independent source loading deferred to S3+.
   * i3-final: a tab may instead follow a project view (`linkedView.ts`), and
   * a table tab takes the dashboard's field list as its default (`fieldLayout.ts`).
   */
  import { createEventDispatcher } from "svelte";
  import { Icon } from "obsidian-svelte";
  import { isMobileDevice } from "src/lib/stores/ui";
  import { agendaDrawer, toggle as toggleAgendaDrawer } from "src/lib/stores/agendaDrawer";
  import type {
    DataFrame,
    DataRecord,
    DataField,
  } from "src/lib/dataframe/dataframe";
  import type { ViewApi } from "src/lib/viewApi";
  import type { ViewTab, DataTableConfig, FieldPreset, LinkedSelectionConfig } from "../../types";
  import type { ProjectDefinition } from "src/settings/settings";

  import ViewTabBar from "../ViewTabBar.svelte";
  import DataTableContent from "./DataTableContent.svelte";
  import BoardView from "src/ui/views/Board/BoardView.svelte";
  import CalendarView from "src/ui/views/Calendar/CalendarView.svelte";
  import GalleryView from "src/ui/views/Gallery/GalleryView.svelte";
  import type { BoardConfig } from "src/ui/views/Board/types";
  import type { CalendarConfig } from "src/ui/views/Calendar/types";
  import type { GalleryConfig } from "src/ui/views/Gallery/types";
  import { i18n } from "src/lib/stores/i18n";
  import { getContext, onMount, onDestroy } from "svelte";
  import { writable } from "svelte/store";
  import {
    DATA_PROVIDER_REGISTRY_CONTEXT_KEY,
    type DataProvider,
    type DataProviderRegistry,
  } from "src/lib/stores/dataProviderRegistry";
  import {
    SELECTION_CONTEXT_KEY,
    EMPTY_SELECTION,
    composeEffectiveFilter,
    type SelectionStore,
  } from "../../canvasSelectionStore";
  import { applyFilter } from "src/lib/engine/filterEvaluator";
  import { filterByLinkedSelection } from "./relationFilterAdapter";
  import { filterByMasterSide } from "./masterSideFilter";
  import { chartSourceId, dataTableSourceId, type SelectionState } from "../../canvasSelectionStore";

  /** True when the canvas selection comes from the master block and names rows. */
  function isMasterSelection(sel: SelectionState, masterId: string | undefined): boolean {
    if (!masterId || sel.source === null || sel.values.length === 0) return false;
    return sel.source === dataTableSourceId(masterId) || sel.source === chartSourceId(masterId);
  }
  import type { FilterDefinition } from "src/settings/base/settings";
  import type { LegacyLinkedSelectionStatus } from "src/lib/relations/relationContract";
  import BlockFilterBar from "./BlockFilterBar.svelte";
  import type { BlockSource } from "../linkedSourceState";
  import type { NamedSourceView } from "src/lib/datasources/namedSource";
  import { namedSourceNotice } from "./namedSourceNotice";
  import EmptyState from "src/ui/components/EmptyState/EmptyState.svelte";
  import NoteDraft from "src/ui/components/NoteDraft.svelte";
  import { creationContextKey } from "src/ui/utils/creationContext";
  import { createDataRecord } from "src/lib/dataApi";
  import { getFilterValuesFromConditions, prefillConditions, writableNoteSuggestions, type SuggestedNoteProperties } from "src/lib/helpers";
  import { settings } from "src/lib/stores/settings";
  import type { ViewDefinition } from "src/settings/base/settings";
  import { isRenderableTab, linkTab, resolveTabView, scopeTabFrame, sortTabRecords, unlinkTab } from "./linkedView";
  import { tabLinkMenu } from "./tabLinkMenu";
  import { detachInherited, inheritFieldLayout } from "./fieldLayout";
  import EmbeddedViewSettings from "./EmbeddedViewSettings.svelte";
  import { provideTableControlsHost, readBlockHeaderControlsHost, moveTableControls } from "./tableControlsHost";
  const tableControlsHost = provideTableControlsHost();
  const blockHeaderControlsHost = readBlockHeaderControlsHost();
  import { initialEmbeddedConfig, embeddedViewDefinition, localTabWithConfig } from "./embeddedView";

  export let frame: DataFrame;
  export let api: ViewApi;
  export let readonly: boolean;
  export let getRecordColor: (record: DataRecord) => string | null;
  export let fields: DataField[];
  export let fieldPresets: FieldPreset[] = [];
  export let activeFieldPresetId: string | undefined = undefined;
  export let project: ProjectDefinition | undefined = undefined;
  export let config: Record<string, unknown>;
  /** Canvas Selection Bus: drives auto-filter when a master block has a selection. */
  export let linkedSelection: LinkedSelectionConfig | undefined = undefined;
  /** F3b: the master block's frame (this dashboard's), for a master-side link. */
  export let masterFrame: DataFrame | undefined = undefined;
  /** F3b: the source before this block's filter, when the host scoped `frame` already. */
  export let masterUniverse: DataFrame | undefined = undefined;
  /** #114 (E1/E4): runtime validation result from WidgetHost — drives label rendering. */
  export let linkedSelectionValidation: LegacyLinkedSelectionStatus | undefined = undefined;
  /**
   * Widget identity from the enclosing WidgetDefinition. Required for
   * DataProvider registration so this Database Window can be referenced
   * from cross-widget series configs. See DATA_PROVIDER_SPEC.md §2.4.
   */
  export let widgetId: string = "";
  export let widgetTitle: string = "";
  /** #092: pipeline reach so the block can offer recovery when steps hid every row. */
  export let pipelineStepCount: number = 0;
  export let pipelineInputRowCount: number = 0;
  /**
   * #118: the host already applied `config.subFilter` upstream of the transform
   * pipeline (canonical order A→C→B). The block still owns the filter UI, it
   * just must not filter the frame a second time.
   */
  export let scopeApplied: boolean = false;
  /**
   * #169: raised by the widget header when the user presses the block's own
   * primary action. A counter rather than a callback, so the action runs in the
   * component that already owns the interaction instead of the header growing a
   * second, differently-behaving way to create a record.
   */
  export let primaryActionSignal: number = 0;
  /**
   * #184: which of the project's sources this block shows, and whether that
   * could be resolved. Defaulted so any other mounter is unaffected.
   *
   * `broken` and `pending` are rendered as themselves below. That is the whole
   * reason the resolver returns four cases instead of a frame and a boolean:
   * "the filter matched nothing", "the source you named is gone" and "the data
   * has not arrived" are one picture on screen — an empty table — and they need
   * three different reactions from the user.
   */
  export let namedSource: NamedSourceView = { kind: "ok", frame: { fields: [], records: [] }, label: undefined };
  /**
   * #139: this block reads a source it cannot safely write to.
   *
   * A linked-source block renders another project's records but is handed the
   * PARENT dashboard's `api` and `project`, so creating a record lands it in the
   * wrong project and row edits go through the wrong api. Until a
   * source-specific write API exists, data writes are disabled here.
   *
   * Config writes are NOT affected: a view tab or a block filter belongs to the
   * widget in the parent dashboard, which is exactly where they are stored.
   *
   * #C4: only DataTableContent (Table already treats `readonly` fully) is
   * handed this folded into `readonly`. Board, Calendar and Gallery receive
   * it separately as `dataReadOnly` — see BoardView.svelte for why folding it
   * into their `readonly` would have been wrong.
   */
  export let sourceReadOnly: boolean = false;
  /**
   * #136: what this block is actually reading. When the source is not `ready`
   * the block renders a state instead of records — it used to render the parent
   * project's records instead, which is data from somewhere the user did not ask
   * for, presented as if it were theirs.
   */
  export let sourceState: BlockSource = { kind: "parent", frame: { fields: [], records: [] } as unknown as DataFrame };
  /** i3-final (B4): the dashboard view's table settings; its field list is the default of every table tab (fieldLayout.ts). */
  export let dashboardTableConfig: DataTableConfig | undefined = undefined;

  const dispatch = createEventDispatcher<{
    configChange: Record<string, unknown>;
    fieldPresetsChange: {
      fieldPresets: FieldPreset[];
      activeFieldPresetId: string | undefined;
    };
    openPipeline: void;
    clearPipeline: void;
  }>();

  // ── Canvas Selection Bus (#Phase4) ─────────────────────────
  const _ctx = getContext<SelectionStore | undefined>(SELECTION_CONTEXT_KEY);
  const canvasStore = _ctx ?? writable(EMPTY_SELECTION);

  // #114 (E7): composeEffectiveFilter consolidates linked + canvas selection.
  // When linkedSelection is configured and valid, it maps the selection through
  // the relationField. When validation fails, falls back to canvas condition.
  // F3b: a master-side link narrows by the master rows' own links
  // (masterSideFilter.ts), not by a condition on this block's records — so
  // neither the linked condition nor the plain canvas one applies here.
  $: masterSide = linkedSelection?.relationSide === "master" && linkedSelectionValidation === "valid";
  $: masterSelected = masterSide && isMasterSelection($canvasStore, linkedSelection?.sourceWidgetId);
  $: effectiveConditions = composeEffectiveFilter({
    userFilters: [],
    selection: masterSide ? EMPTY_SELECTION : $canvasStore,
    myWidgetId: widgetId,
    linkedSelection: masterSide ? undefined : linkedSelection,
    validationResult: linkedSelectionValidation,
  });
  $: autoFilter = effectiveConditions.length > 0 ? effectiveConditions[0] : null;

  // #114 (E4): three-state label derived from validation + canvas activity.
  // #149: "relation" now means the relation is actually narrowing this block,
  // not merely that it is configured. A valid but idle link said
  // "Filtered by relation" while showing every record — the label described the
  // wiring, and the user read it as a description of the data.
  $: selectionActive = $canvasStore.source !== null && $canvasStore.values.length > 0;
  $: filterLabel = (() => {
    if (linkedSelection && linkedSelectionValidation === "valid") {
      return selectionActive ? ("relation" as const) : ("relation-idle" as const);
    }
    if (linkedSelection && linkedSelectionValidation !== undefined && linkedSelectionValidation !== "valid") return "broken" as const;
    if (selectionActive) return "canvas" as const;
    return null;
  })();
  // #149: which record the relation is pointing at, so the label can say it.
  $: selectedLabel = $canvasStore.values.length === 1
    ? String($canvasStore.values[0]).replace(/^\[\[|\]\]$/g, "")
    : `${$canvasStore.values.length}`;

  // #099.1 — block-level filter (WidgetDataContext.subFilter, SPEC §3.4):
  // applied through the canonical filterEvaluator BEFORE the linked-selection
  // auto-filter, instantly on every pill/builder change.
  //
  // #118 (ADR A→C→B): when the host already narrowed the frame by this same
  // subFilter ahead of the transform pipeline, `scopeApplied` is set and
  // re-applying here is skipped — a reshape step may have renamed or dropped
  // the fields the conditions name, which would drop every row.
  // #184: what this block says about the source it was pointed at. The copy
  // lives in a pure function so "three states say three different things" is
  // executable — this component cannot be mounted in jest (a require cycle
  // through BoardView), so inline markup could only ever be grep-checked.
  $: sourceNotice = namedSourceNotice(namedSource);

  $: subFilter = config["subFilter"] as FilterDefinition | undefined;
  $: hasSubFilter =
    !!subFilter &&
    ((subFilter.conditions?.length ?? 0) > 0 || (subFilter.groups?.length ?? 0) > 0);
  $: subFiltered =
    hasSubFilter && !scopeApplied ? applyFilter(frame, subFilter as FilterDefinition) : frame;

  $: effectiveFrame = autoFilter
    ? { ...subFiltered, records: filterByLinkedSelection(subFiltered.records, autoFilter, subFiltered.fields, autoFilter.field === $canvasStore.field ? $canvasStore.dateGrouping : undefined) }
    : masterSelected && masterFrame && linkedSelection
      ? { ...subFiltered, records: filterByMasterSide(masterUniverse ?? frame, subFiltered.records, masterFrame, $canvasStore.values, linkedSelection.relationField) }
      : subFiltered;

  function handleSubFilterChange(e: CustomEvent<FilterDefinition | undefined>) {
    const next = { ...config };
    if (e.detail) next["subFilter"] = e.detail;
    else delete next["subFilter"];
    dispatch("configChange", next);
  }

  $: tabs = (config["viewTabs"] as ViewTab[]) ?? [];
  $: activeTabId = String(config["activeTabId"] ?? tabs[0]?.id ?? "");
  $: activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  $: embeddedAgendaKey = `block:${project?.id ?? ""}:${widgetId}:${activeTab?.id ?? ""}`;

  // i3-final (B3): a tab may follow a view of the project it reads (the source
  // project for a linked-source block, else this one). Its config, sort and
  // filter then come from that view, live; `effectiveFrame` already carries the
  // block's own filter, so the view's filter narrows it further (AND).
  $: sourceProjectId = sourceState.kind === "ready" ? sourceState.projectId : project?.id;
  $: sourceProject = $settings.projects.find((p) => p.id === sourceProjectId) ?? project;
  $: sourceViews = sourceProject?.views ?? ([] as ViewDefinition[]);
  $: resolvedTab = activeTab ? resolveTabView(activeTab, sourceViews) : undefined;
  $: embeddedSettingsView = activeTab ? embeddedViewDefinition(activeTab, resolvedTab?.config ?? {}) : undefined;
  $: tabScope = scopeTabFrame(effectiveFrame, resolvedTab, hasSubFilter || autoFilter !== null || masterSelected);
  $: activeTabTableConfig = inheritFieldLayout(resolvedTab?.config as DataTableConfig | undefined, dashboardTableConfig);

  function replaceTab(next: ViewTab) {
    dispatch("configChange", { ...config, viewTabs: tabs.map((t) => (t.id === next.id ? next : t)) });
  }
  $: tabMenuExtras = (tab: ViewTab) =>
    tabLinkMenu(tab, sourceViews, (key, fallback) => $i18n.t(key, { defaultValue: fallback }), {
      link: (t, view) => replaceTab(linkTab(t, view)),
      unlink: (t) => replaceTab(unlinkTab(t, sourceViews)),
    });

  function handleTabSwitch(e: CustomEvent<string>) {
    dispatch("configChange", {
      ...config,
      activeTabId: e.detail,
    });
  }

  // #088: tabs are created WITH a type and named by it («Board», «Table 2»).
  const VIEW_TYPE_LABELS: Record<string, { key: string; def: string }> = {
    table: { key: "views.dashboard.database-call.view-type.table", def: "Table" },
    board: { key: "views.dashboard.database-call.view-type.board", def: "Board" },
    calendar: { key: "views.dashboard.database-call.view-type.calendar", def: "Calendar" },
    gallery: { key: "views.dashboard.database-call.view-type.gallery", def: "Gallery" },
  };

  function handleTabAdd(e: CustomEvent<ViewTab["viewType"]>) {
    addTab(typeof e.detail === "string" ? e.detail : "table");
  }

  function addTab(viewType: ViewTab["viewType"]) {
    const meta = VIEW_TYPE_LABELS[viewType] ?? VIEW_TYPE_LABELS["table"]!;
    const base = $i18n.t(meta.key, { defaultValue: meta.def });
    const sameType = tabs.filter((t) => t.viewType === viewType).length;
    const newTab: ViewTab = {
      id: `tab-${Date.now()}`,
      label: sameType > 0 ? `${base} ${sameType + 1}` : base,
      viewType,
      config: initialEmbeddedConfig(viewType),
    };
    dispatch("configChange", {
      ...config,
      viewTabs: [...tabs, newTab],
      activeTabId: newTab.id,
    });
  }

  // ── #065 empty states ───────────────────────────────────────
  // "No matches" (auto-filter narrowed everything away) vs "no records
  // at all" — only the former offers a clear-filter action.
  $: isFilterEmpty =
    effectiveFrame.records.length === 0 && frame.records.length > 0;

  // #092: the transform pipeline consumed input rows yet emitted nothing — a
  // recoverable dead-end distinct from filter/empty-source states.
  $: pipelineHidAll =
    pipelineStepCount > 0 &&
    pipelineInputRowCount > 0 &&
    effectiveFrame.records.length === 0 &&
    !isFilterEmpty;

  // #169. The header outlives the content: on a COLLAPSED widget this component
  // is not mounted at all, so a signal raised while collapsed arrives as a
  // mount-time value rather than as a change, and comparing against 0 is what
  // makes that click work instead of doing nothing. The host resets the signal
  // on every collapse toggle, so a later expand cannot replay a spent one.
  let seenPrimarySignal = 0;
  let newRowSignal = 0;
  let firstRecordDraftOpen = false;
  let firstRecordVersion = 0, firstRecordContext = "", alive = true;
  onDestroy(() => { alive = false; firstRecordVersion++; });
  function syncFirstRecordContext(next: string): void {
    if (firstRecordContext === next) return;
    firstRecordContext = next;
    closeFirstRecordDraft();
  }
  function closeFirstRecordDraft(): void { firstRecordVersion++; firstRecordDraftOpen = false; }
  $: syncFirstRecordContext(JSON.stringify([creationContextKey(project, sourceProjectId, fields, creationConditions, readonly || sourceReadOnly, api), activeTab?.id, sourceState.kind, namedSource.kind]));
  $: if (primaryActionSignal > seenPrimarySignal) {
    seenPrimarySignal = primaryActionSignal;
    runPrimaryAction();
  }

  /**
   * Add a record through whichever creation path is actually on screen.
   *
   * With rows present the table shows an inline «+ New» at the body end. With
   * none, the empty state opens the shared note draft in this view.
   *
   * A NON-TABLE tab with records is the case that must do nothing, and the
   * adversarial review of #169 is why it is written out rather than left to
   * fall through: Board, Calendar and Gallery each create a record with the
   * context of what you are looking at — the column's value, the day you
   * clicked, the active filter. The generic table draft has none of that
   * view-specific context, so this guard must stop it on non-table tabs. The
   * header does not offer the action for those blocks at all
   * (`primaryActionFor`), and this guard is the second lock on the same door.
   */
  function runPrimaryAction() {
    if (readonly || sourceReadOnly || !project) return;
    // A broken named source renders a notice INSTEAD of the table, so the
    // inline row this would open does not exist. The frame behind it is the
    // whole project, so the row-count test below would happily raise a signal
    // nothing is listening to — the silent-nothing defect #169 closed for a
    // collapsed widget, returning through a different door. The header does not
    // offer the action here either; this is the second lock.
    if (namedSource.kind === "broken") return;
    if (activeTab && activeTab.viewType !== "table") return;
    if (viewFrame.records.length > 0) newRowSignal += 1;
    else openFirstRecordDraft();
  }

  function openFirstRecordDraft(): void {
    if (!alive || readonly || sourceReadOnly || !project || namedSource.kind === "broken") return;
    firstRecordVersion++;
    firstRecordDraftOpen = true;
  }

  async function saveFirstRecord(
    name: string,
    templatePath: string,
    targetProject: ProjectDefinition,
    approved: SuggestedNoteProperties = firstRecordSuggestions,
  ): Promise<void> {
    if (!alive || !firstRecordDraftOpen || readonly || sourceReadOnly) return;
    const version = firstRecordVersion;
    await api.addRecord(createDataRecord(name, targetProject, approved), JSON.parse(JSON.stringify(fields)) as DataField[], templatePath);
    if (alive && firstRecordVersion === version) closeFirstRecordDraft();
  }

  function handleClearCanvasFilter() {
    // «Clear filter» honors EVERY source of narrowing: the canvas selection
    // and the block's own subFilter (#099.1).
    _ctx?.clearSelection();
    if (subFilter) {
      const next = { ...config };
      delete next["subFilter"];
      dispatch("configChange", next);
    }
  }

  function handleDataTableConfigChange(e: CustomEvent<DataTableConfig>) {
    if (readonly || !activeTab) return;
    // i3-final (B4): store only what the tab says itself, not the dashboard's
    // field list it was shown with — or that list would freeze into the tab.
    const own = detachInherited(e.detail, activeTab.config as DataTableConfig, dashboardTableConfig);
    const updatedTabs = tabs.map((t) =>
      t.id === activeTab.id
        ? { ...t, config: own as unknown as Record<string, unknown> }
        : t
    );
    dispatch("configChange", {
      ...config,
      viewTabs: updatedTabs,
    });
  }

  function handleViewConfigChange(cfg: Record<string, unknown>) {
    if (readonly || !activeTab) return;
    // One block-local event carries the fork, including effective sort/filter.
    // Neither the source project nor other blocks following it are changed.
    replaceTab(localTabWithConfig(activeTab, sourceViews, cfg));
  }

  function handleTabRemove(e: CustomEvent<string>) {
    const id = e.detail;
    const updated = tabs.filter((t) => t.id !== id);
    const newActiveId =
      activeTabId === id ? (updated[0]?.id ?? "") : activeTabId;
    dispatch("configChange", {
      ...config,
      viewTabs: updated,
      activeTabId: newActiveId,
    });
  }

  function handleTabRename(e: CustomEvent<{ id: string; label: string }>) {
    const { id, label } = e.detail;
    dispatch("configChange", {
      ...config,
      viewTabs: tabs.map((t) => (t.id === id ? { ...t, label } : t)),
    });
  }

  // Derived helpers for embedded Board/Calendar/Gallery. i3-final (B3): they
  // read the tab's resolved view (linked or own) and its sorted, filtered
  // frame; the board learns that sort and filter are active, like a project
  // board does, instead of a fixed «no sort, no filter» and an identity sort.
  $: viewFrame = tabScope.frame;
  $: creationConditions = [...prefillConditions(subFilter), ...tabScope.filterConditions];
  $: firstRecordSuggestions = writableNoteSuggestions(getFilterValuesFromConditions(creationConditions), fields);
  $: getRecord = (id: string) => viewFrame.records.find((r) => r.id === id);
  $: tabSort = resolvedTab?.sort;
  $: sortRecords = (records: ReadonlyArray<DataRecord>): DataRecord[] => sortTabRecords(records, tabSort);
  $: boardConfig = (resolvedTab?.config ?? {}) as BoardConfig;
  $: calendarConfig = resolvedTab?.config as CalendarConfig | undefined;
  $: galleryConfig = resolvedTab?.config as GalleryConfig | undefined;
  let dataVersion = 0;
  $: { void viewFrame; dataVersion++; }

  function handleBoardConfigChange(cfg: BoardConfig) {
    handleViewConfigChange(cfg as unknown as Record<string, unknown>);
  }
  function handleCalendarConfigChange(cfg: CalendarConfig) {
    handleViewConfigChange(cfg as unknown as Record<string, unknown>);
  }
  function handleGalleryConfigChange(cfg: GalleryConfig) {
    handleViewConfigChange(cfg as unknown as Record<string, unknown>);
  }

  // ── DataProvider registration (#031.3) ──────────────────────
  // Each Database Window registers itself as a named data source on
  // the surrounding canvas so cross-widget consumers (Chart, Stats)
  // can subscribe via series config. See DATA_PROVIDER_SPEC.md §2.4.
  // Registry is optional: legacy stack-mode canvases that don't set
  // context still work — registration is just skipped.
  const registry = getContext<DataProviderRegistry | undefined>(
    DATA_PROVIDER_REGISTRY_CONTEXT_KEY
  );
  const providerFrame = writable<DataFrame>(frame);
  $: providerFrame.set(effectiveFrame);

  let registeredProvider: DataProvider | null = null;

  onMount(() => {
    if (!registry || !widgetId) return;
    registeredProvider = {
      id: widgetId,
      name: widgetTitle || widgetId,
      frame$: { subscribe: providerFrame.subscribe },
      refresh() {
        providerFrame.set(effectiveFrame);
      },
    };
    registry.register(registeredProvider);
  });

  onDestroy(() => {
    if (registry && registeredProvider) {
      registry.unregister(registeredProvider.id);
    }
  });
</script>

<div class="ppp-database-call-block">
  <!--
    #136: an external source that is not ready gets a state, never a substitute.
    This branch comes FIRST, ahead of the tabs check: a block whose source is
    gone should say so rather than offering to configure views over nothing.
  -->
  {#if sourceState.kind === "loading"}
    <EmptyState
      icon="loader"
      title={$i18n.t("views.dashboard.database-call.source-loading", {
        defaultValue: "Loading the linked project…"
      })}
    />
  {:else if sourceState.kind === "unavailable"}
    <EmptyState
      icon="unlink"
      title={$i18n.t("views.dashboard.database-call.source-unavailable", {
        defaultValue: "Linked project unavailable"
      })}
      hint={$i18n.t("views.dashboard.database-call.source-unavailable-hint", {
        defaultValue: "The project this block reads was not found: {{id}}",
        id: sourceState.projectId
      })}
    />
  {:else if sourceState.kind === "error"}
    <EmptyState
      icon="alert-triangle"
      title={$i18n.t("views.dashboard.database-call.source-error", {
        defaultValue: "Could not load the linked project"
      })}
      hint={sourceState.message}
    />
  {:else if sourceNotice && sourceNotice.placement === "screen"}
    <!--
      #184. AFTER the sourceState chain: a block reading another project ignores
      `sourceId` by construction, so the external state wins. The order WITHIN
      the notice matters too and is decided in the resolver: `pending` beats
      `broken`, because the provider writes `frameParts` inside its query
      promise and a block can read the previous project's parts for an instant
      when the user switches projects — otherwise that flashes "your source is
      gone" on every switch.
    -->
    <EmptyState
      icon={sourceNotice.icon}
      title={$i18n.t(sourceNotice.key, { defaultValue: sourceNotice.fallback, ...sourceNotice.vars })}
      hint={sourceNotice.hint ?? ""}
    />
  {:else if tabs.length === 0}
    <EmptyState
      icon="database"
      title={$i18n.t("views.dashboard.database-call.empty", {
        defaultValue: "No views configured"
      })}
    >
      <svelte:fragment slot="actions">
        {#if !readonly}
          <button on:click={() => addTab("table")}>
            {$i18n.t("views.dashboard.database-call.add-first", {
              defaultValue: "Add first view"
            })}
          </button>
        {/if}
      </svelte:fragment>
    </EmptyState>
  {:else}
    <!-- w4-p10a (N8): the block's views and its filter share one row. -->
    <div class="ppp-dbc-head" class:ppp-dbc-head--docked={!!$blockHeaderControlsHost} use:moveTableControls={$blockHeaderControlsHost}>
      <ViewTabBar
        {tabs}
        {activeTabId}
        {readonly}
        menuExtras={tabMenuExtras}
        on:tabSwitch={handleTabSwitch}
        on:tabAdd={handleTabAdd}
        on:tabRemove={handleTabRemove}
        on:tabRename={handleTabRename}
      />
      <BlockFilterBar
        filter={subFilter}
        fields={frame.fields}
        records={frame.records}
        {readonly}
        on:change={handleSubFilterChange}
      />
      <div class="ppp-dbc-table-controls" use:tableControlsHost></div>
      {#if $isMobileDevice && project && activeTab?.viewType === "calendar"}
        <button type="button" class="clickable-icon" data-embedded-agenda-toggle
          aria-label={$i18n.t("views.calendar.agenda.title")}
          aria-expanded={$agendaDrawer[embeddedAgendaKey] === true}
          on:click={() => toggleAgendaDrawer(embeddedAgendaKey)}>
          <Icon name="panel-right" size="sm" />
        </button>
      {/if}
      {#if !readonly && activeTab && embeddedSettingsView && activeTab.viewType !== "table" && isRenderableTab(activeTab)}
        {#key activeTab.id}
          <EmbeddedViewSettings
            view={embeddedSettingsView}
            fields={viewFrame.fields}
            linkedName={resolvedTab?.view?.name}
            onUnlink={resolvedTab?.link === "live" ? () => activeTab && replaceTab(unlinkTab(activeTab, sourceViews)) : undefined}
            onChange={handleViewConfigChange} />
        {/key}
      {/if}
    </div>
    {#if filterLabel === "relation" && masterSide}
      <span class="ppp-dbc-filter-label ppp-dbc-filter-label--relation" aria-label={$i18n.t("views.dashboard.database-call.filtered-by-relation")}>
        {$i18n.t("views.dashboard.database-call.filter-master", {
          name: selectedLabel,
          field: linkedSelection?.relationField ?? "",
        })}
      </span>
    {:else if filterLabel === "relation"}
      <span class="ppp-dbc-filter-label ppp-dbc-filter-label--relation" aria-label={$i18n.t("views.dashboard.database-call.filtered-by-relation")}>
        {$i18n.t("views.dashboard.database-call.filter-label.relation-named", {
          defaultValue: "Showing records where {{field}} is {{value}}",
          field: linkedSelection?.relationField ?? "",
          value: selectedLabel,
        })}
      </span>
    {:else if filterLabel === "relation-idle"}
      <span class="ppp-dbc-filter-label ppp-dbc-filter-label--relation" aria-label={$i18n.t("views.dashboard.database-call.linked-by-relation")}>
        {$i18n.t("views.dashboard.database-call.filter-label.relation-idle", {
          defaultValue: "Linked through {{field}} — select a row to narrow this block",
          field: linkedSelection?.relationField ?? "",
        })}
      </span>
    {:else if filterLabel === "canvas"}
      <span class="ppp-dbc-filter-label ppp-dbc-filter-label--canvas" aria-label={$i18n.t("views.dashboard.database-call.filtered-by-canvas")}>
        {$i18n.t("views.dashboard.database-call.filter-label.canvas", { defaultValue: "Filtered by canvas selection" })}
      </span>
    {:else if filterLabel === "broken" && !linkedSelection?.relationField}
      <!--
        #188. "Relation '' is broken (missing-relation)" is what this said when
        no field had been chosen yet — an empty name, a technical reason, and
        the word "broken" for something that was never set up. Not configured
        and configured-then-broken are different situations and now read as
        different sentences.
      -->
      <span class="ppp-dbc-filter-label ppp-dbc-filter-label--broken" aria-label={$i18n.t("views.dashboard.database-call.relation-not-configured")}>
        {$i18n.t("views.dashboard.database-call.filter-label.relation-unset", {
          defaultValue: "No field chosen to link by — this block shows every record",
        })}
      </span>
    {:else if filterLabel === "broken"}
      <span class="ppp-dbc-filter-label ppp-dbc-filter-label--broken" aria-label={$i18n.t("views.dashboard.database-call.relation-broken")}>
        {selectionActive
          ? $i18n.t("views.dashboard.database-call.filter-label.broken-v2", {
              defaultValue:
                "Relation '{{field}}' is broken ({{reason}}) — this block is filtered by the plain selection instead",
              field: linkedSelection?.relationField ?? "",
              reason: linkedSelectionValidation ?? "",
            })
          : $i18n.t("views.dashboard.database-call.filter-label.broken-idle", {
              defaultValue:
                "Relation '{{field}}' is broken ({{reason}}) — this block shows every record",
              field: linkedSelection?.relationField ?? "",
              reason: linkedSelectionValidation ?? "",
            })}
      </span>
    {/if}
    {#if resolvedTab?.link === "live" && resolvedTab.view}
      <span class="ppp-dbc-filter-label ppp-dbc-filter-label--linked" data-tab-link="live">
        {$i18n.t("views.dashboard.database-call.linked-view-label", {
          defaultValue: "Follows the project view {{name}}",
          name: resolvedTab.view.name,
        })}
      </span>
      <span class="ppp-dbc-filter-label" data-local-settings-hint>
        {$i18n.t("views.dashboard.database-call.local-settings-hint")}
      </span>
    {:else if resolvedTab?.link === "missing"}
      <span class="ppp-dbc-filter-label ppp-dbc-filter-label--broken" data-tab-link="missing">
        {$i18n.t("views.dashboard.database-call.linked-view-missing", {
          defaultValue: "The linked view was deleted — this tab shows its own settings",
        })}
      </span>
    {/if}
    <div
      class="ppp-database-call-content"
      class:ppp-database-call-content--visual={activeTab && activeTab.viewType !== "table" && isRenderableTab(activeTab)}
      role="tabpanel"
      id="ppp-tab-panel-{activeTabId}"
      aria-labelledby="ppp-tab-{activeTabId}"
    >
      {#if activeTab}
        {#if activeTab.viewType === "table"}
          {#if pipelineHidAll}
            <EmptyState
              icon="filter-x"
              title={$i18n.t("views.dashboard.database-call.pipeline-hid-all", {
                defaultValue: "The pipeline removed every row",
                count: pipelineStepCount,
              })}
            >
              <svelte:fragment slot="actions">
                {#if !readonly}
                  <button on:click={() => dispatch("openPipeline")}>
                    {$i18n.t("views.dashboard.database-call.open-pipeline", {
                      defaultValue: "Open pipeline"
                    })}
                  </button>
                  <button on:click={() => dispatch("clearPipeline")}>
                    {$i18n.t("views.dashboard.database-call.clear-pipeline", {
                      defaultValue: "Clear pipeline"
                    })}
                  </button>
                {/if}
              </svelte:fragment>
            </EmptyState>
          {:else if isFilterEmpty}
            <EmptyState
              icon="filter-x"
              title={$i18n.t("views.dashboard.database-call.no-matches", {
                defaultValue: "No matches"
              })}
            >
              <svelte:fragment slot="actions">
                <button on:click={handleClearCanvasFilter}>
                  {$i18n.t("views.dashboard.database-call.clear-filter", {
                    defaultValue: "Clear filter"
                  })}
                </button>
              </svelte:fragment>
            </EmptyState>
          {:else if viewFrame.records.length === 0 && firstRecordDraftOpen && project}
            <div class="ppp-dbc-first-record-draft">
              {#key firstRecordVersion}
              <NoteDraft
                {project}
                suggestions={firstRecordSuggestions}
                onSave={saveFirstRecord}
                onCancel={closeFirstRecordDraft}
              />
              {/key}
            </div>
          {:else if viewFrame.records.length === 0}
            <EmptyState
              icon="database"
              title={$i18n.t("views.dashboard.database-call.no-records", {
                defaultValue: "No records yet"
              })}
              hint={sourceNotice && sourceNotice.placement === "hint"
                ? $i18n.t(sourceNotice.key, { defaultValue: sourceNotice.fallback, ...sourceNotice.vars })
                : ""}
            >
              <svelte:fragment slot="actions">
                {#if !readonly && !sourceReadOnly && project}
                  <button on:click={openFirstRecordDraft}>
                    {$i18n.t("views.dashboard.database-call.add-first-record", {
                      defaultValue: "Add first record"
                    })}
                  </button>
                {/if}
              </svelte:fragment>
            </EmptyState>
          {:else}
            {#key activeTab.id}<DataTableContent
              frame={viewFrame}
              {api}
              readonly={readonly || sourceReadOnly}
              {getRecordColor}
              {fields}
              config={activeTabTableConfig}
              {fieldPresets}
              {activeFieldPresetId}
              {project}
              sourceProjectId={sourceState.kind === "ready" ? sourceState.projectId : undefined}
              {widgetId}
              {newRowSignal}
              {creationConditions}
              on:configChange={handleDataTableConfigChange}
              on:fieldPresetsChange={(e) => dispatch("fieldPresetsChange", e.detail)}
            />{/key}
          {/if}
        {:else if activeTab.viewType === "board" && project}
          {#key activeTab.id}
          <BoardView
            embedded={true}
            {project}
            frame={viewFrame}
            {api}
            readonly={readonly || sourceReadOnly}
            dataReadOnly={sourceReadOnly}
            {getRecordColor}
            {sortRecords}
            {getRecord}
            config={boardConfig}
            onConfigChange={handleBoardConfigChange}
            hasSort={tabScope.hasSort}
            hasFilter={tabScope.hasFilter}
            filterConditions={creationConditions}
          />
          {/key}
        {:else if activeTab.viewType === "calendar" && project}
          {#key activeTab.id}
          <CalendarView
            embedded={true}
            agendaProject={sourceProject}
            agendaKey={embeddedAgendaKey}
            {project}
            frame={viewFrame}
            {api}
            readonly={readonly || sourceReadOnly}
            dataReadOnly={sourceReadOnly}
            {getRecordColor}
            config={calendarConfig}
            onConfigChange={handleCalendarConfigChange}
            filterConditions={creationConditions}
            {dataVersion}
          />
          {/key}
        {:else if activeTab.viewType === "gallery" && project}
          {#key activeTab.id}
          <GalleryView
            {project}
            frame={viewFrame}
            {api}
            readonly={readonly || sourceReadOnly}
            dataReadOnly={sourceReadOnly}
            {getRecordColor}
            config={galleryConfig}
            filterConditions={creationConditions}
            onConfigChange={handleGalleryConfigChange}
          />
          {/key}
        {:else if !isRenderableTab(activeTab)}
          <!--
            i3-final (B3): list, timeline, chart and stats tabs were never
            creatable here; a stored one says what it is and what to do,
            instead of a placeholder line promising a future.
          -->
          <EmptyState
            icon="layout-grid"
            title={$i18n.t("views.dashboard.database-call.tab-unavailable", {
              defaultValue: "This kind of view cannot be shown in a block"
            })}
            hint={$i18n.t("views.dashboard.database-call.tab-unavailable-hint", {
              defaultValue: "Delete this view from the tab menu, or add a table, board, calendar or gallery view."
            })}
          />
        {:else}
          <EmptyState
            icon="folder-x"
            title={$i18n.t("views.dashboard.database-call.tab-needs-project", {
              defaultValue: "This view needs a project to show"
            })}
          />
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .ppp-database-call-block {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .ppp-database-call-content {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .ppp-dbc-first-record-draft {
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    justify-content: center;
    min-height: 0;
    overflow: auto;
    padding: var(--size-4-3);
  }
  .ppp-dbc-first-record-draft :global(.ppp-note-draft) {
    max-width: 32rem;
  }
  .ppp-database-call-content--visual {
    flex: 1 1 30em;
    height: 30em;
    max-height: 65vh;
    min-height: 12em;
    overflow: auto;
  }

  .ppp-dbc-filter-label {
    display: inline-block;
    padding: 0.125rem 0.5rem;
    font-size: var(--font-ui-smaller);
    border-radius: var(--radius-s, 0.25rem);
    line-height: 1.4;
  }

  .ppp-dbc-filter-label--relation {
    color: var(--color-green, var(--text-success));
    background: color-mix(in srgb, var(--color-green, var(--text-success)) 12%, var(--background-secondary));
  }

  .ppp-dbc-filter-label--canvas {
    color: var(--interactive-accent);
    background: color-mix(in srgb, var(--interactive-accent) 12%, var(--background-secondary));
  }

  /* i3-final (B3): a tab following a project view says which one. */
  .ppp-dbc-filter-label--linked {
    color: var(--text-muted);
    background: var(--background-secondary);
  }

  .ppp-dbc-filter-label--broken {
    color: var(--text-warning, var(--text-muted));
    background: color-mix(in srgb, var(--text-warning, orange) 12%, var(--background-secondary));
  }
  /* w4-p10a (N8): views and filter in one row; the strip scrolls, the filter stays. */
  .ppp-dbc-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    min-width: 0;
    border-bottom: var(--ppp-border-width) solid var(--background-modifier-border);
  }
  .ppp-dbc-head :global(.ppp-view-tab-bar) {
    flex: 1 1 8em;
    min-width: 0;
    border-bottom: none;
  }
  .ppp-dbc-head--docked { border-bottom: none; }
  .ppp-dbc-table-controls { flex: 0 1 auto; min-width: 0; max-width: 100%; }
  .ppp-dbc-table-controls:empty { display: none; }
  .ppp-dbc-table-controls :global(.ppp-t2-controlbar) { padding: 0; border-bottom: none; }
</style>
