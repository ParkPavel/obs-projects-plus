<script lang="ts">
  import type { App, TFile } from "obsidian";
  import { onDestroy } from "svelte";
  import { get } from "svelte/store";
  import dayjs from "dayjs";
  import { DataFieldType, type DataField } from "src/lib/dataframe/dataframe";
  import { toNumber } from "src/lib/engine/numeric";
  import { i18n } from "src/lib/stores/i18n";
  import type { DateFormatConfig } from "src/settings/v3/settings";
  import { keepInView } from "src/ui/components/fields/keepInView";
  import TextField from "src/ui/components/fields/TextField.svelte";
  import { ProjectTransferSuggestModal } from "src/ui/projectFiles/transferModal";
  import { isExtraDraftProperty, type CalendarDraftController } from "./calendarDraft";

  export let host: App;
  export let controller: CalendarDraftController;
  export let fields: readonly DataField[];
  export let dateFormat: DateFormatConfig | undefined = undefined;

  const supported = new Set([DataFieldType.String, DataFieldType.Number, DataFieldType.Boolean, DataFieldType.Date, DataFieldType.Select, DataFieldType.Status]);
  const address: DataField = { name: "address", type: DataFieldType.String, derived: false, repeated: false, identifier: false };
  let editing: string[] = [];
  let invalid: string[] = [];
  let picker: ProjectTransferSuggestModal<TFile> | undefined;
  $: draft = $controller.draft;
  $: available = draft ? fields.filter(field => !field.derived && !field.repeated && !field.identifier &&
    isExtraDraftProperty(draft!.mapping, field.name) && !Object.hasOwn(draft!.prefill, field.name) && supported.has(field.type)) : [];
  $: choices = draft && !fields.some(field => field.name === "address") && isExtraDraftProperty(draft.mapping, "address") && !Object.hasOwn(draft.prefill, "address")
    ? [...available, address] : available;
  $: attachmentField = fields.find(field => field.name === "attachments");
  $: canAttach = !!draft && isExtraDraftProperty(draft.mapping, "attachments") &&
    (!attachmentField || attachmentField.type === DataFieldType.List && !attachmentField.derived);
  $: attachments = (draft?.extraProperties["attachments"] ?? []);
  $: attached = Array.isArray(attachments) ? attachments.filter((item): item is string => typeof item === "string") : [];

  export function canSubmit(): boolean { return invalid.length === 0; }

  function change(field: DataField, raw: string, valid = true): void {
    const numeric = field.type === DataFieldType.Number && raw ? toNumber(raw) : null;
    if (!valid || field.type === DataFieldType.Number && raw && numeric === null) {
      invalid = [...new Set([...invalid, field.name])];
      return;
    }
    invalid = invalid.filter(key => key !== field.name);
    if (field.type === DataFieldType.Date && raw && dateFormat?.writeFormat) {
      const format = dateFormat.writeFormat + (field.typeConfig?.time ? " HH:mm" : "");
      controller.setExtraProperty(field.name, dayjs(raw).format(format));
    } else {
      controller.setExtraProperty(field.name, numeric ?? (raw || undefined));
    }
  }

  function remove(key: string): void {
    invalid = invalid.filter(field => field !== key);
    editing = editing.filter(field => field !== key);
    controller.setExtraProperty(key, undefined);
  }

  function chooseAttachment(): void {
    const session = draft?.session;
    if (!session) return;
    picker?.close();
    picker = new class extends ProjectTransferSuggestModal<TFile> {
      getItems() { return host.vault.getFiles().filter(file => file.extension !== "md" && !/[#|\[\]]/.test(file.path)); }
      getItemText(file: TFile) { return file.path; }
      onChooseItem(file: TFile) {
        const current = get(controller).draft;
        if (current?.session !== session || host.vault.getAbstractFileByPath(file.path) !== file) return;
        const link = `[[${file.path}]]`;
        controller.setExtraProperty("attachments", [...new Set([...attached, link])]);
      }
    }(host);
    picker.setPlaceholder($i18n.t("views.calendar.draft.attach-file"));
    picker.open();
  }

  onDestroy(() => picker?.close());
</script>

{#if choices.length || canAttach}
  <div class="draft-properties">
    {#if choices.some(field => !editing.includes(field.name))}
      <label>
        <span>{$i18n.t("views.calendar.draft.add-property")}</span>
        <select value="" disabled={$controller.saving} on:change={(event) => {
          const field = choices.find(option => option.name === event.currentTarget.value);
          if (field) {
            editing = [...editing, field.name];
            if (field.type === DataFieldType.Boolean) controller.setExtraProperty(field.name, false);
          }
          event.currentTarget.value = "";
        }}>
          <option value="" disabled>{$i18n.t("views.calendar.draft.choose-property")}</option>
          {#each choices.filter(field => !editing.includes(field.name)) as field (field.name)}
            <option value={field.name}>{field === address ? $i18n.t("views.calendar.draft.address") : field.name}</option>
          {/each}
        </select>
      </label>
    {/if}
    {#each choices.filter(field => editing.includes(field.name)) as field (field.name)}
      <div class="extra-row">
        <label>
          <span>{field === address ? $i18n.t("views.calendar.draft.address") : field.name}</span>
          {#if field.type === DataFieldType.Boolean}
            <input type="checkbox" disabled={$controller.saving}
              on:change={(event) => controller.setExtraProperty(field.name, event.currentTarget.checked)} />
          {:else if field.type === DataFieldType.Date}
            <input type={field.typeConfig?.time ? "datetime-local" : "date"} use:keepInView
              disabled={$controller.saving} aria-invalid={invalid.includes(field.name)}
              on:input={(event) => change(field, event.currentTarget.value, event.currentTarget.validity.valid)} />
          {:else}
            <TextField disabled={$controller.saving} error={invalid.includes(field.name)}
              value={String(draft?.extraProperties[field.name] ?? "")}
              ariaLabel={field === address ? $i18n.t("views.calendar.draft.address") : field.name}
              inputMode={field.type === DataFieldType.Number ? "decimal" : "text"}
              on:input={(event) => change(field, event.detail)} on:commit={(event) => change(field, event.detail.value)} />
          {/if}
        </label>
        <button type="button" disabled={$controller.saving} on:click={() => remove(field.name)}>{$i18n.t("reminders.remove")}</button>
      </div>
    {/each}
    {#if canAttach}
      <button type="button" disabled={$controller.saving} on:click={chooseAttachment}>{$i18n.t("views.calendar.draft.attach-file")}</button>
      {#each attached as file (file)}
        <div class="extra-row">
          <span>{file.slice(2, -2)}</span>
          <button type="button" disabled={$controller.saving} on:click={() => controller.setExtraProperty(
            "attachments", attached.length > 1 ? attached.filter(link => link !== file) : undefined
          )}>{$i18n.t("reminders.remove")}</button>
        </div>
      {/each}
    {/if}
    {#if invalid.length}
      <p role="alert">{$i18n.t("views.calendar.draft.invalid-property")}</p>
    {/if}
  </div>
{/if}

<style>
  .draft-properties { display: grid; gap: 0.5em; margin-block: 0.75em; overflow-wrap: anywhere; }
  .draft-properties > button { justify-self: start; max-inline-size: 100%; }
  label { display: grid; min-inline-size: 0; flex: 1; }
  input:not([type="checkbox"]), select { max-inline-size: 100%; min-inline-size: 0; }
  .extra-row { display: flex; flex-wrap: wrap; align-items: end; gap: 0.5em; margin-block: 0.5em; }
  [aria-invalid="true"], [role="alert"] { color: var(--text-error); }
</style>
