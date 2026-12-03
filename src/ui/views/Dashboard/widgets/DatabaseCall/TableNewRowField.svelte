<script lang="ts">
  import { tick } from "svelte";
  import { i18n } from "src/lib/stores/i18n";
  import TextField from "src/ui/components/fields/TextField.svelte";
  import type { createTableNewRowDraft } from "./tableNewRowDraft";
  import { onCellRetry } from "./tableEditing";

  export let draft: ReturnType<typeof createTableNewRowDraft>;
  export let confirmOnBlur = true;
  let input: TextField | undefined;
  let focused = 0;
  const retry = onCellRetry(() => input?.retryCommit());
  $: retry($draft.retry);
  $: if ($draft.focus !== focused) { focused = $draft.focus; void focus(focused); }

  async function focus(version: number): Promise<void> {
    await tick();
    if ($draft.active && $draft.focus === version) input?.focus();
  }

  export function isComposing(): boolean { return input?.isComposing() ?? false; }
</script>

{#key $draft.generation}
  <TextField
    bind:this={input} value={$draft.name} readOnly={$draft.saving} error={!!$draft.error} commitUnchanged
    inputClass="ppp-t2-newrow-input"
    placeholder={$i18n.t("views.dashboard.table-v2.new-name", { defaultValue: "Note name…" })}
    ariaLabel={$i18n.t("views.dashboard.table-v2.new-name", { defaultValue: "Note name…" })}
    on:input={(event) => draft.input(event.detail)} on:cancel={draft.cancel}
    on:commit={(event) => {
      const enter = event.detail.reason === "enter";
      if (enter || confirmOnBlur) void draft.commit(enter);
    }}
  />
{/key}
