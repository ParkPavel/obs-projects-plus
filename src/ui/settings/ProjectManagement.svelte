<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { settings } from "src/lib/stores/settings";
  import { i18n } from "src/lib/stores/i18n";
  import type { ProjectDefinition } from "src/settings/settings";
  import SearchField from "src/ui/components/fields/SearchField.svelte";

  export let onCreate: () => void;
  export let onImport: () => void | Promise<void>;
  export let onOpen: (id: string) => boolean;
  export let onShare: (id: string) => void | Promise<void>;
  export let onCopies: () => void;
  export let onConfiguration: (mode: "draft" | "restore", id: string) => void | Promise<void>;
  export let showHeading = true;
  let alive = true, busy = false, query = "", archived = false, page = 0, message = "";
  let root: HTMLElement;
  let activeListButton: HTMLButtonElement;
  let archiveListButton: HTMLButtonElement;
  const pageSize = 12;
  onDestroy(() => { alive = false; });
  $: t = (key: string) => $i18n.t("project-manager." + key);
  $: projects = archived ? $settings.archives : $settings.projects;
  $: filtered = projects.filter(project => project.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  $: pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  $: if (page >= pages) page = pages - 1;
  $: pending = !!$settings.preferences.projectFiles?.pendingImport;
  function source(project: ProjectDefinition, translate: (key: string) => string): string {
    if (project.dataSource.kind === "folder") return project.dataSource.config.path || translate("vault");
    const dataSource = project.dataSource;
    const tag = dataSource.kind === "tag" ? dataSource.config : dataSource.kind === "native-query" && dataSource.config.from.kind === "tag" ? dataSource.config.from : undefined;
    if (tag) return ["#" + tag.tag.replace(/^#/, ""), tag.folder].filter(Boolean).join(" · ");
    if (dataSource.kind === "native-query" && dataSource.config.from.kind === "folder") return dataSource.config.from.path || translate("vault");
    return translate("other-source");
  }
  async function run(action: () => unknown | Promise<unknown>) {
    if (!alive || busy) return;
    busy = true; message = "";
    try { await action(); }
    catch { if (alive) message = t("failed"); }
    finally {
      if (alive) {
        busy = false; await tick();
        if (alive && root?.ownerDocument.activeElement === root?.ownerDocument.body) (archived ? archiveListButton : activeListButton)?.focus();
      }
    }
  }
  function open(id: string) { if (!onOpen(id) && alive) message = t("opened-behind-settings"); }
</script>

<section class="ppp-modal ppp-project-management" aria-label={t("title")} bind:this={root}>
  {#if showHeading}<h3>{t("title")}</h3>{/if}
  <div class="actions toolbar">
    <button type="button" class="mod-cta" disabled={busy || pending} on:click={() => run(onCreate)}>{t("create")}</button>
    {#if !pending}<button type="button" disabled={busy} on:click={() => run(onImport)}>{t("import")}</button>{/if}
    <button type="button" class="backup-action" disabled={busy} on:click={() => run(onCopies)}>{t("copies")}</button>
  </div>
  {#if pending}
    <div class="recovery">
      <p role="status">{t("pending")}</p>
      <button type="button" class="mod-cta" disabled={busy} on:click={() => run(onImport)}>{t("pending-action")}</button>
    </div>
  {/if}
  <SearchField {query} ariaLabel={t("search")} placeholder={t("search")} on:queryChange={event => { query = event.detail; page = 0; }} />
  <div class="list-switch" role="group" aria-label={t("list")}>
    <button type="button" bind:this={activeListButton} aria-pressed={!archived} on:click={() => { archived = false; page = 0; }}>{t("active")} ({$settings.projects.length})</button>
    <button type="button" bind:this={archiveListButton} aria-pressed={archived} on:click={() => { archived = true; page = 0; }}>{t("archived")} ({$settings.archives.length})</button>
  </div>
  {#if !filtered.length}<p>{query ? t("no-results") : t("empty")}</p>{/if}
  <ul>
    {#each filtered.slice(page * pageSize, (page + 1) * pageSize) as project (project.id)}
      <li>
        <div class="project-card">
          <div class="identity">
            <h4>{project.name || t("untitled")}</h4>
            <p class="source">{source(project, t)}</p>
          </div>
          {#if archived}
            <button type="button" disabled={busy || pending} on:click={() => run(() => settings.restoreArchive(project.id))}>{t("unarchive")}</button>
          {:else}
            <button type="button" disabled={busy || pending} on:click={() => run(() => open(project.id))}>{t("open")}</button>
          {/if}
        </div>
        <details>
          <summary>{t("project-actions")}</summary>
          <div class="actions secondary">
            <button type="button" disabled={busy || pending} on:click={() => run(() => onShare(project.id))}>{t("share")}</button>
            <button type="button" disabled={busy || pending} on:click={() => run(() => onConfiguration("draft", project.id))}>{$i18n.t("project-configuration.review-changes")}</button>
            <button type="button" disabled={busy || pending} on:click={() => run(() => onConfiguration("restore", project.id))}>{$i18n.t("project-configuration.history")}</button>
            {#if !archived}<button type="button" disabled={busy || pending} on:click={() => run(() => settings.archiveProject(project.id))}>{t("archive")}</button>{/if}
          </div>
        </details>
      </li>
    {/each}
  </ul>
  {#if pages > 1}
    <div class="actions">
      <button type="button" disabled={!page} on:click={() => page--}>{$i18n.t("package-inspect.binding-previous")}</button>
      <span>{$i18n.t("package-inspect.binding-page", { page: page + 1, pages })}</span>
      <button type="button" disabled={page + 1 >= pages} on:click={() => page++}>{$i18n.t("package-inspect.binding-next")}</button>
    </div>
  {/if}
  <p class="ppp-transfer-status" role="status" aria-live="polite">{busy ? t("working") : message}</p>
</section>

<style>
  .ppp-project-management { min-width: 0; overflow-wrap: anywhere; container-type: inline-size; }
  h3 { margin-top: 0; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--size-4-2); margin-block: var(--size-4-3); }
  .toolbar { margin-block-start: 0; }
  .list-switch { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--size-4-1); background: var(--background-secondary); padding: var(--size-4-1); border-radius: var(--radius-m); margin-block: var(--size-4-3); }
  .list-switch button { box-shadow: none; background: transparent; }
  .list-switch button[aria-pressed="true"] { color: var(--text-accent); background: var(--background-primary); box-shadow: 0 0 0 var(--border-width) var(--background-modifier-border); }
  button { min-width: 0; min-height: var(--ppp-touch-target-min); height: auto; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { min-width: 0; padding-block: var(--size-4-2); border-block-start: var(--border-width) solid var(--background-modifier-border); }
  .recovery { margin-block-end: var(--size-4-3); padding: var(--size-4-3); border-radius: var(--radius-m); background: var(--background-secondary); }
  .recovery p { margin-top: 0; }
  .project-card { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: var(--size-4-2); }
  .identity h4 { margin: 0; font-size: var(--font-ui-medium); color: var(--text-normal); }
  .source { margin: var(--size-4-1) 0 0; color: var(--text-muted); font-size: var(--font-ui-small); }
  summary { display: list-item; cursor: pointer; min-height: var(--ppp-touch-target-min); align-content: center; color: var(--text-muted); }
  summary:focus-visible, details[open] summary { color: var(--text-accent); }
  @media (hover: hover) and (pointer: fine) {
    summary:hover { color: var(--text-accent); }
  }
  .secondary { margin-block: 0 var(--size-4-2); }
  @container (max-width: 30em) {
    .toolbar > button { flex: 1 1 40%; }
    .toolbar .backup-action { flex-basis: 100%; }
    .secondary > button { flex: 1 1 40%; }
  }
  @container (max-width: 19em) {
    .project-card { grid-template-columns: minmax(0, 1fr); }
    .secondary > button { flex-basis: 100%; }
  }
</style>
