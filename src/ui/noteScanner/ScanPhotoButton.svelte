<script lang="ts">
  import { Button } from "obsidian-svelte";
  import { i18n } from "src/lib/stores/i18n";

  export let onSelect: (file: File) => void;
  let picker: HTMLInputElement;

  function selected() {
    const file = picker.files?.[0];
    picker.value = "";
    if (file) onSelect(file);
  }
</script>

<input type="file" accept="image/*" hidden bind:this={picker} on:change={selected} />
<Button on:click={() => picker.click()}>{$i18n.t("note-scanner.select-photo")}</Button>
