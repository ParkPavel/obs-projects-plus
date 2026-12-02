<script lang="ts">
  import { Button } from "obsidian-svelte";
  export let label: string;
  export let accept: string;
  export let onSelect: (file: File) => void;
  let picker: HTMLInputElement;

  function selected() {
    const file = picker.files?.[0];
    picker.value = "";
    if (file) onSelect(file);
  }
</script>

<input type="file" {accept} hidden bind:this={picker} on:change={selected} />
<Button on:click={() => picker.click()}>{label}</Button>
