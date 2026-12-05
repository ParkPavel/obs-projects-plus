<script lang="ts">
  import { i18n } from "src/lib/stores/i18n";

  export let entries: [string, string | number | boolean][];
  export let excluded: readonly string[];
  export let disabled = false;
  export let toggle: (key: string, included: boolean) => void;
</script>

{#if entries.length}
  <fieldset {disabled}>
    <legend>{$i18n.t("views.calendar.draft.suggestions")}</legend>
    {#each entries as [key, value] (key)}
      <label>
        <input type="checkbox" checked={!excluded.includes(key)} on:change={(event) => toggle(key, event.currentTarget.checked)} />
        <span class="suggestion">
          <span>{key}</span>
          <span class="suggestion-value">{typeof value === "boolean" ? $i18n.t(value ? "views.calendar.draft.suggestion-yes" : "views.calendar.draft.suggestion-no") : value}</span>
        </span>
      </label>
    {/each}
  </fieldset>
{/if}

<style>
  fieldset {
    display: grid;
    gap: 0.5em;
    min-width: 0;
    margin: 0.5em 0;
    border: var(--ppp-border-width) solid var(--background-modifier-border);
    border-radius: var(--radius-s);
  }
  label {
    display: flex;
    gap: 0.5em;
    align-items: flex-start;
    overflow-wrap: anywhere;
  }
  .suggestion { display: grid; gap: 0.125em; min-inline-size: 0; }
  .suggestion-value { color: var(--text-muted); font-size: var(--font-ui-small); }
</style>
