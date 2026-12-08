<!--
  AgendaSidebar.svelte v10.0.0 - Agenda 2.0 with Custom Mode
  
  UNIFIED Agenda panel for viewing ALL notes by categories.
  Same functionality on PC and Mobile.
  
  MODES:
  - Standard Mode: categorized view (overdue, today, upcoming, etc.)
  - Custom Mode: user-defined filtered lists
  
  KEY FEATURE: Date selector in header - defaults to today, 
  but user can pick any date to view agenda relative to that date.
-->
<script lang="ts">
  import { loadAppLocal, saveAppLocal } from "src/lib/appStorage";
  import { compactAgenda, compactAgendaTarget } from "src/lib/reminders/compactAgenda";
  import dayjs from 'dayjs';
  import { onMount, onDestroy, createEventDispatcher } from 'svelte';
  import { dragHandleZone, SHADOW_PLACEHOLDER_ITEM_ID } from 'svelte-dnd-action';
  import { Icon } from 'obsidian-svelte';
  import { portal } from "src/ui/portal";
  import { toRem } from "src/ui/utils/cssLength";
  import { i18n } from '../../../../../lib/stores/i18n';
  import type { DataRecord, DataField } from '../../../../../lib/dataframe/dataframe';
  import type { ProjectDefinition } from '../../../../../settings/settings';
  import type { AgendaCustomList } from '../../../../../settings/v3/settings';
  import { formatDateForDisplay } from '../../../../../lib/helpers';
  import { extractTimeWithPriority } from '../../../Calendar/calendar';
  import { calendarRecordDates, type CalendarDateMapping } from '../../calendarRecordDates';
  import { isMobileDevice } from '../../../../../lib/stores/ui';
  import AgendaCustomListComponent from '../../agenda/AgendaCustomList.svelte';
  import AgendaListName from '../../agenda/AgendaListName.svelte';
  import { newAgendaList } from '../../agenda/newAgendaList';
  import AgendaListEditor from '../../agenda/AgendaListEditor.svelte';
  import AgendaReminderButton from "../../agenda/AgendaReminderButton.svelte";
  import { applyDragFeedback } from '../../agenda/TouchDndCoordinator';
  import { pauseGestures, resumeGestures } from '../../gestures/GestureCoordinator';
  import { fitAgendaOverlay } from '../../agenda/fitAgendaOverlay';
  
  const dispatch = createEventDispatcher();
  
  // PROPS
  export let project: ProjectDefinition;
  export let records: DataRecord[] = [];
  export let fields: DataField[] = [];  // New: fields for custom mode
  export let currentDate: dayjs.Dayjs = dayjs();
  export let titleField: string | undefined = undefined;
  export let dateField: string | undefined = undefined;
  export let endDateField: string | undefined = undefined;
  export let dateMapping: CalendarDateMapping | undefined = undefined;
  export let timeField: string | undefined = undefined;
  export let endTimeField: string | undefined = undefined;
  export let colorField: string | undefined = undefined;
  export let checkField: string | undefined = undefined;
  export let timezone: string = 'local';
  export let onRecordClick: ((id: string, event?: MouseEvent) => void) | undefined = undefined;
  export let onRecordReminder: ((id: string) => void) | undefined = undefined;
  export let onCreateRecord: ((date: dayjs.Dayjs) => void) | undefined = undefined;
  export let visible: boolean = true;  // New: controls visibility on mobile
  export let collapsed: boolean = false;  // Desktop: collapsed sidebar
  export let width: number = 300;
  export let onWidthChange: ((w: number) => void) | undefined = undefined;
  
  const MIN_WIDTH = 240;
  const MAX_WIDTH = 400;
  
  // STATE - use global mobile detection
  $: isMobile = $isMobileDevice;
  
  // Agenda Mode Detection — default to custom mode
  $: agendaMode = project.agenda?.mode ?? 'custom';
  $: customLists = [...(project.agenda?.custom?.lists ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  
  let selectedDate: dayjs.Dayjs = currentDate;
  let showDatePicker = false;
  let pickerMonth: dayjs.Dayjs = currentDate.startOf('month');

  // Sync selectedDate when calendar navigates (currentDate prop changes).
  // Track previous prop value to avoid resetting user's manual selection.
  let prevCurrentDate: dayjs.Dayjs = currentDate;
  $: if (!currentDate.isSame(prevCurrentDate, 'day')) {
    prevCurrentDate = currentDate;
    selectedDate = currentDate;
    pickerMonth = currentDate.startOf('month');
  }
  let isResizing = false;
  let resizeStartX = 0;
  let resizeStartWidth = 0;
  
  // Custom Mode State
  let showListEditor = false;
  let editingList: AgendaCustomList | null = null;
  // w4-input2: a list is named where it lives — a row at the end of the lists
  // (new) or its own header (rename) — not in a separate window.
  let drafting = false;
  let renamingListId: string | null = null;
  let editorName = '';
  
  // Local collapse state for custom lists (NOT persisted to project settings)
  let collapsedCustomLists: Set<string> = new Set();
  
  let collapsedCategories: Record<AgendaCategory, boolean> = {
    'overdue': false, 'allday': false, 'today': false,
    'multiday': false, 'upcoming': true, 'undated': true,
  };
  
  // TYPES
  type AgendaCategory = 'overdue' | 'allday' | 'today' | 'multiday' | 'upcoming' | 'undated';
  
  interface AgendaEvent {
    id: string;
    title: string;
    time: string;
    timeMinutes: number;
    color: string | undefined;
    category: AgendaCategory;
    date: dayjs.Dayjs | null;
    day: string | undefined;
    dateStr: string | undefined;
    isMultiDay: boolean;
    isAllDay: boolean;
    spanInfo: string | undefined;
  }
  
  const CATEGORY_ORDER: AgendaCategory[] = ['overdue', 'today', 'allday', 'multiday', 'upcoming', 'undated'];
  
  // Lucide icon names for categories (consistent with plugin style)
  const CATEGORY_ICONS: Record<AgendaCategory, string> = {
    'overdue': 'alert-circle',
    'today': 'clock',
    'allday': 'sun',
    'multiday': 'calendar-range',
    'upcoming': 'calendar-clock',
    'undated': 'inbox',
  };
  
  // I18N - Use translation store
  const agendaT = (key: string) => $i18n.t(`views.calendar.agenda.${key}`);
  
  $: labels = {
    title: agendaT('title'),
    overdue: agendaT('overdue').replace(/^[^\s]+\s/, ''), // Remove emoji prefix
    today: agendaT('today').replace(/^[^\s]+\s/, ''),
    allday: agendaT('all-day').replace(/^[^\s]+\s/, ''),
    multiday: agendaT('multiday').replace(/^[^\s]+\s/, ''),
    upcoming: agendaT('upcoming').replace(/^[^\s]+\s/, ''),
    undated: agendaT('undated').replace(/^[^\s]+\s/, ''),
    empty: agendaT('empty'),
    allDayTime: agendaT('all-day-time'),
    todayBtn: agendaT('today-btn'),
    addNote: agendaT('add-note'),
    expand: agendaT('expand'),
    collapse: agendaT('collapse'),
  };
  
  // LIFECYCLE
  onMount(() => {
    loadState();
    activeDocument.addEventListener('click', handleOutsideClick);
  });
  
  onDestroy(() => {
    activeDocument.removeEventListener('click', handleOutsideClick);
    if (reorderTimeout) clearTimeout(reorderTimeout);
  });
  
  function handleOutsideClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (showDatePicker && !target.closest('.date-picker-container')) {
      showDatePicker = false;
    }
  }
  
  // PERSISTENCE
  const STORAGE_KEY = 'obs-projects-agenda-state';
  
  function loadState() {
    try {
      const data = loadAppLocal(STORAGE_KEY);
      if (data) {
        const parsed = JSON.parse(data);
        if (parsed.collapsed) {
          collapsedCategories = { ...collapsedCategories, ...parsed.collapsed };
        }
        if (Array.isArray(parsed.collapsedCustom)) {
          collapsedCustomLists = new Set(parsed.collapsedCustom);
        }
      }
    } catch { /* ignore */ }
  }
  
  function saveState() {
    try {
      saveAppLocal(STORAGE_KEY, JSON.stringify({ collapsed: collapsedCategories, collapsedCustom: [...collapsedCustomLists] }));
    } catch { /* ignore */ }
  }
  
  // DATE PICKER
  function toggleDatePicker(e: MouseEvent) {
    e.stopPropagation();
    showDatePicker = !showDatePicker;
    if (showDatePicker) {
      pickerMonth = selectedDate.startOf('month');
    }
  }
  
  function closePicker() {
    showDatePicker = false;
  }
  
  function goToday() {
    selectedDate = dayjs();
    pickerMonth = selectedDate.startOf('month');
    showDatePicker = false;
    dispatch('dateChange', selectedDate);
  }
  
  function selectDate(date: dayjs.Dayjs) {
    selectedDate = date;
    showDatePicker = false;
    dispatch('dateChange', selectedDate);
  }
  
  function prevMonth() {
    pickerMonth = pickerMonth.subtract(1, 'month');
  }
  
  function nextMonth() {
    pickerMonth = pickerMonth.add(1, 'month');
  }
  
  $: pickerDays = (() => {
    const start = pickerMonth.startOf('month').startOf('week');
    const days: dayjs.Dayjs[] = [];
    for (let i = 0; i < 42; i++) {
      days.push(start.add(i, 'day'));
    }
    return days;
  })();
  
  $: weekDays = (() => {
    // Generate localized 2-letter weekday names, Monday first (ISO)
    return Array.from({length: 7}, (_, i) => dayjs().isoWeekday(i + 1).format('dd'));
  })();
  
  // RESIZE
  function startResize(e: MouseEvent) {
    if (isMobile) return;
    e.preventDefault();
    isResizing = true;
    resizeStartX = e.clientX;
    resizeStartWidth = width;
    activeDocument.addEventListener('mousemove', doResize);
    activeDocument.addEventListener('mouseup', endResize);
    activeDocument.body.classList.add('obsidian-projects-col-resizing');
  }
  
  function doResize(e: MouseEvent) {
    if (!isResizing) return;
    const delta = resizeStartX - e.clientX;
    width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, resizeStartWidth + delta));
    onWidthChange?.(width);
  }
  
  function endResize() {
    isResizing = false;
    activeDocument.removeEventListener('mousemove', doResize);
    activeDocument.removeEventListener('mouseup', endResize);
    activeDocument.body.classList.remove('obsidian-projects-col-resizing');
  }
  
  // DATA PROCESSING
  interface AgendaFields {
    dates: CalendarDateMapping;
    preferredDate: string | undefined;
    endTime: string | undefined;
    title: string | undefined;
    time: string | undefined;
    color: string | undefined;
    check: string | undefined;
  }
  
  function categorize(
    date: dayjs.Dayjs | null,
    endDate: dayjs.Dayjs | null,
    isAllDay: boolean,
    baseDate: dayjs.Dayjs,
    isCompleted: boolean = false
  ): AgendaCategory {
    if (!date) return 'undated';
    
    const base = baseDate.startOf('day');
    const eventDay = date.startOf('day');
    
    // Multi-day check
    if (endDate) {
      const endDay = endDate.startOf('day');
      if (!eventDay.isSame(endDay, 'day')) {
        // Event spans multiple days
        if (!base.isBefore(eventDay) && !base.isAfter(endDay)) {
          return 'multiday';
        }
      }
    }
    
    // Before base = overdue (BUT NOT if completed!)
    if (eventDay.isBefore(base)) {
      // Если задача выполнена, не считаем её просроченной - помещаем в upcoming (прошлые)
      return isCompleted ? 'upcoming' : 'overdue';
    }
    
    // On base date
    if (eventDay.isSame(base, 'day')) {
      return isAllDay ? 'allday' : 'today';
    }
    
    // Future
    return 'upcoming';
  }
  
  /**
   * Strip wikilink syntax from a string:
   *   [[path|display]] → display
   *   [[path]]         → basename of path (without .md)
   */
  function stripWikilinks(text: string): string {
    return text.replace(/\[\[([^\]]+)\]\]/g, (_match, inner: string) => {
      const pipeIdx = inner.indexOf('|');
      if (pipeIdx !== -1) return inner.slice(pipeIdx + 1).trim();
      const parts = inner.split(/[\\/]/);
      const last = parts[parts.length - 1] ?? inner;
      return last.replace(/\.md$/i, '').trim();
    });
  }

  function buildAgenda(recs: DataRecord[], baseDate: dayjs.Dayjs, writeFormat: string | undefined, mapping: AgendaFields, allDayTime: string): AgendaEvent[] {
    const result: AgendaEvent[] = [];
    
    for (const record of recs) {
      const rawTitle = mapping.title && record.values[mapping.title]
        ? String(record.values[mapping.title])
        : record.id.split('/').pop()?.replace('.md', '') ?? record.id;
      const title = stripWikilinks(rawTitle);
      
      const { startDate, endDate } = calendarRecordDates(record, mapping.dates, writeFormat, mapping.preferredDate);
      const date = startDate ?? endDate;
      
      // Check if task is completed
      const isCompleted = mapping.check
        ? record.values[mapping.check] === true
        : false;
      
      let timeMinutes = -1;
      let timeDisplay = allDayTime;
      let isAllDay = true;
      
      if (date) {
        const extracted = extractTimeWithPriority(record, (!startDate && mapping.endTime) || mapping.time);
        if (extracted) {
          const parts = extracted.split(':').map(Number);
          const h = parts[0];
          const m = parts[1];
          if (h !== undefined && m !== undefined) {
            timeMinutes = h * 60 + m;
            timeDisplay = extracted;
            isAllDay = false;
          }
        }
      }
      
      const category = categorize(date, endDate, isAllDay, baseDate, isCompleted);
      const color = mapping.color ? record.values[mapping.color] as string : undefined;
      
      let spanInfo: string | undefined;
      let dateStr: string | undefined;
      
      if (date && endDate && !date.isSame(endDate, 'day')) {
        const startFormatted = formatDateForDisplay(date, project) ?? date.format('D MMM');
        const endFormatted = formatDateForDisplay(endDate, project) ?? endDate.format('D MMM');
        spanInfo = `${startFormatted} – ${endFormatted}`;
      }
      
      // Show date for overdue/upcoming (not for today/allday)
      if (date && category !== 'today' && category !== 'allday') {
        dateStr = formatDateForDisplay(date, project) ?? date.format('D MMM');
      }
      
      result.push({
        id: record.id,
        title,
        time: timeDisplay,
        timeMinutes,
        color,
        category,
        date,
        day: date?.format('YYYY-MM-DD'),
        dateStr,
        isMultiDay: !!(endDate && date && !date.isSame(endDate, 'day')),
        isAllDay,
        spanInfo,
      });
    }
    
    // Sort by category order, then date, then time
    return result.sort((a, b) => {
      const catA = CATEGORY_ORDER.indexOf(a.category);
      const catB = CATEGORY_ORDER.indexOf(b.category);
      if (catA !== catB) return catA - catB;
      
      if (a.date && b.date) {
        const diff = a.date.valueOf() - b.date.valueOf();
        if (diff !== 0) return diff;
      }
      if (a.date && !b.date) return -1;
      if (!a.date && b.date) return 1;
      
      return a.timeMinutes - b.timeMinutes;
    });
  }
  
  $: agendaDates = dateMapping ?? { startDateField: dateField, endDateField, timezone };
  $: agenda = buildAgenda(records, selectedDate, project.dateFormat?.writeFormat,
    { dates: agendaDates, preferredDate: dateField, title: titleField, time: timeField, endTime: endTimeField, color: colorField, check: checkField }, labels.allDayTime);
  // Custom lists are local views of the selected day, not independent vault
  // queries. Reuse the calendar's parsing/timezone and multi-day classification
  // before the list applies its own conditions (date AND list conditions).
  $: dayRecordIds = new Set(agenda
    .filter(event => event.category === 'today' || event.category === 'allday' || event.category === 'multiday')
    .map(event => event.id));
  $: customRecords = records.filter(record => dayRecordIds.has(record.id));
  
  $: grouped = CATEGORY_ORDER.reduce((acc, cat) => {
    acc[cat] = agenda.filter(e => e.category === cat);
    return acc;
  }, {} as Record<AgendaCategory, AgendaEvent[]>);
  $: agendaSnapshot = compactAgenda(project.id, selectedDate.format('YYYY-MM-DD'), grouped, Date.now());
  
  // Show ALL categories - empty ones displayed as collapsed
  $: activeCategories = CATEGORY_ORDER;
  
  // Auto-collapse empty categories
  $: {
    CATEGORY_ORDER.forEach(cat => {
      if (grouped[cat].length === 0 && !collapsedCategories[cat]) {
        collapsedCategories[cat] = true;
      }
    });
  }
  
  $: stats = {
    total: agenda.length,
    overdue: grouped.overdue.length,
    today: grouped.today.length + grouped.allday.length,
    undated: grouped.undated.length,
  };
  
  // HANDLERS
  function toggleCategory(cat: AgendaCategory) {
    collapsedCategories[cat] = !collapsedCategories[cat];
    collapsedCategories = collapsedCategories;
    saveState();
  }
  
  // B10: the event goes up with the id, so Shift (window) and Ctrl/Meta (tab)
  // reach the view's one activation rule; a plain click opens the peek.
  function handleClick(event: MouseEvent, id: string) {
    onRecordClick?.(id, event);
  }
  
  function handleAdd() {
    onCreateRecord?.(selectedDate);
  }
  
  // CUSTOM MODE HANDLERS
  function handleAddList() {
    renamingListId = null;
    drafting = true;
  }

  function handleCreateList(name: string) {
    drafting = false;
    dispatch('saveList', { list: newAgendaList(name, customLists.length) });
  }

  /** The draft row's gear: the full editor, starting from the typed name. */
  function handleDraftSettings(name: string) {
    drafting = false;
    editingList = null;
    editorName = name;
    showListEditor = true;
  }

  function handleRenameList(list: AgendaCustomList, name: string) {
    renamingListId = null;
    if (name !== list.name) dispatch('saveList', { list: { ...list, name } });
  }
  
  function handleEditList(list: AgendaCustomList) {
    editingList = list;
    editorName = '';
    showListEditor = true;
  }
  
  function handleDeleteList(listId: string) {
    dispatch('deleteList', { listId });
  }
  
  function handleToggleList(listId: string) {
    // Toggle locally — no settings.updateProject() to avoid full re-render
    if (collapsedCustomLists.has(listId)) {
      collapsedCustomLists.delete(listId);
    } else {
      collapsedCustomLists.add(listId);
    }
    collapsedCustomLists = collapsedCustomLists; // trigger Svelte reactivity
    saveState();
  }
  
  function handleSaveList(event: CustomEvent<AgendaCustomList>) {
    dispatch('saveList', { list: event.detail });
    showListEditor = false;
    editingList = null;
  }
  
  // ── Portal overlay to document.body + position to .calendar-zoom-container ──
  // The overlay MUST escape .agenda's overflow:hidden + position:relative stacking
  // context. The only reliable cross-browser way is to physically move the DOM node
  // out of .agenda into document.body (portal pattern), then position:fixed with
  // exact bounds read from .calendar-zoom-container. This ensures:
  // 1. Overlay is never clipped by .agenda overflow:hidden
  // 2. Overlay covers the entire content area (calendar + sidebar)
  // 3. Overlay starts BELOW navigation tabs (tabs are outside .calendar-zoom-container)
  // 4. Overlay click-to-dismiss works across the full area
  function portalOverlay(node: HTMLElement) {
    // w4-input2: on a phone the calendar is a strip of the screen; the editor
    // takes the whole visible screen, as its mobile styles say.
    const container = isMobile ? null : node.parentElement?.closest('.calendar-zoom-container') as HTMLElement | null;

    // #192: the move itself goes through the shared primitive; the bounds
    // tracking below stays here, because it is this component's geometry and
    // not something a portal should know about.
    const moved = portal(node, { to: "document-body" });

    // Position and the whole-viewport fallback are classes (catalogue C6,
    // Codex review of 125c617); only the container's measured bounds are inline.
    node.classList.add('obsidian-projects-agenda-overlay');
    node.classList.toggle('obsidian-projects-agenda-overlay--viewport', !container);
    const fitted = fitAgendaOverlay(node, container);

    return {
      destroy() {
        fitted.destroy();
        // #192: the restore branch that used to live here was dead code, and
        // that is measured rather than argued -- `A192_portalContract.test.ts`
        // shows Svelte 3.59.2 detaching the element BEFORE running an action's
        // destroy, so `node.parentElement === doc.body` could never hold. The
        // comment it carried ("Svelte expects the node to be in its original
        // parent for cleanup") described a requirement the framework does not
        // have.
        moved.destroy();
      }
    };
  }

  // BUG-6.1 fix: Pause gesture recognition while list editor is open.
  // touchend on filter inputs can be misread as swipe by GestureCoordinator,
  // causing navigation away from the current date.
  $: if (showListEditor) { pauseGestures(); }
  $: if (!showListEditor) { resumeGestures(); }

  function handleCancelListEditor() {
    showListEditor = false;
    editingList = null;
  }
  
  // ── Drag-and-Drop for custom lists ──
  const flipDurationMs = 150;
  let dndLists: AgendaCustomList[] = [];
  let isDndDragging = false; // Guards against settings-reload resetting list during drag
  let reorderTimeout: ReturnType<typeof setTimeout> | null = null;
  // Expanded lists saved before DnD starts — restored after drop
  let preDndExpandedIds: Set<string> | null = null;

  // Only sync from customLists when not actively dragging.
  // Without this guard, the settings callback fired by handleDndFinalize resets dndLists
  // to the OLD order mid-animation, causing a visible flash and losing the new position.
  $: if (!isDndDragging) {
    dndLists = [...customLists];
  }

  function handleDndConsider(e: CustomEvent<DndEvent<AgendaCustomList>>) {
    // On first consider (drag start), save which lists are expanded and collapse all.
    // Expanded lists with many items cause wild layout jumps during reorder.
    if (!isDndDragging) {
      preDndExpandedIds = new Set(
        dndLists.filter(l => !collapsedCustomLists.has(l.id)).map(l => l.id)
      );
      // Collapse everything
      for (const l of dndLists) collapsedCustomLists.add(l.id);
      collapsedCustomLists = collapsedCustomLists;
    }
    isDndDragging = true;
    dndLists = e.detail.items;
  }

  function handleDndFinalize(e: CustomEvent<DndEvent<AgendaCustomList>>) {
    dndLists = e.detail.items;
    // Debounce the settings persist so the drop animation (flipDurationMs = 200ms)
    // completes BEFORE the settings change causes the parent to re-render.
    // isDndDragging stays true until persist fires, preventing the sync block from
    // reverting to the old order.
    if (reorderTimeout) clearTimeout(reorderTimeout);
    reorderTimeout = setTimeout(() => {
      reorderTimeout = null;
      isDndDragging = false; // Release guard BEFORE dispatch so re-sync uses new order
      // Restore pre-DnD expanded states
      if (preDndExpandedIds) {
        for (const id of preDndExpandedIds) collapsedCustomLists.delete(id);
        collapsedCustomLists = collapsedCustomLists;
        preDndExpandedIds = null;
      }
      // Filter out svelte-dnd-action shadow placeholder (should not be present in finalize)
      const reordered = dndLists
        .filter(l => l.id !== SHADOW_PLACEHOLDER_ITEM_ID)
        .map((list, idx) => ({ ...list, order: idx }));
      dispatch('reorderLists', { lists: reordered });
    }, 200);
  }

  /**
   * Move a custom list up or down by 1 position (mobile reorder alternative to DnD)
   */
  function handleMoveList(listId: string, direction: 'up' | 'down') {
    const idx = dndLists.findIndex(l => l.id === listId);
    if (idx === -1) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= dndLists.length) return;
    // Swap positions
    const copy = [...dndLists];
    const temp = copy[idx]!;
    copy[idx] = copy[targetIdx]!;
    copy[targetIdx] = temp;
    dndLists = copy;
    // Debounce settings persist to match DnD behavior —
    // prevents rapid-fire cascades on repeated taps.
    isDndDragging = true;
    if (reorderTimeout) clearTimeout(reorderTimeout);
    reorderTimeout = setTimeout(() => {
      reorderTimeout = null;
      isDndDragging = false;
      const reordered = dndLists.map((list, i) => ({ ...list, order: i }));
      dispatch('reorderLists', { lists: reordered });
    }, 200);
  }
  
  $: dateDisplay = (() => {
    const today = (timezone !== "local" ? dayjs().tz(timezone) : dayjs()).startOf('day');
    const sel = selectedDate.startOf('day');
    
    if (sel.isSame(today, 'day')) return $i18n.t('views.calendar.agenda.today-btn');
    if (sel.isSame(today.subtract(1, 'day'), 'day')) return $i18n.t('common.yesterday');
    if (sel.isSame(today.add(1, 'day'), 'day')) return $i18n.t('common.tomorrow');
    
    return formatDateForDisplay(selectedDate, project) ?? selectedDate.format('D MMMM YYYY');
  })();
</script>

{#if isMobile && visible}
  <!-- Mobile scrim: the drawer is secondary content, so tapping the uncovered grid dismisses it.
       Reuses the same `toggle` event; CalendarView persists agendaOpen=false. -->
  <!-- svelte-ignore a11y-click-events-have-key-events -->
  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <div class="agenda-scrim" on:click={() => dispatch('toggle')}></div>
{/if}

<aside
  class="agenda"
  class:collapsed
  class:mobile={isMobile}
  class:hidden={isMobile && !visible}
  class:resizing={isResizing}
  style:--w="{isMobile ? '100%' : toRem(width)}"
>
  {#if !collapsed && !isMobile}
    <div class="resize-handle" on:mousedown={startResize} role="separator" />
  {/if}
  
  <header class="header">
    {#if !isMobile}
      <!-- Desktop handle: collapsing keeps the panel as a strip, so it can always be reopened -->
      <button
        class="collapse-handle"
        type="button"
        aria-expanded={!collapsed}
        aria-label={collapsed ? labels.expand : labels.collapse}
        title={collapsed ? labels.expand : labels.collapse}
        on:click={() => dispatch('toggle')}
      >
        <Icon name={collapsed ? 'chevron-left' : 'chevron-right'} size="sm" />
      </button>
    {/if}
    {#if !collapsed}
      <div class="date-picker-container">
        <button class="date-btn" type="button" title={dateDisplay} on:click={toggleDatePicker}>
          <span class="date-icon"><Icon name="calendar" size="sm" /></span>
          <span class="date-text">{dateDisplay}</span>
          <span class="date-arrow"><Icon name={showDatePicker ? 'chevron-up' : 'chevron-down'} size="xs" /></span>
        </button>
        
        {#if showDatePicker}
          <!-- svelte-ignore a11y-click-events-have-key-events -->
          <!-- svelte-ignore a11y-no-static-element-interactions -->
          <div class="picker-overlay" on:click={closePicker}></div>
          <div class="date-picker" on:click|stopPropagation on:keydown|stopPropagation role="dialog">
            <div class="picker-header">
              <button class="picker-nav" on:click={prevMonth}><Icon name="chevron-left" size="sm" /></button>
              <span class="picker-month">{pickerMonth.format('MMMM YYYY')}</span>
              <button class="picker-nav" on:click={nextMonth}><Icon name="chevron-right" size="sm" /></button>
            </div>
            
            <div class="picker-weekdays">
              {#each weekDays as day}
                <span class="weekday">{day}</span>
              {/each}
            </div>
            
            <div class="picker-days">
              {#each pickerDays as day}
                {@const isToday = day.isSame(timezone !== "local" ? dayjs().tz(timezone) : dayjs(), 'day')}
                {@const isSelected = day.isSame(selectedDate, 'day')}
                {@const isOtherMonth = !day.isSame(pickerMonth, 'month')}
                <button 
                  class="picker-day"
                  class:today={isToday}
                  class:selected={isSelected}
                  class:other-month={isOtherMonth}
                  on:click={() => selectDate(day)}
                >
                  {day.date()}
                </button>
              {/each}
            </div>
            
            <button class="today-btn" on:click={goToday}>
              {labels.todayBtn}
            </button>
          </div>
        {/if}
      </div>
      
      <div class="stats">
        {#if stats.overdue > 0}
          <span class="stat stat-overdue" title={labels.overdue}>{stats.overdue}</span>
        {/if}
        <span class="stat stat-total" title={$i18n.t('common.total')}>{stats.total}</span>
      </div>
      
      {#if onCreateRecord}
        <button class="ppp-agenda-add-record" type="button" aria-label={labels.addNote} on:click={handleAdd} title={labels.addNote}>
          <Icon name="plus" size="md" />
        </button>
      {/if}
    {/if}
  </header>
  
  {#if !collapsed}
    <div class="content">
      <details class="compact-agenda">
        <summary>{$i18n.t("reminders.compact-agenda")}</summary>
        {#each agendaSnapshot.entries as entry (entry.id)}
          <div class="agenda-event-row compact-event">
            <button class="event" type="button" on:click={(event) => {
              const id = compactAgendaTarget(agendaSnapshot, project.id, entry);
              if (id) handleClick(event, id);
            }}>
              {#if entry.dateStr}<span class="ev-date">{entry.dateStr}</span>{/if}
              <span class="ev-time">{entry.time}</span>
              <span class="ev-title">{entry.title}</span>
            </button>
            {#if onRecordReminder}
              <AgendaReminderButton onActivate={() => {
                const id = compactAgendaTarget(agendaSnapshot, project.id, entry);
                if (id) onRecordReminder?.(id);
              }} />
            {/if}
          </div>
        {:else}
          <p>{labels.empty}</p>
        {/each}
      </details>
      {#if agendaMode === 'custom'}
        <!-- CUSTOM MODE -->
        <button class="custom-add-btn" on:click={handleAddList}>
          <Icon name="plus" size="sm" />
          <span>{$i18n.t('views.calendar.agenda.custom.add-list')}</span>
        </button>
        {#if dndLists.length > 0}
          <div class="custom-lists"
            use:dragHandleZone={{
              items: dndLists,
              flipDurationMs,
              type: 'agenda-lists',
              dropTargetStyle: { outline: 'none' },
              transformDraggedElement: (el) => {
                applyDragFeedback(el);
              }
            }}
            on:consider={handleDndConsider}
            on:finalize={handleDndFinalize}
          >
            {#each dndLists as list (list.id)}
              {#if list.id !== SHADOW_PLACEHOLDER_ITEM_ID}
                <AgendaCustomListComponent
                  {fields}
                  {list}
                  collapsed={collapsedCustomLists.has(list.id)}
                  records={customRecords}
                  {titleField}
                  {onRecordClick}
                  {onRecordReminder}
                  {selectedDate}
                  isFirst={dndLists.indexOf(list) === 0}
                  isLast={dndLists.indexOf(list) === dndLists.length - 1}
                  renaming={renamingListId === list.id}
                  takenNames={customLists.filter(l => l.id !== list.id).map(l => l.name)}
                  on:renameStart={() => { drafting = false; renamingListId = list.id; }}
                  on:renameEnd={() => renamingListId = null}
                  on:rename={(e) => handleRenameList(list, e.detail)}
                  on:edit={() => handleEditList(list)}
                  on:delete={() => handleDeleteList(list.id)}
                  on:toggle={() => handleToggleList(list.id)}
                  on:moveUp={() => handleMoveList(list.id, 'up')}
                  on:moveDown={() => handleMoveList(list.id, 'down')}
                />
              {:else}
                <!-- svelte-dnd-action shadow placeholder — render lightweight div instead of
                     full AgendaCustomListComponent to prevent expensive re-mount on every
                     pointermove during drag, which caused blinks and crashes -->
                <div class="dnd-shadow-placeholder" aria-hidden="true"></div>
              {/if}
            {/each}
          </div>
        {:else if !drafting}
          <div class="custom-lists">
            <div class="custom-empty">
              <p>{$i18n.t('views.calendar.agenda.custom.no-lists')}</p>
              <button class="custom-add-empty" on:click={handleAddList}>
                <Icon name="plus" size="sm" />
                <span>{$i18n.t('views.calendar.agenda.custom.create-list')}</span>
              </button>
            </div>
          </div>
        {/if}
        
        {#if drafting}
          <div class="custom-list-draft">
            <AgendaListName
              takenNames={customLists.map(l => l.name)}
              withSettings
              on:save={(e) => handleCreateList(e.detail)}
              on:settings={(e) => handleDraftSettings(e.detail)}
              on:cancel={() => drafting = false}
            />
          </div>
        {/if}

        {#if showListEditor}
          <!-- svelte-ignore a11y-click-events-have-key-events -->
          <div class="ppp-list-editor-overlay" use:portalOverlay on:click|self={handleCancelListEditor}>
            <div class="ppp-list-editor-modal">
              <AgendaListEditor
                list={editingList}
                {fields}
                {records}
                previewRecords={customRecords}
                referenceDate={selectedDate}
                existingLists={customLists}
                initialName={editorName}
                on:save={handleSaveList}
                on:cancel={handleCancelListEditor}
              />
            </div>
          </div>
        {/if}
      {:else}
        <!-- STANDARD MODE -->
        <div class="categories">
          {#each activeCategories as cat (cat)}
            {@const events = grouped[cat]}
            {@const isCollapsed = collapsedCategories[cat]}
            {@const isEmpty = events.length === 0}
            
            <section 
              class="category" 
              class:cat-overdue={cat === 'overdue'} 
              class:cat-undated={cat === 'undated'}
              class:cat-empty={isEmpty}
            >
              <button class="cat-header" on:click={() => toggleCategory(cat)}>
                <span class="cat-toggle">
                  <Icon name={isCollapsed ? 'chevron-right' : 'chevron-down'} size="xs" />
                </span>
                <span class="cat-icon">
                  <Icon name={CATEGORY_ICONS[cat]} size="sm" />
                </span>
                <span class="cat-label">{labels[cat]}</span>
                <span class="cat-count" class:count-zero={isEmpty}>{events.length}</span>
              </button>
              
              {#if !isCollapsed && events.length > 0}
                <ul class="events">
                  {#each events as ev (ev.id)}
                    <li class="agenda-event-row">
                      <button 
                        class="event" 
                        style:--color={ev.color || 'var(--text-accent)'}
                        on:click={(e) => handleClick(e, ev.id)}
                        title={$i18n.t('common.open-in-new-window')}
                      >
                        <span class="ev-dot" />
                        {#if ev.dateStr}
                          <span class="ev-date">{ev.dateStr}</span>
                        {/if}
                        <span class="ev-time">{ev.time}</span>
                        <span class="ev-title">{ev.title}</span>
                        {#if ev.spanInfo}
                          <span class="ev-span">{ev.spanInfo}</span>
                        {/if}
                      </button>
                      {#if onRecordReminder}<AgendaReminderButton onActivate={() => onRecordReminder?.(ev.id)} />{/if}
                    </li>
                  {/each}
                </ul>
              {:else if !isCollapsed && isEmpty}
                <div class="cat-empty-msg">{labels.empty}</div>
              {/if}
            </section>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</aside>

<style>
  .compact-agenda {
    padding: 0.4em 0.6em;
    border-block-end: var(--ppp-border-width) solid var(--background-modifier-border);
  }
  .compact-agenda > summary {
    cursor: pointer;
    padding-block: 0.35em;
  }
  .compact-event {
    inline-size: 100%;
    margin-block-start: 0.2em;
  }
  .agenda-event-row {
    display: flex;
    align-items: center;
    min-inline-size: 0;
  }
  .agenda-event-row > .event { flex: 1; min-inline-size: 0; }
  /* Set on the body while the sidebar is resized (catalogue audit C6). */
  :global(.obsidian-projects-agenda-overlay) {
    position: fixed;
  }
  :global(.obsidian-projects-agenda-overlay--viewport) {
    inset: 0;
    width: 100vw;
    height: 100vh;
  }
  :global(body.obsidian-projects-col-resizing) {
    cursor: col-resize;
    user-select: none;
  }
  /* ═══════════════════════════════════════════════════════════
     AgendaSidebar v9.1 — Fluid Architecture (tokens-based)
     All values in rem, inheriting from --ppp-* design tokens
     ═══════════════════════════════════════════════════════════ */
  
  /* Local tokens (scoped to this component) */
  .agenda {
    /* Layout tokens */
    --agenda-width: var(--ppp-sidebar-width, 15rem);
    --agenda-collapsed-width: var(--ppp-sidebar-collapsed-width, 2.5rem);
    --agenda-header-height: var(--ppp-calendar-header-height, 2.5rem);
    
    /* Spacing tokens */
    --agenda-gap-sm: var(--ppp-gap-inline-xs, 0.25rem);
    --agenda-gap-md: var(--ppp-gap-inline-sm, 0.375rem);
    --agenda-gap-lg: var(--ppp-gap-inline-md, 0.5rem);
    --agenda-padding: var(--ppp-padding-md, 0.5rem);
    
    /* Typography tokens */
    --agenda-font-xs: var(--ppp-font-size-xs, 0.6875rem);
    --agenda-font-sm: var(--ppp-font-size-sm, 0.75rem);
    --agenda-font-md: var(--ppp-font-size-md, 0.8125rem);
    
    /* Radius tokens */
    --agenda-radius-sm: var(--ppp-radius-md, 0.25rem);
    --agenda-radius-md: var(--ppp-radius-lg, 0.375rem);
    --agenda-radius-lg: var(--ppp-radius-xl, 0.5rem);
    
    /* Touch target (accessibility) */
    --agenda-touch-min: var(--ppp-touch-target-min, 2.75rem);
    
    /* Transition */
    --agenda-transition: var(--ppp-duration-normal, 150ms) var(--ppp-ease-out, ease-out);
    
    /* Z-index */
    --agenda-z-picker: var(--ppp-z-popover, 50);
    --agenda-z-overlay: var(--ppp-z-overlay, 30);
  }
  
  /* Base container */
  .agenda {
    width: var(--w, var(--agenda-width));
    box-sizing: border-box;
    min-width: var(--w, var(--agenda-width));
    max-width: var(--w, var(--agenda-width));
    background: var(--background-secondary);
    border-left: 0.0625rem solid var(--background-modifier-border);
    display: flex;
    flex-direction: column;
    position: relative;
    /* v3.2.8: overflow hidden prevents sidebar content from bleeding into calendar area */
    overflow: hidden;
    transition: width var(--agenda-transition);
    flex-shrink: 0;
  }
  
  .agenda.collapsed {
    width: var(--agenda-collapsed-width);
    min-width: var(--agenda-collapsed-width);
    max-width: var(--agenda-collapsed-width);
  }
  
  .agenda.resizing { transition: none; }

  .collapse-handle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    min-width: var(--agenda-touch-min);
    min-height: var(--agenda-touch-min);
    padding: 0;
    border: none;
    border-radius: var(--ppp-radius-sm, var(--radius-s));
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    box-shadow: none;
  }
  @media (hover: hover) and (pointer: fine) {
    .collapse-handle:hover {
      background: var(--background-modifier-hover);
      color: var(--text-normal);
    }
  }
  .agenda.collapsed .collapse-handle { min-width: 100%; }
  .agenda.collapsed .header {
    justify-content: center;
    padding-left: 0;
    padding-right: 0;
    border-bottom: none;
  }
  
  /* Mobile: Full drawer from right (no collapsed state, just show/hide) */
  .agenda.mobile {
    position: absolute;
    top: 0;
    right: 0;
    /* Embedded calendars reserve the host bar once, outside the widget.
       A negative host inset during keyboard animation must not grow this box. */
    bottom: var(--ppp-calendar-bottom-spacing, var(--view-bottom-spacing, 0));
    max-height: 100%;
    width: 85%;
    max-width: 20rem;
    min-width: auto;
    /* CRITICAL: Lower than SettingsMenu (101) to avoid overlap */
    z-index: 50;
    border-left: var(--ppp-border-width) solid var(--background-modifier-border);
    border-top: none;
    box-shadow: -0.25rem 0 1rem var(--background-modifier-box-shadow);
    transform: translateX(0);
    transition: transform var(--agenda-transition);
  }
  
  /* Mobile hidden state - fully off-screen */
  .agenda.mobile.hidden {
    transform: translateX(100%);
    pointer-events: none;
  }
  
  /* Mobile scrim: covers the calendar area (CalendarView's positioned container) just
     below the drawer (z:50) so a tap outside the drawer closes it */
  .agenda-scrim {
    position: absolute;
    inset: 0;
    /* ios-s1: level with the drawer's bottom — the strip under Obsidian's bar
       belongs to the host, a tap there must not be read as "outside". */
    bottom: var(--ppp-calendar-bottom-spacing, var(--view-bottom-spacing, 0));
    max-height: 100%;
    /* Layer scale, not a raw number: --agenda-z-overlay is declared on .agenda and the
       scrim is its sibling, so read the global token (30) directly; still below the drawer (50) */
    z-index: var(--ppp-z-overlay, 30);
    background: var(--background-modifier-cover);
    animation: agenda-scrim-in var(--ppp-duration-normal, 150ms) var(--ppp-ease-out, ease-out) both;
  }

  @keyframes agenda-scrim-in {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  /* Landscape orientation: narrower sidebar on mobile */
  @media (max-width: 48rem) and (orientation: landscape) { /* 768 at 16 base */
    .agenda.mobile {
      max-width: 16rem;
    }
  }
  
  /* Portrait orientation: wider sidebar for better touch targets */
  @media (max-width: 48rem) and (orientation: portrait) { /* 768 at 16 base */
    .agenda.mobile {
      max-width: 22rem;
    }
  }
  
  /* Desktop collapsed - thin bar visible */
  .agenda:not(.mobile).collapsed {
    pointer-events: auto;
  }
  
  /* Resize handle */
  .resize-handle {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 0.25rem;
    cursor: col-resize;
    z-index: var(--ppp-z-raised, 1);
  }
  .resize-handle:hover { background: var(--interactive-accent); }
  
  /* Header */
  .header {
    display: flex;
    align-items: center;
    gap: var(--agenda-gap-lg);
    padding: var(--agenda-padding);
    border-bottom: 0.0625rem solid var(--background-modifier-border);
    min-height: var(--agenda-touch-min);
    flex-shrink: 0;
  }
  

  
  /* Date Picker */
  .date-picker-container {
    position: relative;
    flex: 1;
    min-width: 0;
    overflow: visible;
  }
  
  .date-btn {
    display: flex;
    align-items: center;
    gap: var(--agenda-gap-md);
    width: 100%;
    min-width: 0;
    padding: var(--agenda-gap-md) var(--agenda-gap-lg);
    background: var(--background-primary);
    border: 0.0625rem solid var(--background-modifier-border);
    border-radius: var(--agenda-radius-md);
    cursor: pointer;
    font-size: var(--agenda-font-md);
    color: var(--text-normal);
    transition: border-color var(--agenda-transition);
  }
  .date-btn:hover { border-color: var(--interactive-accent); }
  
  .date-icon { 
    display: flex; 
    align-items: center;
    color: var(--text-muted);
  }
  .date-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; font-weight: var(--ppp-font-weight-medium, 500); }
  .date-arrow { 
    display: flex; 
    align-items: center;
    color: var(--text-muted); 
  }
  
  .picker-overlay {
    position: fixed;
    inset: 0;
    background: transparent;
    z-index: var(--agenda-z-overlay);
  }
  
  .agenda.mobile .picker-overlay {
    background: var(--background-modifier-cover);
  }
  
  .date-picker {
    position: absolute;
    top: calc(100% + var(--agenda-gap-sm));
    left: 0;
    width: calc(var(--agenda-width) - var(--agenda-padding) * 2);
    max-width: calc(100vw - 1rem);
    background: var(--background-primary);
    border: 0.0625rem solid var(--background-modifier-border);
    border-radius: var(--agenda-radius-lg);
    box-shadow: var(--ppp-shadow-md, var(--shadow-s));
    padding: var(--agenda-padding);
    z-index: var(--agenda-z-picker);
    box-sizing: border-box;
  }
  
  /* На мобильных - по центру экрана */
  .agenda.mobile .date-picker {
    position: fixed;
    top: 50%;
    left: 50%;
    width: 18rem;
    max-width: 90vw;
    transform: translate(-50%, -50%);
  }
  
  .picker-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--agenda-gap-lg);
  }
  
  .picker-nav {
    background: none;
    border: none;
    cursor: pointer;
    padding: var(--agenda-gap-sm) var(--agenda-gap-lg);
    border-radius: var(--agenda-radius-sm);
    color: var(--text-muted);
    font-size: var(--agenda-font-sm);
  }
  .picker-nav:hover { background: var(--background-modifier-hover); }
  
  .picker-month {
    font-weight: var(--ppp-font-weight-semibold, 600);
    font-size: var(--agenda-font-md);
    text-transform: capitalize;
  }
  
  .picker-weekdays {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: var(--ppp-space-1, 0.125rem);
    margin-bottom: var(--agenda-gap-sm);
  }
  
  .weekday {
    text-align: center;
    font-size: var(--agenda-font-xs);
    color: var(--text-muted);
    padding: var(--agenda-gap-sm);
  }
  
  .picker-days {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: var(--ppp-space-1, 0.125rem);
  }
  
  .picker-day {
    aspect-ratio: 1;
    min-width: 1.75rem;
    min-height: 1.75rem;
    display: flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    border-radius: var(--ppp-radius-full, 50%);
    cursor: pointer;
    font-size: var(--agenda-font-sm);
    color: var(--text-normal);
    transition: background var(--agenda-transition);
  }
  .picker-day:hover { background: var(--background-modifier-hover); }
  .picker-day.other-month { color: var(--text-faint); }
  .picker-day.today { 
    background: var(--interactive-accent); 
    color: var(--text-on-accent); 
  }
  .picker-day.selected { 
    outline: 0.125rem solid var(--interactive-accent);
    outline-offset: -0.125rem;
  }
  
  .today-btn {
    width: 100%;
    margin-top: var(--agenda-gap-lg);
    padding: var(--agenda-gap-lg);
    background: var(--interactive-accent);
    color: var(--text-on-accent);
    border: none;
    border-radius: var(--agenda-radius-md);
    cursor: pointer;
    font-size: var(--agenda-font-md);
    font-weight: var(--ppp-font-weight-medium, 500);
  }
  .today-btn:hover { opacity: 0.9; }
  
  /* Stats */
  .stats {
    display: flex;
    gap: var(--agenda-gap-sm);
  }
  
  .stat {
    padding: var(--ppp-space-1, 0.125rem) var(--agenda-gap-lg);
    border-radius: var(--ppp-radius-full, 624.9375rem);
    font-size: var(--agenda-font-xs);
    font-weight: var(--ppp-font-weight-medium, 500);
  }
  .stat-total { background: var(--background-modifier-border); color: var(--text-muted); }
  .stat-overdue { background: rgba(var(--color-red-rgb, 244, 67, 54), 0.15); color: var(--text-error); }
  
  /* Add button */
  .ppp-agenda-add-record {
    width: var(--agenda-touch-min);
    height: var(--agenda-touch-min);
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--interactive-accent);
    color: var(--text-on-accent);
    border: none;
    border-radius: var(--agenda-radius-md);
    cursor: pointer;
    font-size: var(--ppp-font-size-lg, 1rem);
    font-weight: var(--ppp-font-weight-semibold, 600);
    flex-shrink: 0;
  }
  @media (hover: hover) and (pointer: fine) { .ppp-agenda-add-record:hover { opacity: 0.9; } }
  
  /* Content */
  .content {
    flex: 1;
    overflow-y: auto;
    padding: var(--agenda-padding);
    /* v3.1.0: Prevent scroll chaining to parent Obsidian workspace */
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }

  /* ios-s1: the docked sidebar runs to the view's bottom, under Obsidian's
     floating navbar on a phone, and this list is its scroller. A trailing
     spacer of the host's `--view-bottom-spacing` (Obsidian app.css,
     `.is-phone`; 0 by default, navbar + home-indicator inset with the
     floating nav — what Bases reserves) lets the last item scroll above the
     bar. A spacer, not padding arithmetic, so a host value of plain 0 never
     lands in a calc. Hidden in the drawer, which is bounded instead. */
  .content::after {
    content: "";
    display: block;
    height: var(--ppp-calendar-bottom-spacing, var(--view-bottom-spacing, 0));
  }

  /* Categories */
  .categories {
    display: flex;
    flex-direction: column;
    gap: var(--agenda-gap-md);
  }
  
  .category {
    background: var(--background-primary);
    border-radius: var(--agenda-radius-lg);
    border: 0.0625rem solid var(--background-modifier-border);
    overflow: hidden;
  }
  
  .cat-header {
    display: flex;
    align-items: center;
    gap: var(--agenda-gap-md);
    width: 100%;
    padding: var(--agenda-gap-lg) var(--ppp-space-5, 0.75rem);
    background: none;
    border: none;
    cursor: pointer;
    text-align: left;
  }
  .cat-header:hover { background: var(--background-modifier-hover); }
  
  .cat-toggle { 
    display: flex;
    align-items: center;
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .cat-icon { 
    display: flex;
    align-items: center;
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .cat-label { 
    flex: 1; 
    font-size: var(--agenda-font-sm); 
    font-weight: var(--ppp-font-weight-semibold, 600); 
    text-transform: uppercase;
    letter-spacing: 0.02em;
    color: var(--text-muted);
  }
  .cat-count { 
    font-size: var(--agenda-font-xs); 
    color: var(--text-faint);
    background: var(--background-modifier-border);
    padding: var(--ppp-space-1, 0.125rem) var(--agenda-gap-md);
    border-radius: var(--agenda-radius-sm);
  }
  
  .cat-overdue .cat-label { color: var(--text-error); }
  .cat-overdue .cat-icon { color: var(--text-error); }
  .cat-undated .cat-label { color: var(--text-warning); }
  .cat-undated .cat-icon { color: var(--text-warning); }
  
  .cat-empty { opacity: 0.7; }
  .cat-empty .cat-header:hover { opacity: 1; }
  
  .count-zero { 
    opacity: 0.5;
    background: transparent;
  }
  
  .cat-empty-msg {
    padding: var(--agenda-gap-lg) var(--ppp-space-5, 0.75rem);
    font-size: var(--agenda-font-sm);
    color: var(--text-faint);
    font-style: italic;
    text-align: center;
    border-top: 0.0625rem solid var(--background-modifier-border);
  }
  
  /* Events list */
  .events {
    list-style: none;
    margin: 0;
    padding: var(--agenda-gap-sm);
    border-top: 0.0625rem solid var(--background-modifier-border);
    max-height: 12.5rem;
    overflow-y: auto;
    /* v3.1.0: Prevent scroll chaining */
    overscroll-behavior: contain;
  }
  
  .event {
    display: flex;
    align-items: center;
    gap: var(--agenda-gap-md);
    width: 100%;
    padding: var(--agenda-gap-lg);
    margin-bottom: var(--ppp-space-1, 0.125rem);
    background: var(--background-secondary);
    border: none;
    border-radius: var(--agenda-radius-md);
    cursor: pointer;
    text-align: left;
    transition: background var(--agenda-transition);
  }
  .event:hover { background: var(--background-modifier-hover); }
  .event:last-child { margin-bottom: 0; }
  
  .ev-dot {
    width: 0.375rem;
    height: 0.375rem;
    border-radius: var(--ppp-radius-full, 50%);
    background: var(--color);
    flex-shrink: 0;
  }
  
  .ev-date {
    font-size: var(--agenda-font-xs);
    color: var(--text-faint);
    flex-shrink: 0;
  }
  
  .ev-time {
    font-size: var(--agenda-font-sm);
    color: var(--text-muted);
    flex-shrink: 0;
    min-width: 2.5rem;
    font-variant-numeric: tabular-nums;
  }
  
  .ev-title {
    flex: 1;
    font-size: var(--agenda-font-md);
    color: var(--text-normal);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  
  .ev-span {
    font-size: var(--agenda-font-xs);
    color: var(--text-faint);
    flex-shrink: 0;
  }
  
  /* Category-specific event styles */
  .cat-overdue .event {
    border-left: 0.1875rem solid var(--text-error);
    background: rgba(var(--color-red-rgb, 244, 67, 54), 0.05);
  }
  .cat-undated .event {
    border-left: 0.1875rem solid var(--text-warning);
    opacity: 0.9;
  }
  
  /* Scrollbar */
  .content::-webkit-scrollbar,
  .events::-webkit-scrollbar {
    width: 0.3125rem;
  }
  .content::-webkit-scrollbar-thumb,
  .events::-webkit-scrollbar-thumb {
    background: var(--background-modifier-border);
    border-radius: var(--agenda-radius-sm);
  }
  
/* Mobile — touch targets and layout */
  .agenda.mobile .header { 
    padding: var(--agenda-gap-md) var(--agenda-gap-lg); 
  }
  .agenda.mobile .content {
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
  /* ios-s1: the fixed `3.5rem + env(safe-area-inset-bottom)` allowance that
     stood here is gone. It guessed the host bar's height, and the drawer now
     ends above that bar itself (`bottom` above), so padding for it as well
     would reserve the obstruction twice. */
  .agenda.mobile .content::after {
    display: none;
  }
  .agenda.mobile .event { 
    padding: var(--ppp-space-5, 0.75rem) var(--agenda-gap-lg); 
    min-height: var(--agenda-touch-min); 
  }
  .agenda.mobile .cat-header { 
    padding: var(--ppp-space-5, 0.75rem); 
    min-height: var(--agenda-touch-min); 
  }
  .agenda.mobile .events { 
    max-height: 16rem; 
  }
  
  /* CUSTOM MODE STYLES */
  .custom-lists {
    display: flex;
    flex-direction: column;
    gap: var(--ppp-gap-block-md, 0.75rem);
    padding: var(--agenda-gap-lg);
  }

  /* w4-input2: the name row of a list being added, where the list will be. */
  .custom-list-draft {
    padding: var(--agenda-gap-lg);
  }

  .custom-lists + .custom-list-draft {
    padding-top: 0;
  }

  /*
   * svelte-dnd-action: constrain shadow/placeholder height on mobile.
   * The shadow item is inserted into the flow where the dragged item will land.
   * Without a constraint the shadow mirrors the full list height and pushes
   * other lists out of view on small screens.
   */
  .custom-lists :global([data-is-dnd-shadow-item-hint]) {
    max-height: 3rem !important;
    overflow: hidden !important;
    opacity: 0.5 !important;
    border-radius: 0.375rem !important;
  }

  /* Lightweight placeholder shown instead of re-mounting the full component during DnD drag.
     Prevents expensive destroy/create cycles on every pointermove. */
  .dnd-shadow-placeholder {
    height: 3rem;
    border-radius: var(--radius-s);
    background: var(--background-modifier-hover);
    border: 0.09375rem dashed var(--background-modifier-border);
    margin-bottom: 0.5rem;
    opacity: 0.6;
  }
  
  .custom-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 2rem 1rem;
    color: var(--text-muted);
    text-align: center;
  }
  
  .custom-empty p {
    margin-bottom: 1rem;
    font-size: var(--agenda-font-sm);
  }
  
  .custom-add-empty,
  .custom-add-btn {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
    border: 0.0625rem solid var(--background-modifier-border);
    border-radius: var(--agenda-radius-md);
    background: var(--background-primary);
    color: var(--text-normal);
    font-size: var(--agenda-font-sm);
    cursor: pointer;
    transition: all var(--agenda-transition);
  }
  
  .custom-add-empty:hover,
  .custom-add-btn:hover {
    background: var(--background-modifier-hover);
    border-color: var(--interactive-accent);
  }
  
  .custom-add-btn {
    width: 100%;
    justify-content: center;
  }
  
  /* Overlay + Modal use :global because the node is portaled to document.body
     via use:portalOverlay, which removes it from Svelte's scoped style context.
     The .ppp-list-editor-overlay class prefix prevents collisions. */
  :global(.ppp-list-editor-overlay) {
    position: fixed;
    box-sizing: border-box;
    inset: 0;
    background: var(--background-modifier-cover);
    backdrop-filter: blur(0.125rem);
    -webkit-backdrop-filter: blur(0.125rem);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: var(--layer-modal, var(--ppp-z-modal, 1000));
    padding: 1.5rem;
    overscroll-behavior: contain;
    touch-action: auto;
    animation: ppp-fade-in 0.15s ease-out;
  }
  
  :global(.ppp-list-editor-modal) {
    width: 100%;
    max-width: 34rem;
    max-height: calc(100% - 3rem);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--background-primary);
    border: 0.0625rem solid var(--background-modifier-border);
    border-radius: 0.625rem;
    box-shadow: var(--shadow-l);
    overscroll-behavior: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
    pointer-events: auto;
    animation: ppp-slide-up 0.18s ease-out;
  }

  /* Keyframes ppp-fade-in and ppp-slide-up are defined in styles.css (global)
     because the overlay is portaled to document.body outside Svelte's scope */
  
  /* The portal owns viewport/keyboard sizing and reserves the safe area once.
     Children fill this content box; only the editor body scrolls. */
  @media (max-width: 37.5rem) {
    :global(.ppp-list-editor-overlay) {
      /* On iOS Obsidian's bottom safe area becomes the keyboard height.
         fitAgendaOverlay already excludes that keyboard from this box. */
      padding: max(env(safe-area-inset-top, 0rem), var(--safe-area-inset-top, 0rem), var(--view-top-spacing, 0rem))
        env(safe-area-inset-right, 0rem)
        max(0rem, calc(max(env(safe-area-inset-bottom, 0rem), var(--safe-area-inset-bottom, 0rem)) - var(--keyboard-height, 0rem)))
        env(safe-area-inset-left, 0rem);
      align-items: stretch;
    }
    
    :global(.ppp-list-editor-modal) {
      min-height: 0;
      max-width: 100%;
      max-height: none;
      height: auto;
      align-self: stretch;
      border-radius: 0;
    }
  }
  
  /* Reduced motion */
  @media (prefers-reduced-motion: reduce) {
    .agenda, .event, .ppp-agenda-add-record, .date-btn, .custom-add-btn, .custom-add-empty { transition: none; }
    .agenda-scrim { animation: none; }
  }
</style>
