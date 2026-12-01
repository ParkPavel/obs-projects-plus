import { Setting, TFile, type App } from "obsidian";
import { createTransferLayout, ProjectTransferModal as Modal } from "./transferModal";
import { get } from "svelte/store";
import { i18n } from "src/lib/stores/i18n";
import { settings } from "src/lib/stores/settings";
import TextField from "src/ui/components/fields/TextField.svelte";
import { nextCopyPreferences } from "src/lib/projectFiles/paths";
import type { ProjectFilesController } from "./controller";

/** Reuses native modal scrolling and the shared IME-aware field kit. */
export class ProjectFilesModal extends Modal {
  private field: (TextField & { syncForSubmit(): boolean; reset(value: string): void }) | undefined;
  private off: (() => void) | undefined;
  private offSettings: (() => void) | undefined;

  constructor(app: App, private readonly controller: ProjectFilesController) {
    super(app);
    this.containerEl.addClass("ppp-modal");
  }

  onOpen(): void {
    const t = (key: string) => get(i18n).t("project-files." + key);
    this.setTitle(t("title"));
    const { body, actions } = createTransferLayout(this.contentEl);
    body.createEl("p", { text: t("description") });
    if (get(settings).projects.some(project => project.dataSource.kind === "dataview" || project.additionalSources?.some(source => source.kind === "dataview"))) {
      body.createEl("p", { text: t("dataview-warning") });
    }
    const current = get(settings).preferences.projectFiles;
    let root = current?.root ?? "Projects Plus";
    const folderError = body.createEl("p", { cls: "ppp-transfer-status", attr: { role: "alert" } });
    folderError.hidden = true;
    const explain = (value: string) => {
      const persisted = get(settings).preferences.projectFiles;
      folderError.textContent = t(persisted?.pendingImport !== undefined && value !== persisted.root ? "root-locked" : "folder-invalid");
      folderError.hidden = false;
    };
    const valid = (value: string) => {
      const persisted = get(settings).preferences.projectFiles;
      try { nextCopyPreferences(persisted, value, persisted?.autoSync ?? false, this.app.vault.configDir); folderError.textContent = ""; folderError.hidden = true; return true; }
      catch { explain(value); return false; }
    };
    const folder = new Setting(body).setName(t("folder")).setDesc(t("folder-description"));
    this.field = new TextField({ target: folder.controlEl, props: { value: root, ariaLabel: t("folder"), validate: valid } }) as TextField & { syncForSubmit(): boolean; reset(value: string): void };
    const restoreSavedRoot = () => {
      root = get(settings).preferences.projectFiles?.root ?? "Projects Plus";
      this.field?.reset(root);
    };
    this.field.$on("reject", (event: CustomEvent<{ reason: string }>) => {
      if (event.detail.reason === "blur") restoreSavedRoot();
    });
    this.field.$on("cancel", () => {
      restoreSavedRoot(); folderError.textContent = ""; folderError.hidden = true;
    });
    this.field.$on("commit", (event: CustomEvent<{ value: string }>) => {
      const preferences = get(settings).preferences;
      try {
        const next = nextCopyPreferences(preferences.projectFiles, event.detail.value, preferences.projectFiles?.autoSync ?? false, this.app.vault.configDir);
        settings.updatePreferences({ ...preferences, projectFiles: next });
        root = next.root; this.field?.$set({ value: root }); folderError.textContent = ""; folderError.hidden = true;
      } catch {
        restoreSavedRoot(); explain(event.detail.value);
      }
    });
    const toggle = new Setting(body).setName(t("automatic")).setDesc(t("automatic-description"));
    let automaticControl: import("obsidian").ToggleComponent | undefined;
    toggle.addToggle(control => { automaticControl = control; control.setValue(current?.autoSync ?? false).onChange(autoSync => {
      if (!this.field?.syncForSubmit() || !valid(root)) { control.setValue(get(settings).preferences.projectFiles?.autoSync ?? false); return; }
      const preferences = get(settings).preferences;
      try { settings.updatePreferences({ ...preferences, projectFiles: nextCopyPreferences(preferences.projectFiles, root, autoSync, this.app.vault.configDir) }); }
      catch { control.setValue(get(settings).preferences.projectFiles?.autoSync ?? false); explain(root); }
    }); });
    this.offSettings = settings.subscribe(value => {
      root = value.preferences.projectFiles?.root ?? "Projects Plus";
      this.field?.$set({ value: root });
      automaticControl?.setValue(value.preferences.projectFiles?.autoSync ?? false);
    });
    const status = body.createEl("p", { cls: "ppp-transfer-status", attr: { role: "status", "aria-live": "polite" } });
    const documents = body.createEl("ul", { cls: "ppp-transfer-documents" });
    const versions = body.createEl("details", { cls: "ppp-transfer-disclosure" });
    versions.createEl("summary", { text: t("related-actions") });
    versions.createEl("p", { text: t("scope") });
    new Setting(versions).addButton(button => button.setButtonText(get(i18n).t("project-configuration.draft")).onClick(() => { void this.controller.openConfiguration("draft"); }))
      .addButton(button => button.setButtonText(get(i18n).t("project-configuration.restore")).onClick(() => { void this.controller.openConfiguration("restore"); }));
    const action = new Setting(actions);
    action.addButton(button => {
      button.setButtonText(t("sync")).setCta().onClick(async () => {
        if (!this.field?.syncForSubmit() || !valid(root)) return;
        const preferences = get(settings).preferences;
        if (!preferences.projectFiles) settings.updatePreferences({ ...preferences, projectFiles: nextCopyPreferences(undefined, root, false, this.app.vault.configDir) });
        await this.controller.runWithNotice();
      });
      this.off = this.controller.status.subscribe(value => {
        status.textContent = value.kind === "saved" && value.receipt
          ? get(i18n).t("project-files.saved", { total: value.receipt.projects, path: value.receipt.root })
          : t(value.kind);
        button.setDisabled(value.kind === "copying");
        documents.empty();
        for (const document of value.receipt?.documents ?? []) {
          const item = documents.createEl("li");
          const link = item.createEl("a", { text: document.name + (document.archived ? " · " + t("archived") : ""), href: document.path });
          link.addEventListener("click", event => {
            event.preventDefault();
            const file = this.app.vault.getAbstractFileByPath(document.path);
            if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
          });
        }
      });
    });
    new Setting(versions).addButton(button => button.setButtonText(get(i18n).t("project-package.title")).onClick(async () => {
      if (!this.field?.syncForSubmit() || !valid(root)) return;
      const preferences = get(settings).preferences;
      if (!preferences.projectFiles) settings.updatePreferences({ ...preferences, projectFiles: nextCopyPreferences(undefined, root, false, this.app.vault.configDir) });
      await this.controller.openPackages();
    })).addButton(button => button.setButtonText(get(i18n).t("project-manager.import")).onClick(() => {
      void this.controller.openInspector();
    }));
  }

  onClose(): void {
    this.off?.(); this.off = undefined;
    this.offSettings?.(); this.offSettings = undefined;
    this.field?.$destroy(); this.field = undefined;
    this.contentEl.empty();
  }
}
