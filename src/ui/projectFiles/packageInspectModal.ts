import { Setting, TFile, TFolder, type App, type ButtonComponent } from "obsidian";
import { createTransferLayout, ProjectTransferModal as Modal, ProjectTransferSuggestModal as FuzzySuggestModal } from "./transferModal";
import { get } from "svelte/store";
import { i18n } from "src/lib/stores/i18n";
import { PackageInspectionError } from "src/lib/projectFiles/packagePolicy";
import type { ProjectPackageService } from "./packageService";
import { settings } from "src/lib/stores/settings";
import type { ConfigPathChoice } from "src/lib/projectFiles/packagePathBindings";
import { ProjectPackageBindingsModal } from "./packageBindingsModal";
import { ProjectPackageScopesModal } from "./packageScopesModal";
import type { PackageScopeChoice } from "src/lib/projectFiles/packageScopeChoices";
import { createPackagePathGuard } from "src/lib/projectFiles/packagePathPolicy";
import { configuredCopyRoots } from "src/lib/projectFiles/paths";

class PackageArchivePicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly choose: (file: TFile) => Promise<void>) {
    super(app); this.containerEl.addClass("ppp-modal");
  }
  getItems(): TFile[] { return this.app.vault.getFiles().filter(file => /\.zip$/i.test(file.path)); }
  getItemText(file: TFile): string { return file.path; }
  onChooseItem(file: TFile): void { void this.choose(file); }
}

class DestinationFolderPicker extends FuzzySuggestModal<TFolder> {
  constructor(app: App, private readonly choose: (path: string) => void) { super(app); this.containerEl.addClass("ppp-modal"); }
  getItems(): TFolder[] {
    const guard = createPackagePathGuard(this.app.vault.configDir, configuredCopyRoots(get(settings).preferences.projectFiles));
    return this.app.vault.getAllLoadedFiles().filter((file): file is TFolder => {
      if (!(file instanceof TFolder) || file.isRoot()) return false;
      try { guard(file.path); return true; } catch { return false; }
    });
  }
  getItemText(file: TFolder): string { return file.path; }
  onChooseItem(file: TFolder): void { this.choose(file.path); }
}

/** Integrity preview and explicit preparation, including an empty vault with no copy root. */
export class ProjectPackageInspectModal extends Modal {
  private alive = false;
  private picker: PackageArchivePicker | undefined;
  private folderPicker: DestinationFolderPicker | undefined;
  private editor: ProjectPackageBindingsModal | undefined;
  private scopeEditor: ProjectPackageScopesModal | undefined;
  private reportedClose = false;
  constructor(app: App, private readonly service: ProjectPackageService, private readonly afterClose?: () => void, private readonly openProject?: (id: string) => void) {
    super(app); this.containerEl.addClass("ppp-modal");
  }
  onOpen(): void {
    this.reportedClose = false;
    this.alive = true;
    const t = (key: string) => get(i18n).t("package-inspect." + key);
    this.setTitle(t("wizard-title"));
    const { body, actions } = createTransferLayout(this.contentEl, "ppp-import-wizard");
    body.classList.add("ppp-import-body");
    actions.classList.add("ppp-import-actions");
    body.createEl("p", { text: t("description") });
    const controls = new Setting(body);
    const status = body.createEl("p", { cls: "ppp-transfer-status", attr: { role: "status", "aria-live": "polite" } });
    const details = body.createDiv({ cls: "ppp-transfer-review" });
    const destinationSection = body.createDiv();
    const pathControls = new Setting(destinationSection).setName(t("destination"));
    const pathDetails = body.createDiv({ cls: "ppp-transfer-review", attr: { tabindex: "-1" } });
    const installActions = actions.createDiv();
    let busy = false;
    let destination = "";
    let choices: readonly ConfigPathChoice[] = [];
    let scopeChoices: readonly PackageScopeChoice[] = [];
    let keepArchive = true;
    let keepArchiveControl: import("obsidian").ToggleComponent | undefined;
    let target: { path: string; hash: string; root: string; prepared?: boolean } | undefined;
    let stageButton: import("obsidian").ButtonComponent;
    let chooseButton: import("obsidian").ButtonComponent;
    let pathButton: import("obsidian").ButtonComponent;
    let destinationInput: import("obsidian").TextComponent;
    let destinationButton: ButtonComponent;
    let bindingButton: import("obsidian").ButtonComponent | undefined;
    let scopeButton: import("obsidian").ButtonComponent | undefined;
    let installButton: import("obsidian").ButtonComponent | undefined;
    const recoveryButtons: import("obsidian").ButtonComponent[] = [];
    const recoveryBody = body.createDiv();
    const recoveryReport = body.createDiv();
    const renderRecovery = () => {
      recoveryBody.empty(); recoveryButtons.length = 0;
      const pending = get(settings).preferences.projectFiles?.pendingImport;
      if (!pending) return;
      const inspection = pending.phase === "note-inspection";
      new Setting(recoveryBody).setName(t("recovery-title")).setDesc(t(inspection ? "inspection-recovery-description" : "recovery-description"));
      for (const mode of inspection ? ["rollback"] as const : ["resume", "rollback"] as const) new Setting(recoveryBody).addButton(control => {
        recoveryButtons.push(control);
        control.setButtonText(t(inspection ? "reset-preparation" : mode)).onClick(async () => {
          if (busy) return;
          busy = true; refresh(); status.textContent = t("recovering");
          try {
            const result = await this.service.recover(mode, pending.id);
            if (this.alive) {
              recoveryReport.empty();
              status.textContent = "preparationReset" in result ? t("preparation-reset") : "retained" in result ? get(i18n).t("package-inspect.rolled-back", { recovered: result.recovered.length, retained: result.retained.length }) : t("installed");
              if ("retained" in result) {
                const report = recoveryReport.createEl("details");
                report.createEl("summary", { text: t("recovery-files") });
                const list = report.createEl("ul");
                for (const { source, destination } of result.moves) list.createEl("li", { text: source + " → " + destination });
                for (const path of result.retained) list.createEl("li", { text: get(i18n).t("package-inspect.recovery-retained", { path }) });
              }
            }
          } catch { if (this.alive) status.textContent = t("recovery-failed"); }
          finally { busy = false; if (this.alive) { renderRecovery(); refresh(); } }
        });
      });
    };
    const closeEditor = () => { this.editor?.close(); this.editor = undefined; this.scopeEditor?.close(); this.scopeEditor = undefined; };
    const refresh = () => {
      const recovery = !!get(settings).preferences.projectFiles?.pendingImport;
      const hasReceiptAction = !target && installActions.childElementCount > 0;
      actions.hidden = recovery || !target && !hasReceiptAction;
      destinationSection.hidden = recovery || !target;
      advanced.hidden = recovery || !target;
      chooseButton.buttonEl.classList.toggle("mod-cta", !recovery && !target && !hasReceiptAction);
      chooseButton.setDisabled(busy || recovery); stageButton.setDisabled(busy || recovery || !target);
      pathButton.setDisabled(busy || recovery || !target || !destination); destinationInput.setDisabled(busy || recovery || !target);
      destinationButton.setDisabled(busy || recovery || !target);
      pathButton.buttonEl.hidden = recovery || !target || !!installButton;
      bindingButton?.setDisabled(busy);
      scopeButton?.setDisabled(busy);
      installButton?.setDisabled(busy);
      keepArchiveControl?.setDisabled(busy);
      for (const button of recoveryButtons) button.setDisabled(busy || !get(settings).preferences.projectFiles?.pendingImport);
    };
    controls.addButton(button => { chooseButton = button; button.setButtonText(t("choose")).onClick(() => {
      if (busy) return;
      this.picker?.close();
      this.folderPicker?.close(); this.folderPicker = undefined;
      this.picker = new PackageArchivePicker(this.app, async file => {
        if (!this.alive || busy) return;
        keepArchive = true;
        destination = ""; destinationInput.inputEl.value = "";
        busy = true; target = undefined; choices = []; scopeChoices = []; closeEditor(); bindingButton = undefined; scopeButton = undefined; installButton = undefined; installActions.empty(); refresh(); details.empty(); pathDetails.empty(); status.textContent = t("checking");
        try {
          const result = await this.service.inspect(file.path);
          if (!this.alive) return;
          status.textContent = t("verified");
          details.createEl("p", { text: file.path.split("/").at(-1) ?? file.path });
          const projects = details.createEl("ul");
          for (const project of result.manifest.projects) projects.createEl("li", { text: project.name +
            (project.archived ? " · " + get(i18n).t("project-files.archived") : "") });
          const notes = result.manifest.files.filter(item => item.role === "note").length;
          const attachments = result.manifest.files.filter(item => item.role === "attachment").length;
          details.createEl("p", { text: get(i18n).t("package-inspect.wizard-content", { notes, attachments }) });
          if (!notes && !attachments) details.createEl("p", { text: t("wizard-settings-only") });
          else details.createEl("p", { text: t("wizard-all-archive-files") });
          const contents = details.createEl("details");
          contents.createEl("summary", { text: get(i18n).t("package-inspect.wizard-contents", { count: notes + attachments }) });
          const files = contents.createEl("ul");
          for (const item of result.manifest.files) if (item.role !== "project") files.createEl("li", { text: `${item.sourcePath} · ${item.bytes}` });
          const technical = details.createEl("details");
          technical.createEl("summary", { text: t("wizard-technical") });
          const missing = result.manifest.dependencies.filter(item => !item.resolved);
          if (missing.length) {
            details.createEl("p", { text: t("missing") });
            const list = details.createEl("ul");
            for (const dependency of missing) list.createEl("li", { text: dependency.reference });
          }
          technical.createEl("p", { text: "SHA-256: " + result.archiveHash });
          const root = get(settings).preferences.projectFiles?.root ?? "Projects Plus";
          const project = result.manifest.projects.find(item => item.id === result.manifest.rootProjectId) ?? result.manifest.projects[0];
          destination = this.service.suggestDestination(project?.name ?? "Project");
          destinationInput.inputEl.value = destination;
          target = { path: file.path, hash: result.archiveHash, root };
          technical.createEl("p", { text: get(i18n).t("package-inspect.stage-destination", { path: root + "/Incoming/" + result.archiveHash }) });
        } catch (error) {
          if (this.alive) { details.empty(); status.textContent = t(error instanceof PackageInspectionError ? error.code : "read-failed"); }
        } finally { busy = false; if (this.alive) refresh(); }
      });
      this.picker.open();
    }); });
    const advanced = body.createEl("details", { cls: "ppp-transfer-disclosure" });
    advanced.createEl("summary", { text: t("wizard-technical") });
    new Setting(advanced).addButton(button => {
      stageButton = button;
      button.setButtonText(t("stage")).setDisabled(true).onClick(async () => {
        if (busy || !target) return;
        const selected = target;
        busy = true; closeEditor(); bindingButton = undefined; scopeButton = undefined; installButton = undefined; installActions.empty(); refresh(); pathDetails.empty(); status.textContent = t("staging");
        try {
          await this.service.stage(selected.path, selected.hash, selected.root);
          selected.prepared = true;
          if (this.alive) status.textContent = t("wizard-prepared");
        } catch {
          if (this.alive) { target = undefined; status.textContent = t("stage-failed"); }
        } finally { busy = false; if (this.alive) refresh(); }
      });
    });
    const setDestination = (value: string) => {
      if (!this.alive) return;
      if (destination !== value) {
        if (!busy && target && pathDetails.childElementCount) status.textContent = t("binding-changed");
        destination = value; choices = []; scopeChoices = []; closeEditor(); bindingButton = undefined; scopeButton = undefined; installButton = undefined; installActions.empty(); pathDetails.empty();
      }
      if (!busy) refresh();
    };
    pathControls.addText(input => {
      destinationInput = input;
      input.inputEl.setAttribute("aria-label", t("destination"));
      input.setPlaceholder(t("destination-placeholder")).onChange(setDestination);
    }).addButton(button => {
      destinationButton = button;
      button.setButtonText(t("binding-choose-folder")).onClick(() => {
        if (busy || !target) return;
        const pickedFor = target;
        this.folderPicker?.close();
        this.folderPicker = new DestinationFolderPicker(this.app, value => {
          if (!this.alive || busy || target !== pickedFor) return;
          destinationInput.inputEl.value = value;
          setDestination(value);
        });
        this.folderPicker.open();
      });
    });
    new Setting(actions).addButton(button => {
      pathButton = button;
      const run = async (selected: NonNullable<typeof target>, folder: string, nextChoices: readonly ConfigPathChoice[], nextScopes: readonly PackageScopeChoice[]) => {
        if (!this.alive || busy || !target || selected.path !== target.path || selected.hash !== target.hash || folder !== destination) return;
        busy = true; closeEditor(); bindingButton = undefined; scopeButton = undefined; installButton = undefined; installActions.empty(); refresh(); pathDetails.empty(); status.textContent = t("checking-destination");
        try {
          if (!selected.prepared) {
            await this.service.stage(selected.path, selected.hash, selected.root);
            selected.prepared = true;
          }
          const result = await this.service.previewFiles(selected.path, selected.hash, folder, nextChoices, nextScopes, true);
          if (!this.alive) return;
          if (folder !== destination || selected.path !== target?.path || selected.hash !== target?.hash) { status.textContent = t("binding-changed"); return; }
          const config = result.configuration;
          choices = config.choices;
          scopeChoices = result.scopeReview?.choices ?? [];
          const scopesConfirmed = result.scopeReview?.rows.every(row => row.status === "confirmed") === true;
          const canInstall = !result.conflicts.length && !config.issues.length && scopesConfirmed;
          status.textContent = t(canInstall ? "wizard-ready" : "wizard-review-required");
          pathDetails.createEl("p", { text: get(i18n).t("package-inspect.wizard-destination", { path: result.root, notes: result.files.filter(file => file.role === "note").length, attachments: result.files.filter(file => file.role === "attachment").length, configurations: result.configurations.length, conflicts: result.conflicts.length }) });
          const fileDetails = pathDetails.createEl("details");
          fileDetails.createEl("summary", { text: t("files") });
          const list = fileDetails.createEl("ul");
          for (const file of result.files) list.createEl("li", { text: file.source + " → " + file.destination });
          for (const file of result.configurations) list.createEl("li", { text: file.destination });
          if (result.sourceFolders?.length) {
            const sourceList = pathDetails.createEl("ul");
            for (const path of result.sourceFolders) sourceList.createEl("li", { text: get(i18n).t("package-inspect.wizard-empty-folder", { path }) });
          }
          if (result.conflicts.length) {
            pathDetails.createEl("p", { text: t("destination-conflicts") });
            const conflicts = pathDetails.createEl("ul");
            for (const conflict of result.conflicts) conflicts.createEl("li", { text: conflict.destination + " ↔ " + conflict.existing });
          }
          const unchangedLinks = config.choices.filter(choice => choice.origin === "unchanged").length;
          const describeUnchangedLinks = () => get(i18n).t("package-inspect.wizard-unchanged-links", { count: unchangedLinks });
          if (unchangedLinks) pathDetails.createEl("p", { text: describeUnchangedLinks() });
          const technical = pathDetails.createEl("details");
          technical.createEl("summary", { text: t("wizard-technical") });
          technical.createEl("p", { text: get(i18n).t("package-inspect.config-summary", { changes: config.changes.length, issues: config.issues.length, scopes: config.scopes.length }) });
          const short = (value: string) => value.length > 160 ? value.slice(0, 160) + "…" : value;
          const names = new Map(config.projects.map(item => [item.project.id, short(item.project.name)]));
          if (result.coreChecks?.length) {
            const total = result.coreChecks.reduce((sum, item) => sum + item.check.issues.length, 0);
            technical.createEl("p", { text: get(i18n).t("package-inspect.core-summary", { projects: result.coreChecks.length, issues: total }) });
            const diagnostics = technical.createEl("ul"); let shown = 0;
            for (const item of result.coreChecks) for (const issue of item.check.issues) if (shown++ < 32) {
              const row = diagnostics.createEl("li"), points = Array.from(`${short(item.name)}: ${t("core-" + issue.code)} · ${short(issue.location.map(String).join(".")) || "/"}`);
              for (let at = 0; at < points.length; at += 32) {
                row.append(row.ownerDocument.createTextNode(points.slice(at, at + 32).join("")));
                if (at + 32 < points.length) row.createEl("wbr");
              }
            }
            if (total > 32) technical.createEl("p", { text: t("config-more") });
          }
          const changeDetails = pathDetails.createEl("details");
          changeDetails.createEl("summary", { text: get(i18n).t("package-inspect.wizard-changes", { count: config.changes.length }) });
          const changes = changeDetails.createEl("ul");
          const bindingLabels = new Map(config.bindings.map(binding => [JSON.stringify([binding.projectId, binding.location]), binding.purpose]));
          const pageSize = 32;
          let page = 0, previousPage: ButtonComponent | undefined, nextPage: ButtonComponent | undefined;
          const renderChanges = () => {
            changes.empty();
            for (const change of config.changes.slice(page * pageSize, (page + 1) * pageSize)) {
              const purpose = bindingLabels.get(JSON.stringify([change.projectId, change.location])) ??
                (change.location?.at(-1) === "folder" ? "source-folder" : change.location?.[0] === "newNotesFolder" ? "creation-folder" : change.location?.[0] === "excludedNotes" ? "excluded-note" : undefined);
              changes.createEl("li", { text: `${names.get(change.projectId) ?? ""}${purpose ? " · " + t("binding-purpose-" + purpose) : ""}: ${change.source || t("wizard-unset")} → ${change.destination || t("wizard-unset")}` });
            }
            previousPage?.setDisabled(page === 0);
            nextPage?.setDisabled((page + 1) * pageSize >= config.changes.length);
          };
          if (config.changes.length > pageSize) {
            new Setting(changeDetails)
              .addButton(button => { previousPage = button.setButtonText(t("binding-previous")).onClick(() => { page--; renderChanges(); }); })
              .addButton(button => { nextPage = button.setButtonText(t("binding-next")).onClick(() => { page++; renderChanges(); }); });
          }
          renderChanges();
          const issues = pathDetails.createEl("ul");
          for (const issue of config.issues.slice(0, 32)) issues.createEl("li", { text: `${names.get(issue.projectId) ?? ""}: ${t("config-" + issue.code)}${issue.source ? " · " + short(issue.source) : ""}` });
          if (config.scopes.length) {
            pathDetails.createEl("p", { text: t("config-candidates") });
            const scopes = pathDetails.createEl("ul");
            for (const scope of config.scopes.slice(0, 32)) scopes.createEl("li", { text: `${names.get(scope.projectId) ?? ""} · ${t("config-source-" + scope.kind)}: ${short(scope.value) || (scope.kind === "folder" ? "/" : "—")} · ${scope.existingCandidates ?? t("config-uncounted")}` });
          }
          if (Math.max(config.issues.length, config.scopes.length) > 32) pathDetails.createEl("p", { text: t("config-more") });
          if (config.bindings.length || config.choices.length) new Setting(config.issues.length ? pathDetails : technical).addButton(control => {
            bindingButton = control;
            control.setButtonText(t("binding-title")).onClick(() => {
              if (busy || !this.alive) return;
              closeEditor(); this.editor = new ProjectPackageBindingsModal(this.app, result, next => { void run(selected, folder, next, []); }); this.editor.open();
            });
          });
          if (result.scopeReview?.rows.some(row => row.status !== "confirmed")) {
            pathDetails.createEl("p", { text: get(i18n).t("package-inspect.scope-summary", { confirmed: result.scopeReview.rows.filter(row => row.status === "confirmed").length, total: result.scopeReview.rows.length }) });
            new Setting(pathDetails).addButton(control => {
              scopeButton = control;
              control.setButtonText(t("scope-title")).onClick(() => {
                if (busy || !this.alive) return;
                closeEditor(); this.scopeEditor = new ProjectPackageScopesModal(this.app, result, next => { void run(selected, folder, choices, next); }); this.scopeEditor.open();
              });
            });
          }
          if (canInstall) {
            new Setting(pathDetails).setName(t("keep-archive")).setDesc(t("keep-archive-description")).addToggle(control => {
              keepArchiveControl = control; control.setValue(keepArchive).onChange(value => { if (!busy) keepArchive = value; });
            });
            new Setting(installActions).addButton(control => {
              installButton = control;
              control.setButtonText(t("wizard-install")).setCta().onClick(async () => {
                if (busy || !this.alive || folder !== destination || selected.hash !== target?.hash || selected.path !== target?.path) return;
                busy = true; closeEditor(); refresh(); status.textContent = t("installing");
                try {
                  const receipt = await this.service.install(selected.path, selected.hash, folder, choices, scopeChoices, result.confirmation);
                  let archiveKept = false;
                  if (!keepArchive) try { await this.service.trashSource(selected.path, receipt); } catch { archiveKept = true; }
                  if (this.alive) {
                    status.textContent = t(archiveKept ? "installed-archive-kept" : "installed"); target = undefined; details.empty(); pathDetails.empty(); installActions.empty(); installButton = undefined; keepArchiveControl = undefined;
                    const report = pathDetails.createEl("details");
                    report.createEl("summary", { text: t("wizard-applied") });
                    if (unchangedLinks) report.createEl("p", { text: describeUnchangedLinks() });
                    const written = report.createEl("ul");
                    for (const file of result.files) written.createEl("li", { text: file.source + " → " + file.destination });
                    for (const file of receipt.configurations ?? []) written.createEl("li", { text: file.path });
                    if (result.sourceFolders?.length) for (const folder of result.sourceFolders) written.createEl("li", { text: folder });
                    if (config.changes.length) {
                      changeDetails.querySelector("summary")!.textContent = get(i18n).t("package-inspect.wizard-applied-changes", { count: config.changes.length });
                      report.append(changeDetails);
                    }
                    const id = receipt.openProjectId;
                    if (id && this.openProject) new Setting(installActions).addButton(button => button.setButtonText(get(i18n).t("project-manager.open")).setCta().onClick(() => { this.close(); this.openProject?.(id); }));
                  }
                } catch { if (this.alive) { status.textContent = t("wizard-retry"); pathDetails.empty(); installActions.empty(); installButton = undefined; renderRecovery(); } }
                finally { busy = false; if (this.alive) refresh(); }
              });
            });
          }
          if (result.notesNeedInspection) pathDetails.createEl("p", { text: t("note-links-pending") });
        } catch { if (this.alive) { pathDetails.empty(); bindingButton = undefined; scopeButton = undefined; status.textContent = t("destination-failed"); renderRecovery(); } }
        finally { busy = false; if (this.alive) { refresh(); if (pathDetails.childElementCount) pathDetails.focus(); } }
      };
      button.setButtonText(t("wizard-continue")).setCta().setDisabled(true).onClick(() => { if (target && destination) void run(target, destination, choices, scopeChoices); });
    });
    renderRecovery(); refresh();
  }
  onClose(): void {
    this.folderPicker?.close(); this.folderPicker = undefined;
    this.alive = false; this.editor?.close(); this.editor = undefined; this.scopeEditor?.close(); this.scopeEditor = undefined; this.service.dispose(); this.picker?.close(); this.picker = undefined; this.contentEl.empty();
    if (!this.reportedClose) { this.reportedClose = true; this.afterClose?.(); }
  }
}
