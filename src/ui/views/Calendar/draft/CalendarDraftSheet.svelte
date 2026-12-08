<script context="module" lang="ts">
  let instances = 0;
</script>

<script lang="ts">
  /**
   * w4-calendar-draft — the bottom form of a calendar draft. It is part of the
   * leaf's own layout, under the calendar, which shrinks to make room: no
   * backdrop, no focus trap, nothing over the grid, so the draft can still be
   * moved and stretched while the form is open. ✓ writes the one note (through
   * CalendarView), ✕ and Escape discard the draft. Text fields commit on Enter
   * or blur like every TextField; an IME composition neither confirms nor
   * cancels. A refusal is shown here and every value stays for another try.
   */
  import dayjs from "dayjs";
  import type { App } from "obsidian";
  import type { DataField } from "src/lib/dataframe/dataframe";
  import type { DateFormatConfig } from "src/settings/v3/settings";
  import { onDestroy, onMount } from "svelte";
  import { Icon } from "obsidian-svelte";
  import { i18n } from "src/lib/stores/i18n";
  import TextField from "src/ui/components/fields/TextField.svelte";
  import ComboField from "src/ui/components/fields/ComboField.svelte";
  import type { ComboOption } from "src/ui/components/fields/comboOptions";
  import ColorPicker from "src/ui/components/ColorPicker/ColorPicker.svelte";
  import DateField from "src/ui/components/fields/DateField.svelte";
  import { isImeKey, recordImeCompositionEnd } from "src/ui/components/fields/draftController";
  import { eventStart, reminderLeadTimes, validReminderMinutes } from "src/lib/reminders/eventTime";
  import { toNumber } from "src/lib/engine/numeric";
  import CalendarDraftProperties from "./CalendarDraftProperties.svelte";
  import NoteSuggestions from "src/ui/components/NoteSuggestions.svelte";
  import { conflictingDraftFields, draftNeedsSeparateEnd, hasComputedDraftTime, draftFileName, draftPayload, suggestedDraftFields, type CalendarDraft, type CalendarDraftController } from "./calendarDraft";

  export let controller: CalendarDraftController;
  export let templates: readonly string[] = [];
  export let statusOptions: ComboOption[] = [];
  /** An embedded calendar's host reserves the phone's bottom bar once, outside the widget. */
  export let embedded = false;
  /** Why a file name cannot be used ("" when it can): the create window's rules. */
  export let nameProblem: (fileName: string) => string = () => "";
  /** Desktop: the name is selected on open. A phone keeps its keyboard down. */
  export let autoFocus = false;
  /** Where focus goes when the form closes with focus inside it. */
  export let returnFocus: HTMLElement | null = null;
  export let onConfirm: () => void;
  export let reminderLeadMinutes: number | null | undefined = undefined;
  export let reminderTimezone = "local";
  export let host: App | undefined = undefined;
  export let fields: readonly DataField[] = [];
  export let dateFormat: DateFormatConfig | undefined = undefined;

  const uid = `ppp-draft-sheet-${++instances}`;
  let rootEl: HTMLElement | null = null;
  let nameField: TextField | null = null;
  let customFields: CalendarDraftProperties | null = null;
  let startField: DateField | null = null, endField: DateField | null = null;
  let composing = false, alive = true;
  // The text in the name and icon fields; the draft takes it on commit, and ✓
  // takes it as well (a tap on a phone does not blur the field first).
  let typedName = "";
  let typedIcon = "";
  let typedStatus = "";
  let colorOpen = false;
  let sheetSize: number | null = null;
  let resizePointer: { id: number; startY: number; startSize: number; parentHeight: number } | null = null;
  let seeded = -1;

  $: state = $controller;
  $: draft = state.draft;
  $: seed(draft);
  function seed(d: CalendarDraft | null): void {
    if (!d || d.session === seeded) return;
    seeded = d.session;
    composing = false;
    colorOpen = false;
    typedName = d.name;
    typedIcon = d.icon;
    typedStatus = d.status;
  }

  $: untitled = $i18n.t("modals.note.create.untitled");
  $: conflicts = draft ? conflictingDraftFields(draft.mapping, draft.hasTime) : [];
  $: rangeConflict = draft ? draftNeedsSeparateEnd(draft) : false;
  $: readonlyTime = draft ? hasComputedDraftTime(draft) : false;
  $: mappingProblem = conflicts.length ? $i18n.t("views.calendar.draft.mapping-conflict", { fields: conflicts.join(", ") })
    : rangeConflict ? $i18n.t("views.calendar.draft.separate-end")
    : readonlyTime ? $i18n.t("views.calendar.draft.computed-time") : "";
  $: problem = mappingProblem || (draft ? nameProblem(draftFileName({ ...draft, name: typedName }, untitled)) : "");
  $: computed = draft ? computedOf(draft) : [];
  $: suggestions = draft ? suggestedDraftFields(draft) : [];
  function reminderLabel(minutes: number): string {
    return minutes === 0 ? $i18n.t("reminders.calendar-at-start") : $i18n.t("reminders.calendar-lead", { minutes });
  }
  $: canChooseReminder = !!draft && draft.hasTime && draft.mapping.start !== "name" && !readonlyTime;
  $: reminderAt = draft && canChooseReminder ? previewReminder(draft, reminderLeadMinutes, reminderTimezone, dateFormat?.writeFormat) : undefined;
  function previewReminder(d: CalendarDraft, lead: number | null | undefined, timezone: string, writeFormat?: string): number | undefined {
    const minutes = d.reminder === "view" ? lead : d.reminder;
    if (!validReminderMinutes(minutes)) return;
    const values = draftPayload(d, d.start, "").values;
    const start = eventStart({ dateField: d.mapping.start, timeField: d.mapping.startTime, timezone, ...(writeFormat && { writeFormat }) }, values);
    return start === undefined ? undefined : start - minutes * 60_000;
  }
  $: writable = (name: string | undefined) => !!name && !computed.includes(name);
  $: inheritedDone = !!draft?.templatePath && !!draft.mapping.check
    && draft.prefill[draft.mapping.check] === undefined && !draft.edited.includes("done");

  function computedOf(d: CalendarDraft): string[] {
    const m = d.mapping;
    const mapped = [
      m.start,
      m.end,
      ...(d.hasTime ? [m.startTime, m.endTime] : []),
      m.creation,
      m.color,
      m.icon,
      m.check,
      m.status,
    ];
    return [...new Set(mapped.filter((n): n is string => !!n && m.computed.includes(n)))];
  }

  function reflectMixed(node: HTMLInputElement, value: boolean) {
    node.indeterminate = value;
    return { update(next: boolean) { node.indeterminate = next; } };
  }

  /** Move focus to the name (the draft was tapped on the grid). */
  export function focusName(): void {
    nameField?.focus();
  }

  function confirm(): void {
    if (!alive || composing || !draft || state.saving || problem) return;
    if (customFields && !customFields.canSubmit()) return;
    const startValid = startField?.commitDraft(), endValid = endField?.commitDraft();
    if (!startValid || !endValid) return;
    controller.edit({
      ...(typedName !== draft.name ? { name: typedName } : {}),
      ...(typedIcon !== draft.icon ? { icon: typedIcon } : {}),
      ...(typedStatus !== draft.status ? { status: typedStatus } : {}),
    });
    onConfirm();
  }

  function onNameCommit(e: CustomEvent<{ value: string; reason: "enter" | "blur" | "tab" }>): void {
    typedName = e.detail.value;
    controller.edit({ name: e.detail.value });
    if (e.detail.reason === "enter") confirm();
  }

  function onIconCommit(e: CustomEvent<{ value: string }>): void {
    typedIcon = e.detail.value;
    controller.edit({ icon: e.detail.value });
  }

  function onKeydown(e: KeyboardEvent): void {
    // A field that restored its text has consumed this Escape already.
    if (e.key !== "Escape" || composing || isImeKey(e) || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    if (!state.saving) controller.cancel();
  }

  /** Until the user resizes, the sheet follows its content; this is its current share of the host. */
  function currentSize(): number {
    const parentHeight = rootEl?.parentElement?.getBoundingClientRect().height ?? 0;
    const height = rootEl?.getBoundingClientRect().height ?? 0;
    if (parentHeight <= 0 || height <= 0) return 42;
    return Math.max(25, Math.min(78, Math.round((height / parentHeight) * 100)));
  }

  function resizeByKeyboard(e: KeyboardEvent): void {
    const step = e.shiftKey ? 8 : 3;
    const size = sheetSize ?? currentSize();
    if (e.key === "ArrowUp") sheetSize = Math.min(78, size + step);
    else if (e.key === "ArrowDown") sheetSize = Math.max(25, size - step);
    else if (e.key === "Home") sheetSize = 25;
    else if (e.key === "End") sheetSize = 78;
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function beginResize(e: PointerEvent): void {
    if (e.button !== 0 || !rootEl?.parentElement) return;
    const parentHeight = rootEl.parentElement.getBoundingClientRect().height;
    if (parentHeight <= 0) return;
    e.preventDefault();
    resizePointer = { id: e.pointerId, startY: e.clientY, startSize: sheetSize ?? currentSize(), parentHeight };
    const handle = e.currentTarget as HTMLElement;
    if (typeof handle.setPointerCapture === "function") handle.setPointerCapture(e.pointerId);
  }

  function moveResize(e: PointerEvent): void {
    if (!resizePointer || e.pointerId !== resizePointer.id) return;
    const delta = ((resizePointer.startY - e.clientY) / resizePointer.parentHeight) * 100;
    sheetSize = Math.max(25, Math.min(78, Math.round(resizePointer.startSize + delta)));
  }

  function endResize(e: PointerEvent): void {
    if (resizePointer?.id === e.pointerId) resizePointer = null;
  }

  const at = (date: Date | null) => (date ? dayjs(date) : null);

  onMount(() => {
    if (autoFocus) nameField?.select();
  });

  onDestroy(() => {
    alive = false;
    const doc = rootEl?.ownerDocument;
    const active = doc?.activeElement ?? null;
    // ✓ is disabled while the note is written, which drops its focus to the body.
    const inside = !active || active === doc?.body || !!rootEl?.contains(active);
    if (rootEl && inside && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  });
  $: if (state.error && !state.saving) nameField?.retryCommit();
</script>

{#if draft}
  {#key draft.session}
  <div
    bind:this={rootEl}
    class="ppp-draft-sheet"
    class:ppp-draft-sheet--embedded={embedded}
    class:ppp-draft-sheet--palette={colorOpen}
    style:block-size={sheetSize === null ? null : `${sheetSize}%`}
    style:max-block-size={sheetSize === null ? null : "78%"}
    role="dialog"
    aria-modal="false"
    aria-labelledby="{uid}-title"
    aria-busy={state.saving}
    data-draft-session={draft.session}
    on:keydown={onKeydown}
    on:compositionstart={() => (composing = true)}
    on:compositionend={(event) => { composing = false; recordImeCompositionEnd(event); }}
  >
    <div
      class="ppp-draft-sheet__resize"
      role="slider"
      aria-label={$i18n.t("views.calendar.draft.resize")}
      aria-orientation="vertical"
      aria-valuemin="25"
      aria-valuemax="78"
      aria-valuenow={sheetSize ?? 42}
      aria-valuetext="{sheetSize ?? 42}%"
      tabindex="0"
      on:pointerdown={beginResize}
      on:pointermove={moveResize}
      on:pointerup={endResize}
      on:pointercancel={endResize}
      on:lostpointercapture={() => (resizePointer = null)}
      on:keydown={resizeByKeyboard}
    ></div>
    <div class="ppp-draft-sheet__bar">
      <button
        type="button"
        class="ppp-draft-sheet__button clickable-icon"
        aria-label={$i18n.t("views.calendar.draft.discard")}
        title={$i18n.t("views.calendar.draft.discard")}
        disabled={state.saving}
        on:pointerdown|preventDefault
        on:mousedown|preventDefault
        on:click={() => { if (!state.saving) controller.cancel(); }}
      >
        <Icon name="x" />
      </button>
      <span class="ppp-draft-sheet__title" id="{uid}-title">{$i18n.t("views.calendar.draft.title")}</span>
      <button
        type="button"
        class="ppp-draft-sheet__button ppp-draft-sheet__confirm mod-cta"
        aria-label={state.saving ? $i18n.t("modals.note.create.creating") : $i18n.t("modals.note.create.create")}
        title={state.saving ? $i18n.t("modals.note.create.creating") : $i18n.t("modals.note.create.create")}
        disabled={state.saving || !!problem}
        on:pointerdown|preventDefault
        on:mousedown|preventDefault
        on:click={confirm}
      >
        <Icon name={state.saving ? "loader" : "check"} />
        <span class="ppp-draft-sheet__label">{state.saving ? $i18n.t("modals.note.create.creating") : $i18n.t("modals.note.create.create")}</span>
      </button>
    </div>

    <div class="ppp-draft-sheet__body">
    {#if mappingProblem}
      <p class="ppp-draft-sheet__error" role="alert">{mappingProblem}</p>
    {/if}

    {#if state.error}
      <p class="ppp-draft-sheet__error" role="alert">
        {$i18n.t("modals.note.create.save-error", { message: state.error })}
      </p>
    {/if}

    <div class="ppp-draft-sheet__fields">
      <div class="ppp-draft-sheet__field ppp-draft-sheet__field--wide">
        <label class="ppp-draft-sheet__caption" for="{uid}-name">{$i18n.t("modals.note.create.name.name")}</label>
        <TextField
          bind:this={nameField}
          id="{uid}-name"
          value={draft.name}
          inputClass="ppp-draft-sheet__input"
          error={!!problem && !mappingProblem}
          readOnly={state.saving}
          on:input={(e) => (typedName = e.detail)}
          on:commit={onNameCommit}
          on:cancel={() => (typedName = draft?.name ?? "")}
        />
        {#if problem && !mappingProblem}<span class="ppp-draft-sheet__problem">{problem}</span>{/if}
      </div>

      {#if templates.length}
        <div class="ppp-draft-sheet__field ppp-draft-sheet__field--wide">
          <label class="ppp-draft-sheet__caption" for="{uid}-template">{$i18n.t("modals.note.create.templatePath.name")}</label>
          <select
            id="{uid}-template"
            class="dropdown ppp-draft-sheet__input"
            value={draft.templatePath}
            disabled={state.saving}
            on:change={(e) => controller.edit({ templatePath: e.currentTarget.value })}
          >
            <option value="">{$i18n.t("modals.note.create.templatePath.none")}</option>
            {#each templates as path}
              <option value={path}>{path}</option>
            {/each}
          </select>
        </div>
      {/if}

      <label class="ppp-draft-sheet__field ppp-draft-sheet__field--wide ppp-draft-sheet__check">
        <input type="checkbox" checked={!draft.hasTime} disabled={state.saving || readonlyTime}
          on:change={(event) => controller.setAllDay(event.currentTarget.checked)} />
        <span>{$i18n.t("views.calendar.all-day")}</span>
      </label>
      <div class="ppp-draft-sheet__field">
        <span class="ppp-draft-sheet__caption">{$i18n.t("views.calendar.draft.start")}</span>
        <DateField
          bind:this={startField}
          required
          withTime={draft.hasTime}
          value={draft.start.toDate()}
          disabled={readonlyTime} readOnly={state.saving}
          ariaLabel={$i18n.t("views.calendar.draft.start")}
          on:change={(e) => { const next = at(e.detail); if (next) controller.setStart(next); }}
        />
      </div>

      <div class="ppp-draft-sheet__field">
        <span class="ppp-draft-sheet__caption">{$i18n.t("views.calendar.draft.end")}</span>
        <DateField
          bind:this={endField}
          required
          withTime={draft.hasTime}
          value={draft.end.toDate()}
          disabled={readonlyTime} readOnly={state.saving}
          ariaLabel={$i18n.t("views.calendar.draft.end")}
          on:change={(e) => { const next = at(e.detail); if (next) controller.setEnd(next); }}
        />
      </div>

      {#if canChooseReminder}
        <label class="ppp-draft-sheet__field ppp-draft-sheet__field--wide">
          <span class="ppp-draft-sheet__caption">{$i18n.t("reminders.calendar-default")}</span>
          <select value={String(draft.reminder)} disabled={state.saving} on:change={(event) => {
            const value = event.currentTarget.value;
            const lead = toNumber(value);
            if (value === "view" || value === "off") controller.edit({ reminder: value });
            else if (validReminderMinutes(lead)) controller.edit({ reminder: lead });
          }}>
            <option value="view">
              {$i18n.t("reminders.calendar-use-rule")} · {canChooseReminder && validReminderMinutes(reminderLeadMinutes)
                ? reminderLabel(reminderLeadMinutes) : $i18n.t("reminders.calendar-off")}
            </option>
            <option value="off">{$i18n.t("reminders.calendar-off")}</option>
            {#each reminderLeadTimes as minutes}
              <option value={String(minutes)} disabled={!canChooseReminder}>{reminderLabel(minutes)}</option>
            {/each}
          </select>
          {#if reminderAt !== undefined}
            <span class="ppp-draft-sheet__caption">
              {reminderAt <= Date.now() ? $i18n.t("reminders.draft-reminder-past") :
                $i18n.t("reminders.draft-reminder-preview", { when: new Date(reminderAt).toLocaleString() })}
            </span>
          {/if}
        </label>
      {/if}

    </div>
    <details class="ppp-draft-sheet__details">
      <summary>{$i18n.t("views.calendar.draft.event-options")}</summary>
      <div class="ppp-draft-sheet__fields">
      {#if writable(draft.mapping.status)}
        <div class="ppp-draft-sheet__field ppp-draft-sheet__field--clearable">
          <label class="ppp-draft-sheet__caption" for="{uid}-status">{$i18n.t("views.calendar.draft.status")}</label>
          <ComboField
            id="{uid}-status"
            value={draft.status}
            placeholder={draft.templatePath ? $i18n.t("views.calendar.draft.template-default") : ""}
            options={statusOptions}
            allowCustom
            readOnly={state.saving}
            on:draftChange={(e) => (typedStatus = e.detail)}
            on:commit={(e) => { typedStatus = e.detail.value; controller.edit({ status: typedStatus }); }}
            on:cancel={() => (typedStatus = draft?.status ?? "")}
          />
          <button type="button" class="ppp-draft-sheet__button clickable-icon" disabled={state.saving || (!draft.templatePath && !draft.status && !typedStatus)}
            aria-label={$i18n.t("views.calendar.draft.clear-value", { field: $i18n.t("views.calendar.draft.status") })}
            on:click={() => { typedStatus = ""; controller.edit({ status: "" }); }}><Icon name="eraser" /></button>
        </div>
      {/if}

      {#if writable(draft.mapping.check)}
        <label class="ppp-draft-sheet__field ppp-draft-sheet__check">
          <input
            class="ppp-touch-target"
            type="checkbox"
            checked={draft.done}
            use:reflectMixed={inheritedDone}
            aria-checked={inheritedDone ? "mixed" : draft.done}
            disabled={state.saving}
            on:change={(e) => controller.edit({ done: e.currentTarget.checked })}
          />
          <span>{$i18n.t("views.calendar.draft.done")}</span>
        </label>
      {/if}

      {#if writable(draft.mapping.icon)}
        <div class="ppp-draft-sheet__field ppp-draft-sheet__field--clearable">
          <label class="ppp-draft-sheet__caption" for="{uid}-icon">{$i18n.t("views.calendar.draft.icon")}</label>
          <TextField
            id="{uid}-icon"
            value={draft.icon}
            placeholder={draft.templatePath ? $i18n.t("views.calendar.draft.template-default") : ""}
            inputClass="ppp-draft-sheet__input"
            readOnly={state.saving}
            on:input={(e) => (typedIcon = e.detail)}
            on:commit={onIconCommit}
            on:cancel={() => (typedIcon = draft?.icon ?? "")}
          />
          <button type="button" class="ppp-draft-sheet__button clickable-icon" disabled={state.saving || (!draft.templatePath && !draft.icon && !typedIcon)}
            aria-label={$i18n.t("views.calendar.draft.clear-value", { field: $i18n.t("views.calendar.draft.icon") })}
            on:click={() => { typedIcon = ""; controller.edit({ icon: "" }); }}><Icon name="eraser" /></button>
        </div>
      {/if}

      {#if writable(draft.mapping.color)}
        <div class="ppp-draft-sheet__field ppp-draft-sheet__field--color">
          <span class="ppp-draft-sheet__caption">{$i18n.t("views.calendar.draft.color")}</span>
          <span class="ppp-draft-sheet__color">
            <button type="button" class="ppp-draft-sheet__button ppp-draft-sheet__color-button"
              aria-label={$i18n.t("views.calendar.draft.color")}
              aria-expanded={colorOpen}
              disabled={state.saving}
              on:click={() => (colorOpen = !colorOpen)}>
              <span class="ppp-draft-sheet__swatch" style:background={draft.color || "transparent"} aria-hidden="true"></span>
              <span class="ppp-draft-sheet__color-text">{draft.color || (draft.templatePath && !draft.edited.includes("color") ? $i18n.t("views.calendar.draft.template-default") : "")}</span>
              <Icon name={colorOpen ? "chevron-up" : "chevron-down"} size="sm" />
            </button>
              <button
                type="button"
                class="ppp-draft-sheet__button clickable-icon"
                aria-label={$i18n.t("views.calendar.draft.clear-color")}
                title={$i18n.t("views.calendar.draft.clear-color")}
                disabled={state.saving || (!draft.templatePath && !draft.color)}
                on:click={() => controller.edit({ color: "" })}
              >
                <Icon name="eraser" />
              </button>
          </span>
        </div>
        {#if colorOpen && !state.saving}
          <div class="ppp-draft-sheet__palette">
            <ColorPicker scrollable={false} value={draft.color || "#808080"} on:change={(e) => controller.edit({ color: e.detail })} />
          </div>
        {/if}
      {/if}
    </div>

    <NoteSuggestions entries={suggestions} excluded={draft.skippedPrefill} disabled={state.saving} toggle={controller.toggleSuggestedField} />
    {#if host}
      <CalendarDraftProperties bind:this={customFields} {host} {controller} {fields} {dateFormat} />
    {/if}
    </details>
    {#if draft.templatePath}
      <p class="ppp-draft-sheet__hint">{$i18n.t("views.calendar.draft.template-hint")}</p>
    {/if}
    {#if computed.length}
      <p class="ppp-draft-sheet__hint">{$i18n.t("views.calendar.draft.computed", { fields: computed.join(", ") })}</p>
    {/if}
    </div>
  </div>
  {/key}
{/if}

<style>
  .ppp-draft-sheet {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 0.5em;
    max-block-size: 55%;
    min-block-size: 0;
    min-inline-size: 0;
    inline-size: 100%;
    box-sizing: border-box;
    overflow: hidden;
    container-type: inline-size;
    padding: 0.5em 0.75em calc(0.75em + var(--ppp-calendar-bottom-spacing, var(--view-bottom-spacing, env(safe-area-inset-bottom, 0em))));
    background: var(--background-primary);
    border-top: var(--ppp-border-width) solid var(--background-modifier-border);
    box-shadow: var(--shadow-s);
    /* It rises from the edge it belongs to; the reduced-motion rule over the
       plugin root (tokens.css) takes the movement away. */
    animation: ppp-draft-sheet-in var(--ppp-duration-normal, 200ms) cubic-bezier(0.23, 1, 0.32, 1);
  }
  .ppp-draft-sheet--embedded { padding-bottom: 0.75em; }
  .ppp-draft-sheet__resize {
    align-self: center;
    inline-size: min(100%, 12em);
    block-size: 1em;
    margin-block: -0.25em 0;
    cursor: ns-resize;
    touch-action: none;
    display: grid;
    place-items: center;
    border-radius: 999em;
    outline-offset: 0.125rem;
  }
  .ppp-draft-sheet__resize::before {
    content: "";
    inline-size: 2.5em;
    block-size: 0.25em;
    border-radius: 999em;
    background: var(--text-faint);
    opacity: 0.7;
  }
  .ppp-draft-sheet__resize:hover::before,
  .ppp-draft-sheet__resize:focus-visible::before {
    background: var(--interactive-accent);
    opacity: 1;
  }
  @media (max-width: 48rem), (pointer: coarse) {
    .ppp-draft-sheet__resize {
      block-size: var(--ppp-touch-target-min, 2.75rem);
    }
  }
  @keyframes ppp-draft-sheet-in {
    from {
      opacity: 0;
      transform: translateY(0.75em);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .ppp-draft-sheet {
      animation: none;
    }
  }
  .ppp-draft-sheet__bar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.5em;
  }
  .ppp-draft-sheet__body {
    min-block-size: 0;
    min-inline-size: 0;
    overflow: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 0.5em;
  }
  .ppp-draft-sheet__title {
    flex: 1 1 auto;
    min-width: 0;
    font-weight: var(--font-semibold, 600);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ppp-draft-sheet__button {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-inline-size: var(--ppp-touch-target, 2.75em);
    min-block-size: var(--ppp-touch-target, 2.75em);
    transition: transform 120ms ease-out;
  }
  .ppp-draft-sheet__button:active:not(:disabled) {
    transform: scale(0.96);
  }
  .ppp-draft-sheet__button:focus-visible {
    outline: var(--ppp-border-width-thick, 0.125em) solid var(--interactive-accent);
    outline-offset: 0.125em;
  }
  .ppp-draft-sheet__fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 12em), 1fr));
    gap: 0.5em 0.75em;
  }
  .ppp-draft-sheet__details > summary {
    cursor: pointer;
    padding-block: 0.5em;
    color: var(--text-normal);
    min-block-size: var(--ppp-touch-target-min);
    align-content: center;
  }
  .ppp-draft-sheet__field {
    display: flex;
    flex-direction: column;
    gap: 0.25em;
    min-width: 0;
  }
  .ppp-draft-sheet__field--wide {
    grid-column: 1 / -1;
  }
  .ppp-draft-sheet__field--clearable {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: end;
  }
  .ppp-draft-sheet__field--clearable > .ppp-draft-sheet__caption { grid-column: 1 / -1; }
  @container (min-width: 48em) {
    .ppp-draft-sheet__fields { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .ppp-draft-sheet__field--wide { grid-column: span 2; }
  }
  .ppp-draft-sheet__caption {
    font-size: var(--font-ui-smaller);
    color: var(--text-muted);
  }
  .ppp-draft-sheet :global(.ppp-draft-sheet__input) {
    inline-size: 100%;
  }
  .ppp-draft-sheet__check {
    flex-direction: row;
    align-items: center;
    gap: 0.5em;
  }
  .ppp-draft-sheet__color {
    display: flex;
    align-items: center;
    gap: 0.5em;
  }
  .ppp-draft-sheet__color-button {
    flex: 1 1 auto;
    min-inline-size: 0;
    justify-content: space-between;
    gap: 0.5em;
  }
  .ppp-draft-sheet__color-text {
    flex: 1 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: start;
  }
  .ppp-draft-sheet__swatch {
    flex: none;
    inline-size: 1.25em;
    block-size: 1.25em;
    border-radius: 50%;
    border: var(--ppp-border-width) solid var(--background-modifier-border);
    background-image: repeating-conic-gradient(var(--background-modifier-border) 0% 25%, transparent 0% 50%);
    background-size: 0.5em 0.5em;
  }
  .ppp-draft-sheet__palette {
    grid-column: 1 / -1;
    min-inline-size: 0;
    border: var(--ppp-border-width) solid var(--background-modifier-border);
    border-radius: var(--radius-m);
    background: var(--background-secondary);
  }
  .ppp-draft-sheet__label {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ppp-draft-sheet__confirm {
    max-inline-size: 56%;
    gap: 0.375em;
    padding-inline: 0.625em;
  }
  .ppp-draft-sheet--palette { max-block-size: 78%; }
  @container (min-width: 48em) {
    .ppp-draft-sheet__confirm { gap: 0.5em; padding-inline: 1em; }
    .ppp-draft-sheet__palette { max-inline-size: 40em; }
  }
  .ppp-draft-sheet__problem,
  .ppp-draft-sheet__error {
    margin: 0;
    color: var(--text-error);
    font-size: var(--font-ui-small);
    text-wrap: pretty;
  }
  .ppp-draft-sheet__hint {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--font-ui-smaller);
    text-wrap: pretty;
  }
</style>
