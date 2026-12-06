<script lang="ts">
  import type { DataFrame, DataRecord } from "src/lib/dataframe/dataframe";
  import { settings } from "src/lib/stores/settings";
  import type { ViewApi } from "src/lib/viewApi";
  import type {
    ProjectDefinition,
    ProjectId,
    SortDefinition,
    ViewDefinition,
    ViewId,
  } from "src/settings/settings";
  import { applyFilter, matchesCondition } from "./filterFunctions";
  import { enrichFrameWithAllRelations } from "src/lib/engine/crossProjectResolver";
  import { applyComputedColumns } from "src/lib/relations/computedColumns";
  import { prefillConditions } from "src/lib/helpers";
  import { guarded } from "src/lib/errors/guarded";
  import { externalFrameInvalidation } from "src/lib/stores/externalFrameInvalidation";
  import { applyDeclaredFieldTypes, conditionFieldsKnown, extractRelationTargetIds, getRecordColor as computeRecordColor } from "./viewHelpers";

  import { useView } from "./useView";
  import { bindViewOwner } from "./viewOwner";
  import { applySort, sortRecords } from "./viewSort";
  import RecordCardView from "src/ui/components/RecordCardView/RecordCardView.svelte";
  import { recordPeek, closePeek } from "src/lib/stores/recordPeek";
  import { mayPeekSave, nextSaveAuthority, resolvePeek, type PeekSaveAuthority } from "src/lib/record/peekResolution";
  import { openRecord } from "src/lib/record/openRecord";
  import { app as obsidianApp } from "src/lib/stores/obsidian";
  import { get } from "svelte/store";
  import { onMount } from "svelte";
  import { TFile } from "obsidian";

  /**
   * Specify the project.
   */
  export let project: ProjectDefinition;

  /**
   * Specify the view.
   */
  export let view: ViewDefinition;

  /**
   * Specify the data to display in the view.
   */
  export let frame: DataFrame;

  /**
   * Specify whether the view is read-only.
   */
  export let readonly: boolean;

  /**
   * Specify the API for updating the data.
   */
  export let api: ViewApi;

  /**
   * Specify a callback for updating the view configuration.
   */
  export let onConfigChange: (
    projectId: ProjectId,
    viewId: ViewId,
    cfg: Record<string, any>
  ) => void;

  $: handleConfigChange = bindViewOwner(project.id, view.id, onConfigChange);

  // Clean up any filter conditions for non-existing fields.
  // Guard: skip when frame is empty (initial load) to prevent deleting valid conditions
  // before the first data query completes.
  $: if (frame.fields.length > 0) {
    // Declared rollups count: they are columns with no key in any note.
    const fieldNames = conditionFieldsKnown(
      frame.fields.map((field) => field.name),
      project.fieldConfig as import("./viewHelpers").FieldConfigRelationMap | undefined
    );
    const nConds = viewFilter.conditions.length;
    const filtered = viewFilter.conditions.filter((cond) => fieldNames.has(cond.field));
    if (nConds !== filtered.length) {
      settings.updateView(project.id, {
        ...view,
        filter: {
          conjunction: viewFilter?.conjunction ?? "and",
          conditions: filtered,
        },
      });
    }
  }

  $: viewFilter = view.filter ?? { conjunction: "and", conditions: [] };

  // ── Cross-project enrichment (Stage A / M0.4) ─────────────
  // Anchored in: docs/IMPLEMENTATION_BLUEPRINT.md §A.4.
  // When `project.fieldConfig` declares relation/rollup fields, we walk those
  // declarations, resolve each unique `targetProjectId` via the ViewApi
  // closure, and produce an enriched DataFrame with `__resolved__<field>`
  // derived columns plus rollup-result derived columns. While external
  // frames are still loading the raw frame is used so views render
  // immediately; the next reactive tick re-renders with the enriched frame.

  let externalFramesMap: ReadonlyMap<string, DataFrame> = new Map();
  let lastTargetSet = "";
  let lastDataGenerationForLoad = -1;
  // #162 — the last invalidation tick this view refetched for.
  let lastInvalidationForLoad = -1;
  // Stage A.9 fix: monotonically-incrementing fetch token guards against
  // out-of-order async resolution when relationTargetIds or `frame` change
  // faster than `resolveExternalFrame` can settle. Only the most-recent
  // dispatch is allowed to commit `externalFramesMap`.
  let externalFetchToken = 0;

  $: relationTargetIds = extractRelationTargetIds(
    project.id,
    project.fieldConfig as import("./viewHelpers").FieldConfigRelationMap | undefined
  );

  $: {
    const key = relationTargetIds.join("|");
    // #162 — a change in the TARGET project must refresh this view.
    //
    // The load used to fire only when the target-id set changed or this view's
    // own frame did. Adding a session therefore left the client's rollup — and
    // every relation-derived column — showing the number from before, until the
    // client project happened to change or the view was reopened. That is the
    // essay's own scenario ("Number of sessions is computed automatically")
    // silently going stale, and it undercuts #141 rather than complementing it.
    //
    // `externalFrameInvalidation` is the tick `App.svelte` already bumps on
    // every vault create/modify/delete/rename, and it is what `DashboardCanvas`
    // has always listened to. The view simply was not subscribed.
    const invalidation = $externalFrameInvalidation;
    const needsLoad =
      key !== "" &&
      api.resolveExternalFrame !== undefined &&
      (key !== lastTargetSet ||
        dataGeneration !== lastDataGenerationForLoad ||
        invalidation !== lastInvalidationForLoad);
    if (needsLoad) {
      lastTargetSet = key;
      lastDataGenerationForLoad = dataGeneration;
      lastInvalidationForLoad = invalidation;
      const myToken = ++externalFetchToken;
      void (async () => {
        const next = new Map<string, DataFrame>();
        const resolveFn = api.resolveExternalFrame!;
        for (const id of relationTargetIds) {
          try {
            const f = await resolveFn(id);
            if (f) next.set(id, f);
          } catch (err) {
            console.warn(
              `[Projects+] enrichment: failed to resolve project '${id}'`,
              err
            );
          }
        }
        // Drop stale results: if another dispatch superseded us, abandon.
        if (myToken !== externalFetchToken) return;
        externalFramesMap = next;
      })();
    } else if (key === "" && externalFramesMap.size > 0) {
      externalFramesMap = new Map();
      lastTargetSet = "";
      // Invalidate any in-flight fetch so it does not commit later.
      externalFetchToken++;
    }
  }

  $: enrichedFrame = guarded("enrich", frame, () => {
    const fc = project.fieldConfig as
      | import("./viewHelpers").FieldConfigRelationMap
      | undefined;
    // A field the user typed as a relation reads as one from here on, whether
    // it holds one wikilink or many — before enrichment, so the derived
    // `__resolved__<field>` companion below inherits the same type.
    const declaredFrame = applyDeclaredFieldTypes(frame, fc);
    // Relation enrichment needs the external frames; rollups do not — a rollup
    // over a self-relation resolves against this very frame (#141), so the old
    // `externalFramesMap.size === 0` early return dropped a whole class of them.
    const enriched =
      externalFramesMap.size > 0
        ? enrichFrameWithAllRelations(declaredFrame, externalFramesMap)
        : declaredFrame;
    // Rollup values are folded in under the field's own name, so filter, sort
    // and cell renderers all see the aggregate without a separate column.
    // i2-data (R3): a formula property of the base is computed here.
    // w4-p01b: in dependency order — a rollup may read a formula of this
    // project, and a formula may read a rollup (computedColumns.ts).
    return applyComputedColumns(enriched, fc, project.id, externalFramesMap);
  });

  $: filteredFrame = guarded("filter", enrichedFrame, () => applyFilter(enrichedFrame, viewFilter));

  $: viewSort =
    view.sort.criteria.length > 0
      ? view.sort
      : ({
          criteria: [{ field: "path", order: "asc", enabled: true }],
        } satisfies SortDefinition);

  $: sortedFrame = applySort(filteredFrame, viewSort);

  // Track when actual source data changed (frame from DataFrameProvider).
  // Config-only settings writes re-trigger filter/sort (Svelte 3 object equality)
  // producing new arrays with same content. dataGeneration only increments when
  // the raw frame reference actually changes — indicating a real data update.
  let dataGeneration = 0;
  let prevFrameRef: DataFrame | undefined;
  $: {
    if (frame !== prevFrameRef) {
      prevFrameRef = frame;
      dataGeneration++;
    }
  }

  let recordCache: Record<string, DataRecord | undefined>;
  $: {
    frame;
    recordCache = {};
  }

  function getRecordColor(record: DataRecord): string | null {
    return computeRecordColor(
      record,
      view.colors ?? { conditions: [] },
      matchesCondition
    );
  }

  const applyViewSortToRecords = (
    records: ReadonlyArray<DataRecord>
  ): Array<DataRecord> => {
    return sortRecords([...records], viewSort);
  };

  const getRecord = (id: string) => {
    return (
      recordCache[id] ??
      (recordCache[id] = frame.records.find((record) => record.id === id))
    );
  };

  // Promote local widget filter to the global view filter.
  // Called via ProjectViewProps.saveViewFilter by views that expose such UX
  // (currently Database view — see filter-bridge chip).
  $: handleViewFilterChange = bindViewOwner(project.id, view.id, (ownerProject, ownerView, filter: typeof view.filter) => {
    const latest = get(settings).projects.find(p => p.id === ownerProject)?.views.find(v => v.id === ownerView);
    if (latest) settings.updateView(ownerProject, { ...latest, filter });
  });

  // ── #158 (L2) — the peek is RESOLVED, every tick, from identity ──────
  // The store carries `{id, projectId?, readonly?}`, never a copy (see
  // `stores/recordPeek.ts`), so a stale re-render can no longer hand the
  // editor back a value it already wrote over. An own record resolves
  // against `sortedFrame`, already used and not `frame`, so a record
  // filtered out of the view cannot be shown by it — the peek is a closer
  // look at what is on screen, not a back door around the filter. An
  // external record resolves against the same cached promise the
  // enrichment fetch above uses, guarded by the same token/invalidation.
  let peekExternalFrame: DataFrame | null | undefined = undefined;
  let peekExternalProjectId: string | undefined = undefined;
  let lastPeekInvalidation = -1;
  let peekFetchToken = 0;
  let renamedPeek: { file: TFile; path: string } | undefined;

  onMount(() => {
    const vault = get(obsidianApp)?.vault;
    const renameRef = vault?.on?.("rename", (file, oldPath) => {
      const target = get(recordPeek);
      if (!(file instanceof TFile) || target?.id !== oldPath || !peekWritable) return;
      renamedPeek = { file, path: file.path };
      recordPeek.set({ ...target, id: file.path });
    });
    const deleteRef = vault?.on?.("delete", file => {
      if (renamedPeek?.file === file) renamedPeek = undefined;
    });
    return () => {
      if (renameRef) vault.offref(renameRef);
      if (deleteRef) vault.offref(deleteRef);
    };
  });

  $: {
    const targetProjectId = $recordPeek?.projectId;
    if (targetProjectId === undefined) {
      peekExternalFrame = undefined;
      peekExternalProjectId = undefined;
    } else {
      const invalidation = $externalFrameInvalidation;
      if (targetProjectId !== peekExternalProjectId || invalidation !== lastPeekInvalidation) {
        peekExternalProjectId = targetProjectId;
        lastPeekInvalidation = invalidation;
        peekExternalFrame = undefined;
        const myToken = ++peekFetchToken;
        const resolveFn = api.resolveExternalFrame;
        if (resolveFn) {
          void resolveFn(targetProjectId).then((f) => {
            if (myToken !== peekFetchToken) return;
            peekExternalFrame = f ?? null;
          });
        } else {
          peekExternalFrame = null;
        }
      }
    }
  }

  $: peekResolution =
    $recordPeek === null
      ? null
      : resolvePeek($recordPeek, {
          viewReadonly: readonly,
          ownFrame: sortedFrame,
          dataSourceIncludes: (id) => api.dataSource.includes(id),
          externalFrame: peekExternalFrame,
        });

  $: if (renamedPeek && (renamedPeek.path !== $recordPeek?.id || peekResolution?.kind === "ready")) {
    renamedPeek = undefined;
  }
  $: waitingForRename = renamedPeek !== undefined &&
    get(obsidianApp)?.vault.getAbstractFileByPath(renamedPeek.path) === renamedPeek.file;
  $: peeked = peekResolution?.kind === "ready" ? peekResolution.record :
    waitingForRename && renamedPeek ? { id: renamedPeek.path, values: {} } : null;
  /** The fields that describe `peeked` — the owning frame's, own or external. */
  $: peekFields = peekResolution && peekResolution.kind === "ready" ? peekResolution.fields : sortedFrame.fields;
  $: peekWritable = peekResolution !== null && peekResolution.kind === "ready" && peekResolution.writable;
  /** Kept across the close so the flushed autosave lands (peekResolution.ts). */
  let saveAuthority: PeekSaveAuthority | null = null;
  function updateSaveAuthority(id: string | null, writable: boolean, fields: typeof peekFields): void {
    saveAuthority = nextSaveAuthority(saveAuthority, id, writable, fields);
  }
  $: updateSaveAuthority(peeked?.id ?? null, peekWritable, peekFields);
  async function savePeeked(updated: DataRecord): Promise<void> {
    if (!mayPeekSave(saveAuthority, updated.id)) return;
    await api.updateRecord(updated, saveAuthority.fields);
  }
  /** Named in the read-only notice: the peeked record's own project, own or external. */
  $: peekProjectId = $recordPeek === null ? undefined : $recordPeek.projectId;
  $: peekProjectName =
    peekProjectId !== undefined
      ? ($settings.projects.find((p) => p.id === peekProjectId)?.name ?? peekProjectId)
      : project.name;

  /**
   * A target this view cannot show must not become a click that did nothing.
   * It happens when the record is resolved as absent — filtered out, renamed,
   * deleted, or from a frame this view never had — and the honest answer is
   * the behaviour the peek replaced: open the note. Never while `loading`:
   * the first tick of an external peek must not flash closed. (Found by the
   * adversarial review of step (b), which named the external-source
   * dashboard row.)
   */
  $: if ($recordPeek !== null && peekResolution?.kind === "absent" && !waitingForRename) {
    const unresolved = $recordPeek;
    closePeek();
    const app = get(obsidianApp);
    if (app?.vault.getAbstractFileByPath(unresolved.id) instanceof TFile) {
      void openRecord({ id: unresolved.id }, "same", { app });
    }
  }
</script>

<!--
	@component

	View dynamically selects the component to use based on a ViewDefinition.
-->
<div
  use:useView={{
    view,
    dataProps: {
      data: sortedFrame,
      dataGeneration,
      hasSort: view.sort.criteria.filter((c) => c.enabled).length > 0,
      hasFilter: view.filter.conditions.filter((c) => c.enabled).length > 0,
      // w4-p03: what a note created here takes from the filter — the «and»
      // conditions only (an «or» names no single value to write).
      filterConditions: prefillConditions(view.filter),
      // #125: the complete definition, so a view that saves a filter back can
      // preserve groups, the conjunction and disabled conditions.
      filter: view.filter,
    },
    viewApi: api,
    project,
    readonly,
    config: view.config,
    onConfigChange: handleConfigChange,
    onViewFilterChange: handleViewFilterChange,
    getRecordColor: getRecordColor,
    sortRecords: applyViewSortToRecords,
    getRecord,
  }}
/>

<!--
  One peek for the whole view, not one per surface: a dashboard hosts several
  table widgets, and a store has one value, so "two peeks at once" cannot be
  reached rather than being forbidden by a convention. It closes itself when
  the record it names is no longer in the sorted frame — deleted, renamed or
  filtered away — because a panel describing a row that is gone is worse than
  no panel.
-->
<RecordCardView
  open={peeked !== null}
  fields={peekFields}
  record={peeked}
  allRecords={sortedFrame.records}
  autosave={project.autosave ?? true}
  readonly={!peekWritable}
  projectName={peekProjectName}
  onSave={saveAuthority ? savePeeked : undefined}
  on:close={closePeek}
/>

<style>
  div {
    width: 100%;
    height: 100%;
  }
</style>
