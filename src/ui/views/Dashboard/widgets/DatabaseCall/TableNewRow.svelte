<script lang="ts">
  import { createEventDispatcher, onDestroy } from "svelte";
  import { i18n } from "src/lib/stores/i18n";
  import TableNewRowField from "./TableNewRowField.svelte";
  import NoteSuggestions from "src/ui/components/NoteSuggestions.svelte";
  import type { SuggestedNoteProperties } from "src/lib/helpers";
  import { createTableNewRowDraft } from "./tableNewRowDraft";

  /** Counter catches header signals raised before this lazy row is mounted. */
  export let openSignal = 0;
  export let contextKey = "";
  export let save: ((name: string, approved?: SuggestedNoteProperties) => void | Promise<void>) | undefined = undefined;
  export let suggestions: SuggestedNoteProperties = {};

  const dispatch = createEventDispatcher<{ create: string }>();
  let input: TableNewRowField | undefined;
  let seenOpenSignal = 0;
  let excluded: string[] = [];
  const draft = createTableNewRowDraft(
    name => {
      if (save) return entries.length ? save(name, Object.fromEntries(entries.filter(([key]) => !excluded.includes(key)))) : save(name);
      dispatch("create", name);
    },
    error => $i18n.t("modals.note.create.save-error", { message: error instanceof Error ? error.message : String(error) }),
  );
  onDestroy(() => draft.destroy());
  $: draft.context(contextKey);
  $: entries = Object.entries(suggestions);
  $: resetSuggestions($draft.generation);
  function resetSuggestions(_generation: number): void { excluded = []; }
  $: if (openSignal > seenOpenSignal) {
    seenOpenSignal = openSignal;
    draft.open();
  }
</script>
<div class="ppp-t2-newrow">
  {#if $draft.active}
    <TableNewRowField bind:this={input} {draft} confirmOnBlur={!entries.length} />
    {#if entries.length}
      <NoteSuggestions {entries} {excluded} disabled={$draft.saving}
        toggle={(key, included) => { excluded = included ? excluded.filter(name => name !== key) : [...excluded, key]; }} />
      <div class="ppp-t2-newrow-actions">
        <button type="button" disabled={$draft.saving} on:click={draft.cancel}>{$i18n.t("common.cancel")}</button>
        <button type="button" class="mod-cta" disabled={$draft.saving || !$draft.name.trim()}
          on:click={() => { if (!input?.isComposing()) void draft.commit(false); }}>{$i18n.t("modals.note.create.create")}</button>
      </div>
    {/if}
    {#if $draft.error}<span role="alert">{$draft.error}</span>{/if}
  {:else}
    <button class="ppp-t2-newrow-btn" disabled={$draft.saving} on:click={draft.open}>
      + {$i18n.t("views.dashboard.table-v2.new", { defaultValue: "New" })}
    </button>
  {/if}
</div>

<style>
  .ppp-t2-newrow {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    min-height: 2.25rem;
    padding: 0 0.5rem;
  }

  .ppp-t2-newrow-btn {
    align-self: flex-start;
    border: none;
    background: transparent;
    color: var(--text-faint);
    font-size: var(--font-ui-small);
    cursor: pointer;
    padding: 0.25rem 0;
  }

  @media (hover: hover) and (pointer: fine) { .ppp-t2-newrow-btn:hover { color: var(--text-muted); } }

  .ppp-t2-newrow :global(.ppp-t2-newrow-input) {
    width: 100%;
    max-width: 20rem;
    height: 1.75rem;
    min-height: var(--ppp-touch-target-min);
    font-size: var(--font-ui-small);
  }
  .ppp-t2-newrow > span[role="alert"] { color: var(--text-error); font-size: var(--font-ui-smaller); overflow-wrap: anywhere; }
  .ppp-t2-newrow-actions { display: flex; flex-wrap: wrap; gap: 0.5em; }
</style>
