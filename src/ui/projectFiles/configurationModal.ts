import { Setting, type App, type TFile } from "obsidian";
import { createTransferLayout, ProjectTransferModal as Modal, ProjectTransferSuggestModal as FuzzySuggestModal } from "./transferModal";
import { get } from "svelte/store";
import { i18n } from "src/lib/stores/i18n";
import { ProjectConfigurationService, type ConfigurationApplyMode, type ConfigurationApplyPreview } from "./configurationService";

type ConfigurationChoice = { file: TFile; name: string };
class ConfigurationPicker extends FuzzySuggestModal<ConfigurationChoice> {
  constructor(app: App, private readonly choices: ConfigurationChoice[], private readonly choose: (path: string) => void) { super(app); this.containerEl.addClass("ppp-modal"); }
  getItems(): ConfigurationChoice[] { return this.choices; }
  getItemText({ file, name }: ConfigurationChoice): string { return `${name || get(i18n).t("project-manager.untitled")} · ${new Date(file.stat.mtime).toLocaleString()}`; }
  renderSuggestion(match: Parameters<FuzzySuggestModal<ConfigurationChoice>["renderSuggestion"]>[0], el: HTMLElement): void {
    super.renderSuggestion(match, el);
    if (this.choices.some(choice => choice !== match.item && this.getItemText(choice) === this.getItemText(match.item))) {
      el.createDiv({ cls: "ppp-configuration-path", text: match.item.file.path });
    }
  }
  onChooseItem(choice: ConfigurationChoice): void { this.choose(choice.file.path); }
}

/** Read-only, paginated diff before explicit application; native modal and one common scroll area. */
export class ProjectConfigurationModal extends Modal {
  private alive = false;
  private picker: ConfigurationPicker | undefined;
  constructor(app: App, private readonly service: ProjectConfigurationService, private readonly mode: ConfigurationApplyMode, private readonly projectId?: string) { super(app); this.containerEl.addClass("ppp-modal"); }
  onOpen(): void {
    this.alive = true;
    const t = (key: string) => get(i18n).t("project-configuration." + key);
    this.setTitle(t(this.mode === "draft" ? "review-changes" : "history"));
    const { body, actions } = createTransferLayout(this.contentEl);
    actions.hidden = true;
    body.createEl("p", { text: t("description") });
    const selector = new Setting(body);
    const status = body.createEl("p", { cls: "ppp-transfer-status", attr: { role: "status", "aria-live": "polite" } }), details = body.createDiv({ cls: "ppp-transfer-review", attr: { tabindex: "-1" } });
    let busy = false, preview: ConfigurationApplyPreview | undefined, page = 0, backup: string | undefined;
    let apply: import("obsidian").ButtonComponent, choose: import("obsidian").ButtonComponent;
    const refreshActions = () => {
      const canApply = !!preview?.changes.length && !backup;
      actions.hidden = !canApply;
      apply.setDisabled(busy || !canApply);
      choose.setDisabled(busy);
      choose.buttonEl.classList.toggle("mod-cta", !canApply);
    };
    const wrap = (element: HTMLElement, text: string) => {
      const points = Array.from(text);
      for (let at = 0; at < points.length; at += 32) { element.append(element.ownerDocument.createTextNode(points.slice(at, at + 32).join(""))); if (at + 32 < points.length) element.createEl("wbr"); }
    };
    const render = () => {
      details.empty(); if (!preview) return;
      details.createEl("p", { text: preview.name });
      details.createEl("p", { text: get(i18n).t("project-configuration.summary", { count: preview.changes.length }) });
      new Setting(details).addButton(button => button.setButtonText(t("open-source")).setDisabled(busy).onClick(() => { if (preview && this.alive && !busy) void this.app.workspace.openLinkText(preview.path, "", "tab", { state: { mode: "source", source: true } }); }));
      if (backup) new Setting(details).addButton(button => button.setButtonText(t("open-backup")).onClick(() => { if (backup && this.alive) void this.app.workspace.openLinkText(backup, "", "tab", { state: { mode: "source", source: true } }); }));
      const list = details.createEl("ul", { cls: "ppp-configuration-changes" });
      for (const change of preview.changes.slice(page * 20, (page + 1) * 20)) {
        const row = list.createEl("li"); wrap(row.createEl("strong"), change.location.map(String).join(" / ") || "/");
        wrap(row.createEl("p"), t("before-label") + " · " + change.before);
        wrap(row.createEl("p"), t(backup ? "applied-label" : "after-label") + " · " + change.after);
      }
      if (preview.changes.length > 20) new Setting(details).addButton(button => button.setButtonText(get(i18n).t("package-inspect.binding-previous")).setDisabled(busy || !page).onClick(() => { if (!busy && page) { page--; render(); } }))
        .addButton(button => button.setButtonText(get(i18n).t("package-inspect.binding-next")).setDisabled(busy || (page + 1) * 20 >= preview!.changes.length).onClick(() => { if (!busy && preview && (page + 1) * 20 < preview.changes.length) { page++; render(); } }));
    };
    selector.addButton(button => {
      choose = button; button.setButtonText(t("choose")).onClick(async () => {
        if (busy || !this.alive) return;
        busy = true; choose.setDisabled(true);
        let options: ConfigurationChoice[];
        try { options = await this.service.choices(this.mode, this.projectId); }
        catch { if (this.alive) status.textContent = t("failed"); return; }
        finally { busy = false; if (this.alive) choose.setDisabled(false); }
        if (!this.alive) return;
        if (!options.length) { status.textContent = t("no-files"); return; }
        this.picker?.close(); this.picker = new ConfigurationPicker(this.app, options, path => {
          if (busy || !this.alive) return;
          busy = true; preview = undefined; backup = undefined; details.empty(); refreshActions(); status.textContent = t("checking");
          void this.service.preview(path, this.mode).then(result => {
            if (this.projectId !== undefined && result.projectId !== this.projectId) throw Error("configuration belongs to another project");
            if (this.alive) { preview = result; page = 0; status.textContent = t(result.changes.length ? "review" : "no-changes"); }
          })
            .catch(() => { if (this.alive) status.textContent = t("failed"); }).finally(() => {
              busy = false; if (this.alive) { render(); refreshActions(); if (preview) details.focus(); }
            });
        }); this.picker.open();
      });
    });
    new Setting(actions).addButton(button => {
      apply = button; button.setButtonText(t("apply")).setCta().setDisabled(true).onClick(async () => {
        if (!this.alive || busy || !preview?.changes.length || backup) return;
        const expected = preview; busy = true; choose.setDisabled(true); apply.setDisabled(true); render(); status.textContent = t("applying");
        try {
          const receipt = await this.service.apply(expected);
          if (this.alive) { status.textContent = get(i18n).t(receipt.copyUpdated ? "project-configuration.applied" : "project-configuration.applied-copy-pending", { path: receipt.backup }); backup = receipt.backup; }
        } catch { if (this.alive) { status.textContent = t("failed"); preview = undefined; details.empty(); } }
        finally { busy = false; if (this.alive) { refreshActions(); render(); } }
      });
    });
    refreshActions();
  }
  onClose(): void { this.alive = false; this.service.dispose(); this.picker?.close(); this.picker = undefined; this.contentEl.empty(); }
}
