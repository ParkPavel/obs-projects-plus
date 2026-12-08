<script lang="ts">
  import { Button, Icon } from "obsidian-svelte";
  import type { DataField, DataRecord } from "src/lib/dataframe/dataframe";
  import { i18n } from "src/lib/stores/i18n";
  import CardGroup from "./CardList.svelte";
  import ColumnHeader from "./ColumnHeader.svelte";
  import type {
    OnRecordClick,
    OnRecordCheck,
    OnRecordDrop,
    OnColumnCollapse,
  } from "./types";
  import type { BoardThumbnailLayout } from "../../types";
  import type { CardFrame, NormalizedCardFrames } from "src/ui/components/SharedCard/cardFrames";
  import NoteDraft from "src/ui/components/NoteDraft.svelte";
  import type { SuggestedNoteProperties } from "src/lib/helpers";
  import type { ProjectDefinition } from "src/settings/settings";
  import { openContextMenu } from "src/lib/contextMenu";
  import { toRem } from "src/ui/utils/cssLength";

  /** Column width in CSS pixels, as measured and stored; written back in rem. */
  export let width: number;
  let columnEl: HTMLElement | null = null;
  $: widthLength = toRem(width, columnEl?.ownerDocument);
  $: stripLength = toRem(48, columnEl?.ownerDocument);
  $: foldMargin = toRem(48 - width, columnEl?.ownerDocument);

  export let name: string;
  export let records: DataRecord[];
  export let project: ProjectDefinition;
  export let readonly: boolean;
  /** #C4 — see BoardView.svelte for what this covers and why it is separate from `readonly`. */
  export let dataReadOnly: boolean = false;
  export let richText: boolean;
  /** Transient layout while columns move; never changes the saved collapse flag. */
  export let temporaryCollapse = false;
  $: shownCollapsed = collapse || temporaryCollapse;
  export let checkField: string | undefined;
  export let includeFields: DataField[];
  export let customHeader: DataField | undefined;
  export let iconField: DataField | undefined = undefined;
  /** cards-g4 — card thumbnails, passed through to the card list. */
  export let thumbnailLayout: BoardThumbnailLayout = "none";
  export let coverField: DataField | undefined = undefined;
  /** cards-g5 — saved card frames and their change route, passed through to the card list. */
  export let cardFrames: NormalizedCardFrames = { view: {}, byRecord: {} };
  export let onCardFrameChange: ((recordId: string, frame: CardFrame | undefined) => void) | undefined = undefined;
  /** p372-b8 — board zoom, for the mouse drag's clone (CardList). */
  export let zoom: number = 1;
  export let pinned: boolean;
  export let collapse: boolean;
  export let persisted: boolean;

  export let onDrop: OnRecordDrop;
  export let onRecordClick: OnRecordClick;
  export let onRecordEdit: OnRecordClick | undefined = undefined;
  export let onRecordCheck: OnRecordCheck;
  export let onRecordAdd: (
    name: string,
    templatePath: string,
    project: ProjectDefinition,
    approved?: SuggestedNoteProperties,
  ) => void | Promise<unknown>;
  export let onColumnPin: (name: string) => void;
  export let suggestions: SuggestedNoteProperties | undefined = undefined;
  export let onColumnPersist: (name: string) => void;
  export let onColumnCollapse: OnColumnCollapse;
  export let onColumnDelete: (name: string, records: DataRecord[]) => void;
  export let onColumnRename: (name: string) => void;
  export let onValidate: (name: string) => boolean;
  /** i3-board — Move left / Move right in the column menu; absent for pinned or read-only columns. */
  export let onColumnMove: ((name: string, delta: -1 | 1) => void) | undefined = undefined;
  export let canMoveLeft: boolean = false;
  export let canMoveRight: boolean = false;

  let editing: boolean = false;
  let addingRecord = false;

  async function saveNewRecord(
    noteName: string,
    templatePath: string,
    noteProject: ProjectDefinition,
    approved?: SuggestedNoteProperties,
  ) {
    await onRecordAdd(noteName, templatePath, noteProject, approved);
    addingRecord = false;
  }

  export let boardEditing: boolean = false;
  export let onEdit: (editing: boolean) => void;
  $: onEdit(editing);

  $: count = records.length;
  $: checkedCount = records.filter((r) => r.values[checkField ?? ""]).length;

  function onColumnMenu(event: MouseEvent) {
    openContextMenu([
      ...(!dataReadOnly
        ? [
            {
              title: $i18n.t("components.board.column.rename"),
              icon: "edit",
              onClick: () => { editing = true; },
            },
          ]
        : []),
      {
        title: collapse
          ? $i18n.t("components.board.column.expand")
          : $i18n.t("components.board.column.collapse"),
        icon: collapse ? "chevrons-left-right" : "chevrons-right-left",
        onClick: () => { onColumnCollapse(name); },
      },
      ...(onColumnMove && canMoveLeft
        ? [{
            title: $i18n.t("components.board.column.move-left"),
            icon: "arrow-left",
            onClick: () => { onColumnMove?.(name, -1); },
          }]
        : []),
      ...(onColumnMove && canMoveRight
        ? [{
            title: $i18n.t("components.board.column.move-right"),
            icon: "arrow-right",
            onClick: () => { onColumnMove?.(name, 1); },
          }]
        : []),
      {
        title: pinned
          ? $i18n.t("components.board.column.unpin")
          : $i18n.t("components.board.column.pin"),
        icon: pinned ? "pin-off" : "pin",
        onClick: () => { onColumnPin(name); },
      },
      {
        title: persisted
          ? $i18n.t("components.board.column.unpersist")
          : $i18n.t("components.board.column.persist"),
        icon: persisted ? "bookmark-minus" : "bookmark-plus",
        onClick: () => { onColumnPersist(name); },
      },
      ...(!dataReadOnly && name !== $i18n.t("views.board.no-status")
        ? [
            { separator: true as const },
            {
              title: $i18n.t("components.board.column.delete"),
              icon: "trash-2",
              danger: true,
              onClick: () => { onColumnDelete(name, records); },
            },
          ]
        : []),
    ], event);
  }
</script>

<section
  bind:this={columnEl}
  data-id={name}
  class="projects--board--column"
  class:collapse={shownCollapsed}
  class:pinned
  class:persisted
  style={`width: ${widthLength}; min-width: ${widthLength}; max-width: ${widthLength};${shownCollapsed ? ` height: ${stripLength}; margin-right: ${foldMargin};` : ''}`}
>
  <ColumnHeader
    value={name}
    {count}
    {checkedCount}
    bind:editing
    {dataReadOnly}
    {richText}
    collapse={shownCollapsed}
    {pinned}
    {persisted}
    {checkField}
    {onColumnMenu}
    {onColumnRename}
    onColumnPin={() => onColumnPin(name)}
    onColumnPersist={() => onColumnPersist(name)}
    onColumnCollapse={() => onColumnCollapse(name)}
    {onValidate}
  >
    <svelte:fragment slot="grip">
      <!-- cards-g1: the drag grip Board passes for an expanded, unpinned column. -->
      <slot name="grip" />
    </svelte:fragment>
  </ColumnHeader>

  {#if !shownCollapsed}
    <CardGroup
      items={records}
      {boardEditing}
      disableDnd={pinned || dataReadOnly}
      readOnly={dataReadOnly}
      {zoom}
      {customHeader}
      {iconField}
      {thumbnailLayout}
      {coverField}
      {cardFrames}
      {onCardFrameChange}
      {onRecordClick}
      {onRecordEdit}
      {checkField}
      {onRecordCheck}
      {onDrop}
      {includeFields}
    />
    <!-- C18: aggregation footer -->
    <div class="projects--board--column-footer">
      <span class="projects--board--column-footer-count">
        {count}
        {$i18n.t("views.board.records", { count, defaultValue: count === 1 ? "record" : "records" })}
        {#if checkField && checkedCount > 0}
          · {checkedCount} ✓
        {/if}
      </span>
    </div>
    {#if !readonly && !dataReadOnly}
      {#if addingRecord}
        <div class="ppp-board-note-draft">
          <NoteDraft
            {project}
            {suggestions}
            onSave={saveNewRecord}
            onCancel={() => (addingRecord = false)}
          />
        </div>
      {:else}
        <span data-board-add-note>
          <Button
            variant="plain"
            on:click={() => (addingRecord = true)}
          >
            <Icon name="plus" />
            {$i18n.t("views.board.note.add")}
          </Button>
        </span>
      {/if}
    {/if}
  {/if}
</section>

<style>
  section { box-sizing: border-box; }
  .projects--board--column-footer {
    display: flex;
    align-items: center;
    padding: 0.25rem 0.5rem;
    border-top: var(--ppp-border-width) solid var(--background-modifier-border);
  }

  .projects--board--column-footer-count {
    font-size: 0.75rem;
    /* theme-compat: --text-faint measured 2.30:1 (light) and 2.97:1 (dark)
       against the column; --text-muted reaches WCAG AA. */
    color: var(--text-muted);
    user-select: none;
  }

  span {
    display: inline-flex;
    align-content: center;
    justify-content: center;
    border-radius: var(--button-radius);
  }

  span:focus-within {
    box-shadow: 0 0 0 0.125rem var(--background-modifier-border-focus);
  }

  .collapse {
    transform: rotate(-90deg) translateX(-100%);
    transform-origin: left top 0;
    height: 3rem;
    overflow: hidden;
  }

  .pinned {
    border-left: 0.125rem solid var(--interactive-accent);
    background: color-mix(in srgb, var(--background-primary) 92%, var(--interactive-accent) 8%);
  }

  .persisted:not(.pinned) {
    border-left: 0.125rem solid var(--text-faint);
    background: color-mix(in srgb, var(--background-primary) 96%, var(--text-faint) 4%);
  }

  .pinned.persisted {
    border-left: 0.125rem solid var(--interactive-accent);
  }
</style>
