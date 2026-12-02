<script lang="ts">
  import { Icon } from "obsidian-svelte";
  import { i18n } from "src/lib/stores/i18n";

  export let onActivate: () => void;
</script>

<button type="button" class="clickable-icon"
  aria-label={$i18n.t("reminders.edit")}
  title={$i18n.t("reminders.edit")}
  on:click|stopPropagation={onActivate}>
  <Icon name="bell" size="sm" />
</button>

<style>
  button {
    flex: none;
    min-inline-size: 2em;
    min-block-size: 2em;
    background: transparent;
    box-shadow: none;
  }
</style>
