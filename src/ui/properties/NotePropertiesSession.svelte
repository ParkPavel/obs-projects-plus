<script lang="ts">
  /**
   * NotePropertiesSession (3.7.2 B2) — the note's properties in the note header,
   * where Obsidian shows its own "Properties" block. Replaces the YAML
   * Visualizer side pane: pin, hide, show hidden, order, property type, add
   * relation and reset live in the row "⋯" menu and the block "⋯" menu;
   * "+ Property" adds a key as in Notion.
   *
   * Reads: metadataCache frontmatter + `pp_overlay` / `pp_types`.
   * Writes: the frontmatter writer, one key per commit, only on change
   * (planValueWrite); overlay and types through their own writers. Reserved
   * keys (`pp_*`, `$*`) and calculated types are never edited here.
   *
   * i3-props: rename and delete in the row menu; nested values are read-only;
   * every write is queued (writeQueue) instead of being dropped while another
   * runs; lists edit as chips, select/status pick from the values the project
   * uses, colours open the shared palette. Only the note's own frontmatter is
   * written — never Obsidian's `.obsidian/types.json`.
   *
   * i3-final: rows reorder by their grip (pointer, so touch too) or Alt+↑/↓,
   * and the order is written into the YAML itself (reorderKeysIn); Tab and
   * Shift+Tab commit the open editor and open the next / previous value; the
   * values other notes hold are memoized (usedValuesCache).
   */
  import { onDestroy, onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import { Notice, TFile, type App, type EventRef } from "obsidian";
  import { Icon } from "obsidian-svelte";
  import { i18n } from "src/lib/stores/i18n";
  import { settings } from "src/lib/stores/settings";
  import { DEFAULT_COLOR } from "src/lib/stores/palettes";
  import {
    readOverlay,
    toggleHidden,
    togglePinned,
    type NoteOverlay,
    type OverlayedEntry,
  } from "src/lib/visualizer/overlay";
  import { writeOverlay } from "src/lib/visualizer/overlayWriter";
  import { appendRelationToFile } from "src/lib/visualizer/relationsWriter";
  import { isColorValue, normalizeColor } from "src/lib/visualizer/colors";
  import {
    PROPERTY_TYPES,
    readPropertyTypes,
    resolveType,
    type PropertyType,
  } from "src/lib/visualizer/propertyTypes";
  import { setPropertyType } from "src/lib/visualizer/propertyTypesWriter";
  import { deleteProperty, renameProperty, reorderProperties } from "src/lib/visualizer/propertyKeysWriter";
  import { reorderKeysIn } from "src/lib/visualizer/propertyKeys";
  import { buildLinkHref } from "src/lib/visualizer/linkRender";
  import { openContextMenu, type ContextMenuEntry } from "src/lib/contextMenu";
  import type { CellEditType, CellValue, CellListItem } from "src/lib/database/cellEditor";
  import { writeCellValue } from "src/lib/database/cellEditorWriter";
  import { isWikilink, stripToDisplay, stripToPath } from "src/lib/engine/wikilink";
  import { lookupInverse, type InverseIndex } from "src/lib/relations/inverseIndex";
  import type { InverseIndexStore } from "src/lib/relations/inverseIndexStore";
  import TextField from "src/ui/components/fields/TextField.svelte";
  import DateField from "src/ui/components/fields/DateField.svelte";
  import ComboField from "src/ui/components/fields/ComboField.svelte";
  import { namesToOptions, type ComboOption } from "src/ui/components/fields/comboOptions";
  import { ColorPicker } from "src/ui/components/ColorPicker";
  import { remAt, rootFontPx } from "src/ui/utils/cssLength";
  import { RelationPickerModal, pathFromFile } from "src/ui/views/VisualizerPane/RelationPickerModal";
  import ChipsEditor from "./ChipsEditor.svelte";
  import { createWriteQueue } from "./writeQueue";
  import { createUsedValuesCache } from "./usedValuesCache";
  import { openNoteScanner } from "src/ui/noteScanner/noteScannerModal";
  import { openNoteReminder } from "src/ui/reminders/reminders";
  import { isValidPath } from "src/lib/obsidian";
  import { templateFoldersOf } from "src/lib/suggestions/valueSuggestions";
  import {
    dateToCellText,
    draftOf,
    isNestedValue,
    isReservedPropertyKey,
    listItems,
    editableListItems,
    noteScopeFor,
    parseStoredDate,
    planListWrite,
    planValueWrite,
    reorderedKeys,
    validateNewPropertyName,
    validateRename,
    visibleProperties,
    withPickedRelation,
    type ListType,
  } from "./noteProperties";

  export let app: App;
  export let file: TFile;
  export let readonly = false;
  export let inverseIndexStore: InverseIndexStore | undefined = undefined;

  // A TFile may be renamed before the wrapper retires this interaction.
  const ownerPath = file.path;
  let alive = true;
  const isCurrent = () => alive && file.path === ownerPath;

  function isPaletteClick(event: MouseEvent): boolean {
    const palette = (event.currentTarget as HTMLElement).querySelector(".ppp-note-props__palette-inline");
    return palette?.contains(event.target as Node) ?? false;
  }

  const EMPTY_OVERLAY: NoteOverlay = { hidden: [], pinned: [], order: [] };
  const READONLY_TYPES = new Set<string>(["formula", "rollup"]);

  let frontmatter: Record<string, unknown> | null = null;
  let overlay: NoteOverlay = EMPTY_OVERLAY;
  let showHidden = false;
  let collapsed = false;
  let noteNameField: TextField | null = null;
  let noteNameTrigger: HTMLButtonElement;
  let editingNoteName = false;
  let noteNameDraft = "";
  let noteNameError = "";
  let savingNoteName = false;
  let editingKey: string | null = null;
  let editingType: PropertyType | null = null;
  let editError: string | null = null;
  let editSession = 0;
  let editRevision = 0;
  let pendingValueWrite: Promise<boolean> | null = null;
  let renamingKey: string | null = null;
  let renameSession = 0;
  let renameError: string | null = null;
  let choiceOptions: ComboOption[] = [];
  let adding = false;
  let addRevision = 0;
  let addError: string | null = null;
  let inverseIndex: InverseIndex = new Map();
  let comboField: ComboField | null = null;
  let addField: TextField | null = null;
  let renameField: TextField | null = null;
  let listEl: HTMLUListElement | null = null;

  // i3-final: a grip drag in progress — the row, its pointer, the slot it would land in.
  let dragKey: string | null = null;
  let dragPointer: number | null = null;
  let dragStartY = 0;
  let dragDy = 0;
  $: rootPx = rootFontPx(listEl?.ownerDocument ?? document);
  let dropIndex: number | null = null;

  // i3-props: one queue for every write of this block, in the order asked.
  let acceptedLists = new Map<string, { value: CellListItem[]; echoes: Set<string> }>();
  const pendingListWrites = new Map<string, number>();
  let suggestionRevision = 0;
  const queue = createWriteQueue(undefined, () => {
    new Notice(get(i18n).t("modals.note.edit.save-error"));
  });
  // i3-final: other notes' values, kept until the metadata cache reports a change.
  const usedCache = createUsedValuesCache({
    files: () => app.vault.getMarkdownFiles?.() ?? [],
    frontmatterOf: (f) =>
      app.metadataCache.getFileCache(f as TFile)?.frontmatter as Record<string, unknown> | undefined,
    templateFolders: () => templateFoldersOf(app),
  }, 300, refreshChoiceOptions);

  $: t = $i18n.t.bind($i18n);

  function refresh(target: TFile): void {
    const cache = app.metadataCache.getFileCache(target);
    frontmatter = (cache?.frontmatter as Record<string, unknown> | undefined) ?? null;
    for (const [key, accepted] of acceptedLists) {
      const snapshot = JSON.stringify(editableListItems(frontmatter?.[key]));
      // A latest ACK retires the optimistic value. An unknown snapshot is an
      // external change; earlier known metadata echoes do not erase accepted edits.
      if (snapshot === JSON.stringify(accepted.value) && !pendingListWrites.get(key) || !accepted.echoes.has(snapshot)) {
        acceptedLists = new Map(acceptedLists);
        acceptedLists.delete(key);
      }
    }
    overlay = readOverlay(frontmatter);
  }
  $: refresh(file);

  let metaRef: EventRef | null = null;
  let resolvedRef: EventRef | null = null;
  let unsubInverse: (() => void) | null = null;
  onMount(() => {
    metaRef = app.metadataCache.on("changed", (changed: TFile) => {
      usedCache.invalidateSoon();
      if (changed.path === file.path) refresh(file);
    });
    resolvedRef = app.metadataCache.on("resolved", () => usedCache.invalidateSoon());
    if (inverseIndexStore) {
      unsubInverse = inverseIndexStore.subscribe((idx) => {
        inverseIndex = idx;
      });
    }
  });
  onDestroy(() => {
    alive = false;
    editSession += 1;
    renameSession += 1;
    addRevision += 1;
    if (metaRef) app.metadataCache.offref(metaRef);
    if (resolvedRef) app.metadataCache.offref(resolvedRef);
    usedCache.dispose();
    unsubInverse?.();
  });

  $: entries = visibleProperties(frontmatter, overlay, { showHidden });
  $: typeOverrides = readPropertyTypes(frontmatter);
  $: linkedFrom = lookupInverse(inverseIndex, file.path);
  $: hasOverlay = overlay.hidden.length + overlay.pinned.length + overlay.order.length > 0;
  $: hiddenCount = overlay.hidden.filter((k) => frontmatter && k in frontmatter).length;
  $: checkEditingType(entries, typeOverrides);

  function checkEditingType(current: OverlayedEntry[], types: Record<string, PropertyType>): void {
    if (editingKey === null) return;
    const entry = current.find(item => item.key === editingKey);
    if (!entry) { endEdit(); return; }
    const type = resolveType(entry.key, entry.value, types);
    if (type !== editingType || !editable(entry, type)) endEdit();
  }

  function typeOf(entry: OverlayedEntry): PropertyType {
    return resolveType(entry.key, entry.value, typeOverrides);
  }
  function editable(entry: OverlayedEntry, type: PropertyType, locked = readonly): type is CellEditType {
    // i3-props: a nested value stays read-only whatever type it is given.
    return !locked && !READONLY_TYPES.has(type) && !isReservedPropertyKey(entry.key) && !isNestedValue(entry.value);
  }
  function isListType(type: PropertyType): type is ListType {
    return type === "list" || type === "tags" || type === "relation";
  }

  // ── Writes (queued; the target file is the one the action was taken on) ──
  function persist(write: (ownerApp: App, target: TFile) => Promise<unknown>): Promise<boolean> {
    if (readonly || !isCurrent()) return Promise.resolve(false);
    const ownerApp = app, target = file, path = target.path;
    // Accepted writes drain after close against their captured owner. A rename
    // before execution must not redirect the write to another note.
    return queue.run(() => !readonly && target.path === path ? write(ownerApp, target) : Promise.resolve(false));
  }

  async function persistOverlay(next: NoteOverlay): Promise<boolean> {
    if (readonly || !isCurrent()) return false;
    overlay = next;
    const saved = await persist((ownerApp, target) => writeOverlay(ownerApp, target, next));
    if (isCurrent() && !saved && overlay === next) {
      overlay = readOverlay(app.metadataCache.getFileCache(file)?.frontmatter ?? {});
    }
    return saved;
  }

  function writeKey(key: string, value: CellValue): Promise<boolean> {
    return persist((ownerApp, target) => writeCellValue(ownerApp, target, key, value));
  }

  function writeType(key: string, type: PropertyType | null): Promise<boolean> {
    return persist((ownerApp, target) => setPropertyType(ownerApp, target, key, type));
  }

  /**
   * i3-props: the values `key` holds across this project's notes (the note's
   * folder when no project holds it), the note's own value first.
   */
  function usedValues(key: string, purpose: "filter" | "edit" = "filter"): string[] {
    const scope = noteScopeFor(file.path, get(settings).projects ?? []);
    return usedCache.get(file.path, frontmatter, key, scope, purpose);
  }

  function optionsFor(entry: OverlayedEntry, type: CellEditType): ComboOption[] {
    if (isListType(type)) return namesToOptions(usedValues(entry.key, "edit"));
    return namesToOptions(usedValues(entry.key, "edit").filter(value => planValueWrite(null, value, type).kind !== "invalid"));
  }

  function refreshChoiceOptions(): void {
    suggestionRevision += 1;
    if (!isCurrent() || !editingKey || !editingType) return;
    const entry = entries.find(item => item.key === editingKey);
    if (entry && editable(entry, editingType)) choiceOptions = optionsFor(entry, editingType);
  }
  function dateSources(current: OverlayedEntry[], types: Record<string, PropertyType>, _revision: number): Record<string, string[]> {
    return Object.fromEntries(current.filter(entry => ["date", "datetime"].includes(resolveType(entry.key, entry.value, types)))
      .map(entry => [entry.key, usedValues(entry.key, "edit")]));
  }
  $: dateSuggestions = dateSources(entries, typeOverrides, suggestionRevision);

  // ── Keyboard: rows ───────────────────────────────────────
  async function focusRow(key: string, grip = false): Promise<void> {
    await tick();
    if (!isCurrent() || !listEl?.isConnected) return;
    const row = Array.from(listEl?.children ?? []).find((li) => (li as HTMLElement).dataset["rowKey"] === key);
    row?.querySelector<HTMLElement>(grip ? "[data-row-grip]" : "[data-row-nav]")?.focus();
  }

  /**
   * i3-final: Tab / Shift+Tab inside an open editor (Notion-like). Read in the
   * capture phase so the intent is known before the field acts: a ComboField
   * commits on Tab itself, a TextField or the chips do not — those are
   * committed by taking focus away, the same path a click elsewhere takes.
   * Then the next editable value opens (a checkbox or a date gets focus).
   * Escape still cancels through each field's own handler.
   */
  function onListKeydownCapture(e: KeyboardEvent): void {
    if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const key = editingKey;
    if (key === null || rowKeyOf(e.target) !== key) return;
    e.preventDefault();
    const entry = entries.find((item) => item.key === key);
    if (entry && !isListType(typeOf(entry))) e.stopPropagation();
    void tabFrom(key, e.shiftKey ? -1 : 1, e.target as HTMLElement);
  }

  function neighbour(key: string, dir: -1 | 1): OverlayedEntry | null {
    const at = entries.findIndex((en) => en.key === key);
    for (let i = at + dir; at >= 0 && i >= 0 && i < entries.length; i += dir) {
      const candidate = entries[i];
      if (candidate && editable(candidate, typeOf(candidate))) return candidate;
    }
    return null;
  }

  async function tabFrom(key: string, dir: -1 | 1, from: HTMLElement): Promise<void> {
    if (!isCurrent()) return;
    const targetPath = file.path;
    if (editingKey === key) {
      const entry = entries.find((en) => en.key === key);
      const type = entry ? typeOf(entry) : null;
      // A draft the type refuses stays open with its error, as Enter would.
      if (entry && type && editable(entry, type) && !isListType(type)) {
        if (!pendingValueWrite) {
          comboField?.commitForNavigation();
        }
        if (pendingValueWrite) await pendingValueWrite;
        await tick();
        // A refused write keeps its editor; an unrelated session owns its focus.
        if (!isCurrent() || editingKey !== null || file.path !== targetPath) return;
      }
      if (from.isConnected) from.blur();
      await tick();
      if (!isCurrent()) return;
      if (editingKey === key) endEdit();
    }
    const next = neighbour(key, dir);
    if (!next) {
      void focusRow(key);
      return;
    }
    const type = typeOf(next);
    if (type === "boolean" || type === "date" || type === "datetime") void focusRow(next.key);
    else await startEdit(next, type);
  }

  // ── Reorder (grip drag, Alt+↑/↓) ─────────────────────────
  function shownIndex(key: string): number {
    return entries.filter((en) => !en.hidden).findIndex((en) => en.key === key);
  }

  /**
   * i3-final: write the new order into the YAML (one processFrontMatter), and
   * show it at once — the block rebuilds its copy the same way the writer does.
   */
  async function moveTo(key: string, to: number): Promise<void> {
    if (!isCurrent()) return;
    const keys = reorderedKeys(entries, key, to);
    if (!keys) return;
    if (!(await persist((ownerApp, target) => reorderProperties(ownerApp, target, keys)))) return;
    if (!isCurrent()) return;
    if (frontmatter) {
      const next = { ...frontmatter };
      if (reorderKeysIn(next, keys)) {
        frontmatter = next;
        overlay = readOverlay(next);
      }
    }
  }

  function moveBy(key: string, step: -1 | 1): Promise<void> {
    const at = shownIndex(key);
    return at < 0 ? Promise.resolve() : moveTo(key, at + step);
  }

  /** The slot a drag at `y` lands in: how many other shown rows sit above it. */
  function slotAt(key: string, y: number): number {
    const rows = Array.from(listEl?.querySelectorAll<HTMLElement>("li[data-row-key]:not(.is-hidden)") ?? []);
    return rows.filter((li) => {
      if (li.dataset["rowKey"] === key) return false;
      const box = li.getBoundingClientRect();
      return box.top + box.height / 2 < y;
    }).length;
  }

  function onGripDown(e: PointerEvent, key: string): void {
    if (readonly || e.button !== 0 || dragKey !== null) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    if (editingKey !== null) endEdit();
    dragKey = key;
    dragPointer = e.pointerId;
    dragStartY = e.clientY;
    dragDy = 0;
    dropIndex = shownIndex(key);
  }

  function onGripMove(e: PointerEvent): void {
    if (dragKey === null || e.pointerId !== dragPointer) return;
    e.preventDefault();
    dragDy = e.clientY - dragStartY;
    dropIndex = slotAt(dragKey, e.clientY);
  }

  function onGripUp(e: PointerEvent): void {
    if (dragKey === null || e.pointerId !== dragPointer) return;
    const key = dragKey;
    const to = slotAt(key, e.clientY);
    endDrag();
    void moveTo(key, to);
  }

  function endDrag(): void {
    dragKey = null;
    dragPointer = null;
    dragDy = 0;
    dropIndex = null;
  }

  /** Where the drop line shows: before the row the dragged one would precede. */
  function dropMarkerFor(key: string | null, to: number | null): { key: string; after: boolean } | null {
    if (key === null || to === null) return null;
    const keys = reorderedKeys(entries, key, to);
    if (!keys) return null;
    const at = keys.indexOf(key);
    const below = keys[at + 1];
    if (below !== undefined) return { key: below, after: false };
    const above = keys[at - 1];
    return above !== undefined ? { key: above, after: true } : null;
  }
  $: dropMarker = dropMarkerFor(dragKey, dropIndex);

  function rowKeyOf(el: EventTarget | null): string | null {
    const li = (el as HTMLElement | null)?.closest?.<HTMLElement>("li[data-row-key]");
    return li?.dataset["rowKey"] ?? null;
  }

  function onListKeydown(e: KeyboardEvent): void {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const from = e.target as HTMLElement | null;
    // i3-final: Alt+↑/↓ moves the row itself — the keyboard twin of the grip.
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const key = rowKeyOf(from);
      if (key === null || key === editingKey || key === renamingKey) return;
      e.preventDefault();
      const onGrip = from?.hasAttribute("data-row-grip") ?? false;
      void moveBy(key, e.key === "ArrowDown" ? 1 : -1).then(() => focusRow(key, onGrip));
      return;
    }
    if (!from?.hasAttribute("data-row-nav") || !listEl) return;
    const rows = Array.from(listEl.querySelectorAll<HTMLElement>("[data-row-nav]"));
    const next = rows[rows.indexOf(from) + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
  }

  // ── Value editing ────────────────────────────────────────
  async function startEdit(entry: OverlayedEntry, type: PropertyType): Promise<void> {
    if (!isCurrent() || !editable(entry, type) || type === "boolean" || type === "date" || type === "datetime") return;
    choiceOptions = optionsFor(entry, type);
    editSession += 1;
    editRevision = 0;
    pendingValueWrite = null;
    editingKey = entry.key;
    editingType = type;
    editError = null;
    const session = editSession;
    await tick();
    if (!isCurrent() || session !== editSession || editingKey !== entry.key) return;
    comboField?.focus();
  }

  function endEdit(refocus = false): void {
    const key = editingKey;
    editingKey = null;
    editSession += 1;
    pendingValueWrite = null;
    editError = null;
    if (refocus && key !== null) void focusRow(key);
  }

  async function commitText(
    entry: OverlayedEntry,
    type: CellEditType,
    draft: string,
    reason: string,
  ): Promise<void> {
    if (!isCurrent()) return;
    const session = editSession;
    const revision = editRevision;
    const targetPath = file.path;
    const plan = planValueWrite(entry.value, draft, type, { preserveText: choiceOptions.some(option => option.id === draft) });
    if (plan.kind === "invalid") {
      editError = t(plan.i18nKey);
      return;
    }
    let saved = true;
    if (plan.kind === "write") {
      const pending = writeKey(entry.key, plan.value);
      pendingValueWrite = pending;
      saved = await pending;
      if (pendingValueWrite === pending) pendingValueWrite = null;
    }
    if (!isCurrent() || editSession !== session || editRevision !== revision || file.path !== targetPath || editingKey !== entry.key) return;
    if (!saved) {
      editError = t("modals.note.edit.save-error");
      comboField?.retryCommit();
      return;
    }
    endEdit(reason === "enter" || reason === "select");
  }

  function validDraft(type: CellEditType): (draft: string) => boolean {
    return (draft) => planValueWrite(null, draft, type).kind !== "invalid";
  }

  async function commitList(entry: OverlayedEntry, type: ListType, next: CellListItem[]): Promise<void> {
    const previous = acceptedLists.get(entry.key);
    const plan = planListWrite(previous?.value ?? entry.value, next, type);
    if (plan.kind !== "write") return;
    const echoes = new Set(previous?.echoes ?? [JSON.stringify(editableListItems(entry.value))]);
    echoes.add(JSON.stringify(next));
    acceptedLists = new Map(acceptedLists).set(entry.key, { value: next, echoes });
    pendingListWrites.set(entry.key, (pendingListWrites.get(entry.key) ?? 0) + 1);
    const saved = await writeKey(entry.key, plan.value);
    const pending = (pendingListWrites.get(entry.key) ?? 1) - 1;
    if (pending) pendingListWrites.set(entry.key, pending); else pendingListWrites.delete(entry.key);
    if (!saved && acceptedLists.get(entry.key)?.value === next) {
      acceptedLists = new Map(acceptedLists); acceptedLists.delete(entry.key);
    }
  }

  /**
   * i3-close: a relation chip chosen from the vault — the same note picker
   * the block menu's «Add relation» opens. Opening it takes focus, which ends
   * the chip edit; the chosen note is written to this property and the edit
   * resumes on it, so several notes can be added in a row.
   */
  function pickRelationItem(entry: OverlayedEntry, current: CellListItem[]): void {
    if (!isCurrent()) return;
    const key = entry.key;
    new RelationPickerModal(
      app,
      (chosen) => {
        if (!isCurrent()) return;
        void commitList(entry, "relation", withPickedRelation(current, pathFromFile(chosen))).then(() => {
          if (isCurrent()) editingKey = key;
        });
      },
      {
        excludePath: file.path,
        placeholder: t("views.visualizer.pane.actions.pick-relation-placeholder"),
      },
    ).open();
  }

  async function commitDate(entry: OverlayedEntry, type: CellEditType, next: Date | null): Promise<void> {
    const text = next ? dateToCellText(next, type === "datetime") : "";
    const previous = parseStoredDate(entry.value);
    if (previous && next && dateToCellText(previous, type === "datetime") === text) return;
    const plan = planValueWrite(entry.value, text, type);
    if (plan.kind === "write") await writeKey(entry.key, plan.value);
  }

  async function commitBoolean(entry: OverlayedEntry, next: boolean): Promise<void> {
    if (entry.value === next) return;
    await writeKey(entry.key, next);
  }

  async function commitColor(entry: OverlayedEntry, hex: string): Promise<void> {
    const plan = planValueWrite(entry.value, hex, "color");
    if (plan.kind === "write") await writeKey(entry.key, plan.value);
  }

  // ── Rename / delete ──────────────────────────────────────
  async function startRename(key: string): Promise<void> {
    if (readonly || !isCurrent()) return;
    if (editingKey === key) endEdit();
    renameSession += 1;
    renamingKey = key;
    renameError = null;
    const session = renameSession;
    await tick();
    if (isCurrent() && renameSession === session && renamingKey === key) renameField?.select();
  }

  function endRename(refocus = false): void {
    const key = renamingKey;
    renamingKey = null;
    renameSession += 1;
    renameError = null;
    if (refocus && key !== null) void focusRow(key);
  }

  async function commitRename(from: string, raw: string, reason: string): Promise<void> {
    if (!isCurrent()) return;
    const verdict = validateRename(from, raw, frontmatter);
    if (!verdict.ok) {
      if (verdict.reason === "empty") endRename(reason === "enter");
      else renameError = t(`views.visualizer.block.errors.${verdict.reason}`);
      return;
    }
    const to = verdict.key;
    const session = renameSession;
    const saved = await persist((ownerApp, target) => renameProperty(ownerApp, target, from, to));
    if (!isCurrent() || renameSession !== session || renamingKey !== from) return;
    if (!saved) {
      renameError = t("modals.note.edit.save-error");
      renameField?.retryCommit();
      return;
    }
    endRename();
    if (reason === "enter") void focusRow(to);
  }

  async function removeKey(key: string): Promise<void> {
    if (!isCurrent()) return;
    if (editingKey === key) endEdit();
    if (renamingKey === key) endRename();
    await persist((ownerApp, target) => deleteProperty(ownerApp, target, key));
  }

  // ── New property ─────────────────────────────────────────
  async function startAdd(): Promise<void> {
    if (readonly || !isCurrent()) return;
    addRevision += 1;
    adding = true;
    addError = null;
    const revision = addRevision;
    await tick();
    if (isCurrent() && adding && addRevision === revision) addField?.focus();
  }

  async function commitAdd(name: string): Promise<void> {
    if (!isCurrent()) return;
    const verdict = validateNewPropertyName(name, frontmatter);
    if (!verdict.ok) {
      if (verdict.reason === "empty") {
        adding = false;
        addError = null;
        return;
      }
      addError = t(`views.visualizer.block.errors.${verdict.reason}`);
      return;
    }
    const targetPath = file.path;
    const revision = addRevision;
    const saved = await writeKey(verdict.key, "");
    if (!isCurrent() || file.path !== targetPath || !adding || revision !== addRevision) return;
    if (!saved) {
      addError = t("modals.note.edit.save-error");
      addField?.retryCommit();
      return;
    }
    adding = false;
    addError = null;
    await tick();
    if (!isCurrent()) return;
    const entry = entries.find((en) => en.key === verdict.key);
    if (entry) await startEdit(entry, typeOf(entry));
  }

  // ── Menus ────────────────────────────────────────────────
  function ownedMenu(items: ContextMenuEntry[]): ContextMenuEntry[] {
    return items.map(item => "separator" in item ? item : {
      ...item, onClick: () => { if (isCurrent()) item.onClick(); },
      ...(item.submenu ? { submenu: ownedMenu(item.submenu) } : {}),
    });
  }

  function rowMenu(event: MouseEvent, entry: OverlayedEntry, index: number): void {
    event.preventDefault();
    event.stopPropagation();
    if (readonly) return;
    const current = typeOf(entry);
    const visibleKeys = entries.filter((e) => !e.hidden).map((e) => e.key);
    const items: ContextMenuEntry[] = [
      {
        title: entry.pinned ? t("views.visualizer.pane.actions.unpin") : t("views.visualizer.pane.actions.pin"),
        icon: entry.pinned ? "pin-off" : "pin",
        onClick: () => void persistOverlay(togglePinned(overlay, entry.key)),
      },
      {
        title: entry.hidden ? t("views.visualizer.pane.actions.unhide") : t("views.visualizer.pane.actions.hide"),
        icon: entry.hidden ? "eye" : "eye-off",
        onClick: () => void persistOverlay(toggleHidden(overlay, entry.key)),
      },
      { separator: true },
      {
        title: t("views.visualizer.pane.actions.move-up"),
        icon: "arrow-up",
        disabled: entry.hidden || index === 0,
        // i3-final: the menu moves write the YAML order too, as the grip does.
        onClick: () => void moveBy(entry.key, -1),
      },
      {
        title: t("views.visualizer.pane.actions.move-down"),
        icon: "arrow-down",
        disabled: entry.hidden || index >= visibleKeys.length - 1,
        onClick: () => void moveBy(entry.key, 1),
      },
      { separator: true },
      {
        title: `${t("views.visualizer.block.type")}: ${t(`data-types.${current}`)}`,
        icon: "shapes",
        onClick: () => undefined,
        submenu: [
          {
            title: t("views.visualizer.pane.types.auto"),
            icon: "wand-2",
            checked: typeOverrides[entry.key] === undefined,
            onClick: () => void writeType(entry.key, null),
          },
          { separator: true },
          ...PROPERTY_TYPES.map((type) => ({
            title: t(`data-types.${type}`),
            checked: typeOverrides[entry.key] === type,
            onClick: () => void writeType(entry.key, type),
          })),
        ],
      },
      { separator: true },
      {
        title: t("views.visualizer.block.actions.rename", { defaultValue: "Rename property" }),
        icon: "pencil",
        onClick: () => void startRename(entry.key),
      },
      {
        title: t("views.visualizer.block.actions.delete", { defaultValue: "Delete property" }),
        icon: "trash-2",
        danger: true,
        onClick: () => void removeKey(entry.key),
      },
    ];
    openContextMenu(ownedMenu(items), event.currentTarget as HTMLElement, app);
  }

  async function beginNoteRename(): Promise<void> {
    if (readonly || !isCurrent()) return;
    noteNameDraft = file.basename;
    noteNameError = "";
    editingNoteName = true;
    await tick();
    noteNameField?.select();
  }

  async function endNoteRename(): Promise<void> {
    editingNoteName = false;
    await tick();
    if (isCurrent()) noteNameTrigger?.focus({ preventScroll: true });
  }

  async function saveNoteName(): Promise<void> {
    if (savingNoteName || readonly || !isCurrent() || noteNameField?.isComposing()) return;
    const name = noteNameDraft.trim();
    if (name === file.basename) { void endNoteRename(); return; }
    if (!name || name.startsWith(".") || /[\\/:*?"<>|\u0000-\u001f]|\.$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) || !isValidPath(name)) {
      noteNameError = t("note-rename.invalid");
      return;
    }
    const separator = ownerPath.lastIndexOf("/");
    const destination = ownerPath.slice(0, separator + 1) + name + "." + file.extension;
    savingNoteName = true;
    try {
      const applied = await persist(async (ownerApp, target) => {
        if (!isCurrent() || ownerApp.vault.getAbstractFileByPath(ownerPath) !== target) return false;
        const existing = ownerApp.vault.getAbstractFileByPath(destination);
        if (existing && existing !== target) return false;
        await ownerApp.fileManager.renameFile(target, destination);
        return true;
      });
      if (applied) void endNoteRename();
      else if (isCurrent()) noteNameError = t("note-rename.failed");
    } finally { savingNoteName = false; }
  }

  function blockMenu(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget as HTMLElement;
    const items: ContextMenuEntry[] = [
      {
        title: showHidden
          ? t("views.visualizer.pane.actions.hide-hidden")
          : `${t("views.visualizer.pane.actions.show-hidden")} (${hiddenCount})`,
        icon: showHidden ? "eye-off" : "eye",
        checked: showHidden,
        disabled: !showHidden && hiddenCount === 0,
        onClick: () => {
          showHidden = !showHidden;
        },
      },
      {
        title: t("note-rename.title"),
        icon: "pencil",
        onClick: () => void beginNoteRename(),
      },
      {
        title: t("note-scanner.title"),
        icon: "scan-line",
        onClick: () => scanNote(anchor),
      },
      {
        title: t("reminders.edit"),
        icon: "bell",
        onClick: () => {
          if (isCurrent()) openNoteReminder(app, file, undefined, () => isCurrent() && !readonly);
        },
      },
      {
        title: t("views.visualizer.pane.actions.add-relation"),
        icon: "link",
        onClick: addRelation,
      },
      { separator: true },
      {
        title: t("views.visualizer.pane.actions.reset"),
        icon: "rotate-ccw",
        disabled: !hasOverlay,
        onClick: () => void persistOverlay({ hidden: [], pinned: [], order: [] }),
      },
    ];
    openContextMenu(ownedMenu(readonly ? items.slice(0, 1) : items), event.currentTarget as HTMLElement, app);
  }

  function scanNote(anchor: HTMLElement) {
    if (isCurrent() && !readonly) {
      openNoteScanner(app, { file, isWritable: () => isCurrent() && !readonly }, anchor);
    }
  }

  $: if (readonly) retireEditors();
  function retireEditors(): void {
    endEdit(); endRename(); endDrag();
    adding = false;
    addRevision++;
  }

  function addRelation(): void {
    if (readonly || !isCurrent()) return;
    new RelationPickerModal(
      app,
      (chosen) => {
        if (isCurrent()) void persist((ownerApp, target) => appendRelationToFile(ownerApp, target, { path: pathFromFile(chosen) }));
      },
      {
        excludePath: file.path,
        placeholder: t("views.visualizer.pane.actions.pick-relation-placeholder"),
      },
    ).open();
  }

  // ── Display helpers ──────────────────────────────────────
  function openLink(raw: string): void {
    void app.workspace.openLinkText(stripToPath(raw), file.path, false);
  }

  function openPath(path: string): void {
    const target = app.vault.getAbstractFileByPath(path);
    if (target instanceof TFile) void app.workspace.getLeaf(false).openFile(target);
  }

  function baseName(path: string): string {
    const slash = path.lastIndexOf("/");
    return (slash >= 0 ? path.slice(slash + 1) : path).replace(/\.md$/i, "");
  }

  function iconFor(type: PropertyType): string {
    switch (type) {
      case "number": return "binary";
      case "boolean": return "check-square";
      case "date": return "calendar";
      case "datetime": return "clock";
      case "list": return "list";
      case "tags": return "tags";
      case "select": case "status": return "circle-dot";
      case "color": return "palette";
      case "relation": return "link";
      case "formula": case "rollup": return "sigma";
      case "url": return "globe";
      case "email": return "mail";
      case "phone": return "phone";
      default: return "text";
    }
  }

  function readOnlyTitle(entry: OverlayedEntry): string {
    return isNestedValue(entry.value)
      ? t("views.visualizer.block.nested", { defaultValue: "Nested value: edit it in the note's YAML" })
      : t("views.visualizer.block.read-only");
  }
</script>

<section class="ppp-note-props" aria-label={t("views.visualizer.block.title")}>
  <header class="ppp-note-props__head">
    <button
      type="button"
      class="ppp-note-props__title"
      aria-expanded={!collapsed}
      on:click={() => (collapsed = !collapsed)}
    >
      <Icon name={collapsed ? "chevron-right" : "chevron-down"} size="sm" />
      {t("views.visualizer.block.title")}
    </button>
    <div class="ppp-note-props__head-actions">
      {#if !readonly}
        <button
          type="button"
          bind:this={noteNameTrigger}
          class="ppp-note-props__icon clickable-icon"
          aria-label={t("note-rename.title")}
          aria-expanded={editingNoteName}
          title={t("note-rename.title")}
          on:click={() => void beginNoteRename()}
        ><Icon name="pencil" size="sm" /></button>
        <button
          type="button"
          class="ppp-note-props__icon clickable-icon"
          aria-label={t("note-scanner.title")}
          title={t("note-scanner.title")}
          on:click={(event) => scanNote(event.currentTarget)}
        ><Icon name="scan-line" size="sm" /></button>
      {/if}
      <button
        type="button"
        class="ppp-note-props__icon clickable-icon"
        aria-label={t("views.visualizer.block.options")}
        title={t("views.visualizer.block.options")}
        on:click={blockMenu}
      ><Icon name="more-horizontal" size="sm" /></button>
    </div>
  </header>

  {#if editingNoteName && !readonly}
    <div class="ppp-note-props__note-name">
      <TextField
        bind:this={noteNameField}
        value={file.basename}
        ariaLabel={t("note-rename.title")}
        error={Boolean(noteNameError)}
        disabled={savingNoteName}
        on:input={(event) => { noteNameDraft = event.detail; noteNameError = ""; }}
        on:commit={(event) => { if (event.detail.reason === "enter") void saveNoteName(); }}
        on:cancel={() => void endNoteRename()}
      />
      <div class="ppp-note-props__head-actions">
        <button type="button" disabled={savingNoteName} on:click={() => void endNoteRename()}>{t("common.cancel")}</button>
        <button type="button" class="mod-cta" disabled={savingNoteName} on:click={() => void saveNoteName()}>{t("modals.note.edit.save")}</button>
      </div>
      {#if noteNameError}
        <div class="ppp-note-props__error" role="alert">{noteNameError}</div>
      {/if}
    </div>
  {/if}

  {#if !collapsed}
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
    <ul
      class="ppp-note-props__list"
      bind:this={listEl}
      on:keydown|capture={onListKeydownCapture}
      on:keydown={onListKeydown}
    >
      {#each entries as entry, index (entry.key)}
        {@const type = typeOf(entry)}
        {@const canEdit = editable(entry, type, readonly)}
        <li
          class="ppp-note-props__row"
          class:is-hidden={entry.hidden}
          class:is-pinned={entry.pinned}
          class:is-dragging={dragKey === entry.key}
          class:is-drop-before={dropMarker?.key === entry.key && !dropMarker.after}
          class:is-drop-after={dropMarker?.key === entry.key && dropMarker.after}
          data-row-key={entry.key}
          style:transform={dragKey === entry.key ? `translateY(${remAt(dragDy, rootPx)})` : null}
        >
          {#if renamingKey === entry.key}
            <div class="ppp-note-props__rename">
              <TextField
                bind:this={renameField}
                value={entry.key}
                ariaLabel={t("views.visualizer.block.actions.rename", { defaultValue: "Rename property" })}
                error={renameError !== null}
                commitUnchanged
                on:commit={(e) => commitRename(entry.key, e.detail.value, e.detail.reason)}
                on:input={() => { renameSession += 1; renameError = null; }}
                on:cancel={() => endRename(true)}
              />
              {#if renameError}
                <span class="ppp-note-props__error" role="alert">{renameError}</span>
              {/if}
            </div>
          {:else}
            <button
              type="button"
              class="ppp-note-props__key"
              disabled={readonly}
              title={`${entry.key} · ${t(`data-types.${type}`)}`}
              on:click={(e) => rowMenu(e, entry, index)}
            >
              <Icon name={entry.pinned ? "pin" : iconFor(type)} size="sm" />
              <span class="ppp-note-props__key-text">{entry.key}</span>
            </button>
          {/if}

          <div class="ppp-note-props__value">
            {#if canEdit && type === "boolean"}
              <input
                type="checkbox"
                class="ppp-note-props__check"
                data-row-nav
                checked={entry.value === true}
                aria-label={entry.key}
                on:change={(e) => commitBoolean(entry, e.currentTarget.checked)}
              />
            {:else if canEdit && (type === "date" || type === "datetime")}
              <!-- i3-props: arrows land on the row; Enter hands focus to the picker. -->
              <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
              <div
                class="ppp-note-props__date"
                data-row-nav
                role="group"
                tabindex="-1"
                aria-label={entry.key}
                on:keydown={(e) => {
                  if (e.key !== "Enter" || e.target !== e.currentTarget) return;
                  e.preventDefault();
                  e.currentTarget.querySelector<HTMLElement>("input, button")?.focus();
                }}
              >
                <DateField
                  value={parseStoredDate(entry.value)}
                  suggestions={dateSuggestions[entry.key] ?? []}
                  withTime={type === "datetime"}
                  ariaLabel={entry.key}
                  on:change={(e) => commitDate(entry, type, e.detail)}
                />
              </div>
            {:else if canEdit && editingKey === entry.key && isListType(type)}
              <ChipsEditor
                items={acceptedLists.get(entry.key)?.value ?? editableListItems(entry.value)}
                suggestions={choiceOptions.map(option => option.value ?? option.label)}
                {type}
                ariaLabel={entry.key}
                pickable={type === "relation"}
                on:change={(e) => commitList(entry, type, e.detail)}
                on:done={(e) => endEdit(e.detail)}
                on:pick={(e) => pickRelationItem(entry, e.detail)}
              />
            {:else if canEdit && editingKey === entry.key}
              <ComboField
                bind:this={comboField}
                value={draftOf(entry.value, type)}
                options={choiceOptions}
                allowCustom
                allowEmpty
                commitOnDestroy={false}
                preserveInvalidOnBlur
                validate={validDraft(type)}
                error={editError !== null}
                inputMode={type === "number" ? "decimal" : type === "email" ? "email" : type === "url" ? "url" : type === "phone" ? "tel" : "text"}
                commitUnchanged
                ariaLabel={entry.key}
                on:commit={(e) => commitText(entry, type, e.detail.value, e.detail.reason)}
                on:draftChange={() => { editRevision += 1; editError = null; }}
                on:cancel={() => endEdit(true)}
              />
              {#if editError}
                <span class="ppp-note-props__error" role="alert">{editError}</span>
              {/if}
            {:else}
              <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
              <div
                class="ppp-note-props__display"
                class:is-editable={canEdit}
                class:is-readonly={!canEdit}
                data-row-nav
                role={canEdit ? "button" : "group"}
                tabindex={canEdit ? 0 : -1}
                aria-label={canEdit ? undefined : entry.key}
                title={canEdit ? undefined : readOnlyTitle(entry)}
                on:click={(e) => canEdit && !isPaletteClick(e) && startEdit(entry, type)}
                on:keydown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (canEdit && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    void startEdit(entry, type);
                  }
                }}
              >
                {#if isNestedValue(entry.value)}
                  <code class="ppp-note-props__object">{JSON.stringify(entry.value)}</code>
                {:else if listItems(entry.value).length === 0}
                  <span class="ppp-note-props__empty">{t("views.visualizer.block.empty")}</span>
                {:else if Array.isArray(entry.value) || type === "relation" || type === "tags"}
                  {#each listItems(entry.value) as item}
                    {#if isWikilink(item)}
                      <button
                        type="button"
                        class="ppp-note-props__chip internal-link"
                        on:click|stopPropagation={() => openLink(item)}
                      >{stripToDisplay(item)}</button>
                    {:else}
                      <span class="ppp-note-props__chip">{type === "tags" ? `#${item.replace(/^#+/, "")}` : item}</span>
                    {/if}
                  {/each}
                {:else if isColorValue(entry.value)}
                  {#if canEdit}
                    <details class="ppp-note-props__palette-inline">
                      <summary><span class="ppp-note-props__swatch" style:background={normalizeColor(entry.value) ?? ""} aria-hidden="true"></span> {String(entry.value)}</summary>
                      <ColorPicker
                        scrollable={false}
                        value={normalizeColor(entry.value) ?? DEFAULT_COLOR}
                        on:change={(e) => commitColor(entry, e.detail)}
                      />
                    </details>
                  {:else}
                    <span class="ppp-note-props__swatch" style:background={normalizeColor(entry.value) ?? ""} aria-hidden="true"></span>
                    {String(entry.value)}
                  {/if}
                {:else if type === "url" || type === "email" || type === "phone"}
                  {@const link = buildLinkHref(entry.value, type)}
                  {#if link}
                    <a
                      class="ppp-note-props__link"
                      href={link.href}
                      target={type === "url" ? "_blank" : undefined}
                      rel="noopener noreferrer"
                      on:click|stopPropagation
                    >{link.label}</a>
                  {:else}
                    {String(entry.value)}
                  {/if}
                {:else}
                  {String(entry.value)}
                {/if}
              </div>
            {/if}
          </div>

          <button
            type="button"
            class="ppp-note-props__icon clickable-icon"
            disabled={readonly}
            aria-label={t("views.visualizer.block.more")}
            title={t("views.visualizer.block.more")}
            on:click={(e) => rowMenu(e, entry, index)}
          ><Icon name="more-horizontal" size="sm" /></button>
          {#if entry.hidden || readonly}
            <span class="ppp-note-props__grip is-placeholder" aria-hidden="true"></span>
          {:else}
            <!-- i3-final: pointer events, so a finger drags as a mouse does; Alt+↑/↓ from the keyboard. -->
            <button
              type="button"
              class="ppp-note-props__grip clickable-icon"
              data-row-grip
              aria-label={`${entry.key}: ${t("views.visualizer.block.reorder", { defaultValue: "Drag to reorder (Alt+↑ / Alt+↓)" })}`}
              title={t("views.visualizer.block.reorder", { defaultValue: "Drag to reorder (Alt+↑ / Alt+↓)" })}
              on:pointerdown={(e) => onGripDown(e, entry.key)}
              on:pointermove={onGripMove}
              on:pointerup={onGripUp}
              on:pointercancel={endDrag}
              on:lostpointercapture={(e) => e.pointerId === dragPointer && endDrag()}
            ><Icon name="grip-vertical" size="xs" /></button>
          {/if}
        </li>
      {/each}
    </ul>

    {#if adding && !readonly}
      <div class="ppp-note-props__add-row">
        <TextField
          bind:this={addField}
          placeholder={t("views.visualizer.block.name-placeholder")}
          ariaLabel={t("views.visualizer.block.name-placeholder")}
          commitUnchanged
          on:commit={(e) => commitAdd(e.detail.value)}
          on:input={() => { addRevision += 1; addError = null; }}
          on:cancel={() => {
            addRevision += 1;
            adding = false;
            addError = null;
          }}
        />
        {#if addError}
          <span class="ppp-note-props__error" role="alert">{addError}</span>
        {/if}
      </div>
    {:else if !readonly}
      <button type="button" class="ppp-note-props__add" on:click={startAdd}>
        {t("views.visualizer.block.add")}
      </button>
    {/if}

    {#if linkedFrom.length > 0}
      <div class="ppp-note-props__linked">
        <span class="ppp-note-props__linked-title">{t("views.visualizer.pane.linked-from.title")}</span>
        {#each linkedFrom as link (link.sourcePath + ":" + link.viaKey)}
          <button
            type="button"
            class="ppp-note-props__chip internal-link"
            title={`${link.sourcePath} · ${t("views.visualizer.pane.linked-from.via")} ${link.viaKey}`}
            on:click={() => openPath(link.sourcePath)}
          >{baseName(link.sourcePath)}</button>
        {/each}
      </div>
    {/if}
  {/if}
</section>

<style>
  /* Obsidian's own block is hidden only in views the manager marked.
     i2-record (D01): Live Preview shows it again with a more specific rule of
     its own (measured on the stand: display block under our class), so the
     hide is !important — it is the one switch between the two blocks. */
  :global(.ppp-note-props-replace-native .metadata-container) {
    display: none !important;
  }
  /* i2-record (D02): in Source mode the YAML itself is on screen; a second,
     editable copy of it above is a duplicate. */
  :global(.markdown-source-view:not(.is-live-preview) .ppp-note-props-host) {
    display: none;
  }
  /* i3-props: sizes are in em of the block's own text, and the layout follows
     the width of the note (the container), not of the window — a note in a
     narrow split on a desktop stacks the same way a phone does. */
  .ppp-note-props {
    container: ppp-note-props / inline-size;
    display: flex;
    flex-direction: column;
    gap: 0.15em;
    margin: 0 0 1.15em;
    font-size: var(--font-ui-small, 0.875em);
  }
  .ppp-note-props__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.6em;
  }
  .ppp-note-props__note-name {
    display: grid;
    gap: var(--size-4-2);
    min-inline-size: 0;
    margin-block-end: var(--size-4-2);
    padding: var(--size-4-2);
    border-radius: var(--radius-m);
    background: var(--background-secondary);
  }
  .ppp-note-props__note-name > .ppp-note-props__head-actions { justify-content: flex-end; }
  .ppp-note-props__head-actions {
    display: flex;
    align-items: center;
    gap: 0.2em;
  }
  .ppp-note-props__title {
    display: inline-flex;
    align-items: center;
    gap: 0.3em;
    background: transparent;
    border: 0;
    box-shadow: none;
    padding: 0.3em 0;
    color: var(--text-muted);
    font-weight: var(--font-semibold, 600);
    cursor: pointer;
  }
  .ppp-note-props__icon {
    flex: none;
    min-width: 1.9em;
    min-height: 2.1em;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: 0;
    box-shadow: none;
    color: var(--text-faint);
    cursor: pointer;
  }
  .ppp-note-props__list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .ppp-note-props__row {
    display: grid;
    grid-template-columns: minmax(8em, 30%) minmax(0, 1fr) auto auto;
    align-items: center;
    column-gap: 0.4em;
    min-height: 2.1em;
    border-radius: var(--radius-s, 0.3em);
    position: relative;
    /* The drop line and the lift ease in; the dragged row itself follows the pointer 1:1. */
    transition: box-shadow 120ms ease-out, background-color 120ms ease-out;
  }
  .ppp-note-props__row.is-hidden {
    opacity: 0.55;
  }
  /* i3-final: the grip. touch-action none — a finger on it drags the row
     instead of scrolling the note. It sits at the right end, compact, next
     to «⋯»: the row's text starts at the edge. */
  .ppp-note-props__grip {
    flex: none;
    width: 1.5em;
    min-height: 2.1em;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    background: transparent;
    border: 0;
    box-shadow: none;
    color: var(--text-faint);
    cursor: grab;
    touch-action: none;
    opacity: 0.45;
    transition: opacity 120ms ease-out, color 120ms ease-out;
  }
  .ppp-note-props__grip:focus-visible,
  .ppp-note-props__row.is-dragging .ppp-note-props__grip {
    opacity: 1;
    color: var(--text-muted);
  }
  @media (hover: hover) and (pointer: fine) {
    .ppp-note-props__row:hover .ppp-note-props__grip {
      opacity: 1;
    }
  }
  /* A finger has no hover: the grip stays fully visible and gets a finger-sized target. */
  @media (pointer: coarse) {
    .ppp-note-props__grip {
      opacity: 1;
      width: 2.25em;
    }
  }
  .ppp-note-props__grip.is-placeholder {
    cursor: default;
  }
  .ppp-note-props__row.is-dragging {
    position: relative;
    z-index: var(--ppp-z-raised, 1);
    transition: none;
    background: var(--background-secondary);
    box-shadow: var(--shadow-s);
    will-change: transform;
  }
  .ppp-note-props__row.is-dragging .ppp-note-props__grip {
    cursor: grabbing;
  }
  .ppp-note-props__row.is-drop-before {
    box-shadow: inset 0 0.15em 0 var(--interactive-accent);
  }
  .ppp-note-props__row.is-drop-after {
    box-shadow: inset 0 -0.15em 0 var(--interactive-accent);
  }
  .ppp-note-props__key {
    /* i2-record (N10): Obsidian centres button content, so each key sat at a
       different x by the length of its name. Keys line up at the start. */
    display: inline-flex;
    justify-content: flex-start;
    align-items: center;
    gap: 0.45em;
    min-width: 0;
    background: transparent;
    border: 0;
    box-shadow: none;
    padding: 0.3em;
    color: var(--text-muted);
    text-align: left;
    cursor: pointer;
  }
  .ppp-note-props__row.is-pinned .ppp-note-props__key {
    color: var(--text-accent);
  }
  .ppp-note-props__key-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ppp-note-props__rename {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15em;
  }
  .ppp-note-props__value {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15em;
  }
  /* i2-record (D05): a long value (a cover link) ran under «⋯» and off the
     screen; every value item ends in an ellipsis inside its column. */
  .ppp-note-props__display > :global(*) {
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ppp-note-props__display {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3em;
    min-height: 2em;
    padding: 0.15em 0.45em;
    border-radius: var(--radius-s, 0.3em);
    color: var(--text-normal);
    word-break: break-word;
  }
  .ppp-note-props__display.is-editable {
    cursor: text;
  }
  .ppp-note-props__display:focus-visible,
  .ppp-note-props__date:focus-visible {
    outline: var(--ppp-border-width) solid var(--interactive-accent);
  }
  .ppp-note-props__display.is-readonly {
    color: var(--text-muted);
  }
  .ppp-note-props__empty {
    color: var(--text-faint);
  }
  .ppp-note-props__chip {
    display: inline-flex;
    align-items: center;
    padding: 0 0.45em;
    min-height: 1.6em;
    border-radius: var(--radius-s, 0.3em);
    background: var(--background-modifier-hover);
    border: 0;
    box-shadow: none;
    color: var(--text-normal);
    font: inherit;
  }
  .ppp-note-props__chip.internal-link {
    color: var(--link-color, var(--text-accent));
    cursor: pointer;
  }
  .ppp-note-props__swatch {
    display: inline-block;
    flex: none;
    width: 1em;
    height: 1em;
    padding: 0;
    border-radius: 0.2em;
    border: var(--ppp-border-width) solid var(--background-modifier-border);
    box-shadow: none;
  }
  .ppp-note-props__display > .ppp-note-props__palette-inline {
    width: 100%;
    min-width: 0;
    flex: none;
    overflow: visible;
    white-space: normal;
  }
  .ppp-note-props__link {
    color: var(--text-accent);
    word-break: break-all;
  }
  .ppp-note-props__object {
    font-size: 0.93em;
    color: var(--text-faint);
  }
  .ppp-note-props__check {
    margin: 0.3em 0.45em;
  }
  .ppp-note-props__error {
    font-size: 0.85em;
    color: var(--text-error);
  }
  .ppp-note-props__add {
    align-self: flex-start;
    background: transparent;
    border: 0;
    box-shadow: none;
    padding: 0.3em;
    min-height: 2.3em;
    color: var(--text-faint);
    cursor: pointer;
  }
  .ppp-note-props__add-row {
    display: flex;
    flex-direction: column;
    gap: 0.15em;
    max-width: 23em;
  }
  .ppp-note-props__linked {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3em;
    padding-top: 0.3em;
  }
  .ppp-note-props__linked-title {
    color: var(--text-muted);
    margin-right: 0.3em;
  }
  /* i3-props: a narrow note (a phone, a side split) puts the key above its
     value, and the value wraps instead of ending in an ellipsis — on a phone
     the ellipsis hid most of every value. */
  @container ppp-note-props (max-width: 32em) {
    .ppp-note-props__row {
      grid-template-columns: minmax(0, 1fr) auto auto;
      grid-template-areas: "key more grip" "value value value";
      row-gap: 0;
      padding-bottom: 0.3em;
    }
    .ppp-note-props__grip {
      grid-area: grip;
    }
    .ppp-note-props__key,
    .ppp-note-props__rename {
      grid-area: key;
    }
    .ppp-note-props__value {
      grid-area: value;
    }
    .ppp-note-props__icon {
      grid-area: more;
    }
    .ppp-note-props__display > :global(*) {
      white-space: normal;
      overflow-wrap: anywhere;
    }
  }
</style>
