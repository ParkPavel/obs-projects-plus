<script lang="ts">
  import { onMount } from "svelte";
  import type { App, TFile } from "obsidian";
  import type { InverseIndexStore } from "src/lib/relations/inverseIndexStore";
  import NotePropertiesSession from "./NotePropertiesSession.svelte";

  export let app: App;
  export let file: TFile;
  export let readonly = false;
  export let inverseIndexStore: InverseIndexStore | undefined = undefined;

  let renameRevision = 0;
  // Obsidian updates a TFile in place when it renames the file.
  onMount(() => {
    const vault = app.vault;
    const ref = vault.on?.("rename", (renamed) => {
      if (renamed === file) renameRevision += 1;
    });
    return () => { if (ref) vault.offref(ref); };
  });
</script>

<!-- A draft, open menu or picker belongs to one app/file interaction. Fresh
     metadata/file objects of the same path preserve the original input. -->
{#key app}
  {#key renameRevision + ":" + file.path}
    <NotePropertiesSession {app} {file} {inverseIndexStore} {readonly} />
  {/key}
{/key}
