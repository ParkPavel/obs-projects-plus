import { Setting, TFile, getAllTags, type App } from "obsidian";
import { createTransferLayout, ProjectTransferModal as Modal, ProjectTransferSuggestModal as FuzzySuggestModal } from "./transferModal";
import { get } from "svelte/store";
import { settings } from "src/lib/stores/settings";
import { i18n } from "src/lib/stores/i18n";
import { PACKAGE_LIMITS, type PreparedProjectPackage } from "src/lib/projectFiles/package";
import { PackageSelectionError } from "src/lib/projectFiles/packagePolicy";
import type { ProjectPackageService } from "./packageService";
import type { PreparedPackageShare } from "src/lib/projectFiles/packageShare";

class PackageFilePicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly service: ProjectPackageService, private readonly choose: (file: TFile) => void) {
    super(app); this.containerEl.addClass("ppp-modal");
  }
  getItems(): TFile[] { return this.app.vault.getFiles().filter(file => this.service.eligible(file.path)); }
  getItemText(file: TFile): string { return file.path; }
  onChooseItem(file: TFile): void { this.choose(file); }
}

class PackageGroupPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private readonly items: string[], private readonly choose: (value: string) => void) { super(app); this.containerEl.addClass("ppp-modal"); }
  getItems(): string[] { return this.items; }
  getItemText(item: string): string { return item; }
  onChooseItem(item: string): void { this.choose(item); }
}

/** Native scrolling and explicit preview; no archive is written merely by opening a picker. */
export class ProjectPackageModal extends Modal {
  private alive = false;
  private picker: { open(): void; close(): void } | undefined;
  constructor(app: App, private readonly service: ProjectPackageService, private readonly initialProjectId?: string) {
    super(app); this.containerEl.addClass("ppp-modal");
  }
  onOpen(): void {
    this.alive = true;
    const t = (key: string) => get(i18n).t("project-package." + key);
    const failure = (error: unknown, fallback: string) => error instanceof PackageSelectionError
      ? error.code === "settings-unconfirmed" ? get(i18n).t("project-files.waiting") : t("selection-" + error.code)
      : t(fallback);
    this.setTitle(t("title"));
    const { body, actions } = createTransferLayout(this.contentEl, "ppp-package-wizard");
    actions.hidden = true;
    body.createEl("p", { text: t("description") });
    const projects = [...get(settings).projects, ...get(settings).archives];
    if (!projects.length) { body.createEl("p", { text: t("empty") }); return; }
    if (this.initialProjectId && !projects.some(project => project.id === this.initialProjectId)) {
      body.createEl("p", { text: get(i18n).t("project-manager.project-missing"), attr: { role: "alert" } }); return;
    }
    let projectId = this.initialProjectId ?? projects[0]!.id, prepared: PreparedProjectPackage | undefined, busy = false, saved = false;
    const paths = new Set<string>();
    const projectRow = new Setting(body).setName(t("project"));
    const select = projectRow.controlEl.createEl("select", { attr: { "aria-label": t("project") } });
    const archived = new Set(get(settings).archives.map(project => project.id));
    for (const project of projects) select.createEl("option", { value: project.id,
      text: project.name + (archived.has(project.id) ? " · " + get(i18n).t("project-files.archived") : "") });
    select.value = projectId;
    const modeRow = new Setting(body).setName(t("selection-mode"));
    const mode = modeRow.controlEl.createEl("select", { attr: { "aria-label": t("selection-mode") } });
    for (const key of ["manual", "project-files", "settings-only"]) mode.createEl("option", { value: key, text: t(key) });
    mode.value = "manual";
    const describeMode = () => modeRow.setDesc(t(mode.value + "-description"));
    describeMode();
    const attachmentSection = body.createDiv();
    const attachmentRow = new Setting(attachmentSection).setName(t("include-attachments"));
    let includeAttachments = false, attachments: import("obsidian").ToggleComponent;
    const groupSection = body.createDiv({ cls: "ppp-transfer-file-options" });
    const groupControls = new Setting(groupSection).setName(get(i18n).t("project-manager.include-files"));
    const chosen = groupSection.createDiv();
    const preview = body.createDiv({ cls: "ppp-transfer-review", attr: { tabindex: "-1" } });
    const receiptLine = body.createEl("p", { cls: "ppp-transfer-status", attr: { tabindex: "-1" } });
    const result = body.createEl("p", { cls: "ppp-transfer-status", attr: { role: "status", "aria-live": "polite" } });
    const saveRow = new Setting(actions);
    const shareRow = actions.createDiv();
    let sharing: PreparedPackageShare | undefined;
    let updateButtons = () => {};
    const invalidate = () => {
      prepared = undefined; saved = false; sharing = undefined; shareRow.empty(); preview.empty();
      receiptLine.textContent = ""; result.textContent = ""; updateButtons();
    };
    const renderFiles = () => {
      chosen.empty();
      for (const path of paths) new Setting(chosen).setName(path).addButton(button => button.setButtonText(t("remove")).setDisabled(busy).onClick(() => {
        if (busy) return; paths.delete(path); invalidate(); renderFiles();
      }));
    };
    let selectionRevision = 0;
    const retirePicker = () => { selectionRevision++; this.picker?.close(); this.picker = undefined; };
    select.addEventListener("change", () => { if (busy) return; retirePicker(); projectId = select.value; paths.clear(); includeAttachments = false; attachments.setValue(false); invalidate(); renderFiles(); });
    mode.addEventListener("change", () => { if (!busy) { describeMode(); retirePicker(); invalidate(); renderFiles(); } });
    attachmentRow.addToggle(control => {
      attachments = control;
      control.toggleEl.setAttribute("aria-label", t("include-attachments"));
      control.onChange(value => { if (!busy) { includeAttachments = value; invalidate(); } });
    });
    let addButton: import("obsidian").ButtonComponent, previewButton: import("obsidian").ButtonComponent, saveButton: import("obsidian").ButtonComponent;
    const groupButtons: import("obsidian").ButtonComponent[] = [];
    updateButtons = () => {
      select.disabled = busy; mode.disabled = busy;
      actions.hidden = saved && !shareRow.childElementCount;
      attachments.setDisabled(busy || mode.value !== "project-files");
      attachmentSection.hidden = mode.value !== "project-files";
      groupSection.hidden = mode.value === "settings-only";
      for (const button of groupButtons) button.setDisabled(busy || mode.value === "settings-only");
      addButton?.setDisabled(busy || mode.value === "settings-only" || paths.size >= PACKAGE_LIMITS.files - 2);
      previewButton?.setDisabled(busy);
      saveButton?.setDisabled(busy || !prepared || saved);
      previewButton?.buttonEl.toggleAttribute("hidden", !!prepared);
      saveButton?.buttonEl.toggleAttribute("hidden", !prepared || saved);
    };
    const addGroup = (kind: "folder" | "tag") => {
      if (busy || !this.alive) return;
      try {
        const available = this.app.vault.getFiles().filter(file => this.service.eligible(file.path));
        const tags = (file: TFile) => {
          if (file.extension !== "md") return [];
          const cache = this.app.metadataCache.getFileCache(file);
          if (!cache) throw new Error("metadata not ready");
          return getAllTags(cache) ?? [];
        };
        const groups = new Set<string>();
        for (const file of available) {
          if (kind === "tag") for (const tag of tags(file)) groups.add(tag);
          else {
            const parts = file.path.split("/"); parts.pop();
            for (let i = 1; i <= parts.length; i++) groups.add(parts.slice(0, i).join("/"));
          }
        }
        retirePicker();
        const revision = selectionRevision;
        this.picker = new PackageGroupPicker(this.app, [...groups].sort(), value => {
          if (!this.alive || busy || revision !== selectionRevision) return;
          try {
            // Reacquire membership after the picker closes; never use stale file
            // objects or silently truncate a group at the archive limit.
            const selected = this.app.vault.getFiles().filter(file => this.service.eligible(file.path) &&
              (kind === "folder" ? file.path.startsWith(value + "/") : tags(file).includes(value))).map(file => file.path);
            const next = new Set([...paths, ...selected]);
            if (next.size > PACKAGE_LIMITS.files - 2) { result.textContent = t("limits"); return; }
            for (const path of next) paths.add(path);
            invalidate(); renderFiles();
          } catch { result.textContent = t("failed"); }
        });
        this.picker.open();
      } catch { result.textContent = t("failed"); }
    };
    for (const kind of ["folder", "tag"] as const) groupControls.addButton(button => {
      groupButtons.push(button);
      button.setButtonText(get(i18n).t("project-manager.include-" + kind)).onClick(() => addGroup(kind));
    });
    groupControls.addButton(button => {
      addButton = button;
      button.setButtonText(t("add-file")).onClick(() => {
        if (busy) return;
        retirePicker();
        const revision = selectionRevision;
        this.picker = new PackageFilePicker(this.app, this.service, file => {
          if (!this.alive || busy || revision !== selectionRevision || paths.size >= PACKAGE_LIMITS.files - 2) return;
          paths.add(file.path); invalidate(); renderFiles();
        });
        this.picker.open();
      });
    });
    saveRow.addButton(button => {
      previewButton = button;
      button.buttonEl.classList.add("mod-cta");
      button.setButtonText(t("preview")).onClick(async () => {
        if (busy) return;
        busy = true; invalidate(); renderFiles(); updateButtons(); result.textContent = get(i18n).t("project-manager.working");
        try {
          const selected = mode.value === "settings-only" ? [] : [...paths];
          const capture = mode.value === "project-files" ? await this.service.prepare(projectId, selected, { attachments: includeAttachments }) : await this.service.prepare(projectId, selected);
          if (!this.alive) return;
          prepared = capture;
          const manifest = capture.manifest;
          const payloads = manifest.files.flatMap(file => file.role !== "project" && file.sourcePath ? [{ path: file.sourcePath, role: file.role }] : []);
          preview.createEl("p", { text: get(i18n).t("project-package.summary", { projects: manifest.projects.length, files: payloads.length, bytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0) }) });
          if (payloads.length) {
            const content = preview.createEl("details");
            content.createEl("summary", { text: get(i18n).t("project-package.show-selection", { count: payloads.length }) });
            const selectedFiles = content.createEl("ul");
            for (const file of payloads) selectedFiles.createEl("li", { text: `${file.path} · ${t(paths.has(file.path) ? "selection-manual" : file.role === "attachment" ? "selection-attachment" : "selection-project")}` });
          }
          const list = preview.createEl("ul");
          for (const project of manifest.projects) list.createEl("li", { text: project.name });
          const missing = manifest.dependencies.filter(dependency => !dependency.resolved);
          if (missing.length) {
            preview.createEl("p", { text: t("missing") });
            for (const dependency of missing) list.createEl("li", { text: dependency.reference });
          }
        } catch (error) {
          if (this.alive) preview.textContent = failure(error, mode.value === "project-files" ? "project-files-unavailable" : "failed");
        }
        finally { busy = false; if (this.alive) { result.textContent = ""; renderFiles(); updateButtons(); preview.focus(); } }
      });
    });
    saveRow.addButton(button => {
      saveButton = button;
      button.buttonEl.classList.add("mod-cta");
      button.setButtonText(t("save")).onClick(async () => {
        if (busy || !prepared || saved) return;
        busy = true; renderFiles(); updateButtons();
        try {
          const receipt = await this.service.save(prepared);
          if (this.alive) {
            saved = true;
            receiptLine.textContent = get(i18n).t("project-package.saved", { path: receipt.path });
            sharing = undefined; shareRow.empty();
            try { sharing = await this.service.prepareShare(receipt.path, receipt.sha256); } catch { /* The saved ZIP remains available through the filesystem. */ }
            if (!this.alive) return;
            if (!sharing?.available()) { result.textContent = t("share-unavailable"); return; }
            new Setting(shareRow).addButton(button => button.setButtonText(t("share")).setCta().onClick(() => {
              if (busy || !this.alive || !sharing) return;
              // Invoke synchronously in this click; all archive I/O was completed above.
              const operation = sharing.share(); busy = true; button.setDisabled(true); updateButtons(); result.textContent = t("sharing");
              void operation.then(outcome => { if (this.alive) result.textContent = t(outcome === "shared" ? "shared" : "share-" + outcome); })
                .finally(() => { busy = false; if (this.alive) { button.setDisabled(!sharing?.available()); updateButtons(); } });
            }));
          }
        } catch (error) { if (this.alive) { prepared = undefined; result.textContent = failure(error, "failed"); } }
        finally { busy = false; if (this.alive) { renderFiles(); updateButtons(); if (saved) receiptLine.focus(); } }
      });
    });
    updateButtons();
    const limits = body.createEl("details", { cls: "ppp-transfer-disclosure" });
    limits.createEl("summary", { text: t("archive-limits") });
    limits.createEl("p", { text: t("limits") });
  }
  onClose(): void {
    this.alive = false; this.service.dispose(); this.picker?.close(); this.picker = undefined; this.contentEl.empty();
  }
}
