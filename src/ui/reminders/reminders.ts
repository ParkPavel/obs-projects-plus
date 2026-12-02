import { Notice, Platform, Setting, TFile, type App, type Plugin } from "obsidian";
import { get } from "svelte/store";
import { loadAppLocal, saveAppLocal } from "src/lib/appStorage";
import { readReminders, transitionReminders, type LocalReminder } from "src/lib/reminders/localReminders";
import { i18n } from "src/lib/stores/i18n";
import DateField from "src/ui/components/fields/DateField.svelte";
import { createTransferLayout, ProjectTransferModal } from "src/ui/projectFiles/transferModal";

const storageKey = "local-reminders.v1";
const bannerKey = "reminders.desktop-banners";
const services = new WeakMap<App, Reminders>();

function t(key: string) {
  return get(i18n).t(`reminders.${key}`);
}

export function installReminders(plugin: Plugin): void {
  const { app } = plugin;
  const reminders = new Reminders(app);
  services.set(app, reminders);
  const view = app.workspace.containerEl.ownerDocument.defaultView;
  if (view) {
    plugin.registerInterval(view.setInterval(() => reminders.tick(true), 5000));
    plugin.registerDomEvent(view, "focus", () => reminders.tick(true));
    plugin.registerDomEvent(view.document, "visibilitychange", () => {
      if (!view.document.hidden) reminders.tick(true);
    });
  }
  plugin.registerEvent(app.vault.on("rename", (file, oldPath) => reminders.rename(oldPath, file.path)));
  plugin.registerEvent(app.vault.on("delete", file => reminders.removeTree(file.path)));
  plugin.register(() => { reminders.close(); services.delete(app); });
  reminders.tick(false);
}

export function openNoteReminder(app: App, file: TFile): void {
  services.get(app)?.edit(file);
}

export function openReminders(app: App): void {
  services.get(app)?.centre();
}

class Reminders {
  private records = readReminders(loadAppLocal(storageKey));
  private dialog: ReminderDialog | undefined;

  constructor(readonly app: App) {}

  get rows(): readonly LocalReminder[] { return this.records; }

  private save(rows: LocalReminder[]): void {
    saveAppLocal(storageKey, JSON.stringify(rows));
    this.records = rows;
  }

  schedule(file: TFile, at: number): boolean {
    if (this.app.vault.getAbstractFileByPath(file.path) !== file || !Number.isFinite(at) || at <= Date.now()) return false;
    const others = this.records.filter(row => row.path !== file.path);
    if (others.length >= 500) return false;
    this.save([...others, { path: file.path, at, state: "scheduled" }]);
    return true;
  }

  cancel(path: string): void {
    this.save(this.records.filter(row => row.path !== path));
  }

  removeTree(path: string): void {
    const rows = this.records.filter(row => row.path !== path && !row.path.startsWith(path + "/"));
    if (rows.length !== this.records.length) this.save(rows);
  }

  rename(before: string, after: string): void {
    const matching = (path: string) => path === before || path.startsWith(before + "/");
    if (!this.records.some(row => matching(row.path))) return;
    this.save(this.records.map(row => matching(row.path) ? { ...row, path: after + row.path.slice(before.length) } : row));
  }

  tick(canDeliver: boolean): void {
    const current = transitionReminders(this.records, Date.now(), canDeliver);
    if (!current.changed) return;
    this.save(current.rows);
    for (const rule of current.deliver) {
      const file = this.app.vault.getAbstractFileByPath(rule.path);
      if (!(file instanceof TFile)) continue;
      new Notice(get(i18n).t("reminders.due-note", { note: file.basename }));
      if (loadAppLocal(bannerKey) === "true") this.banner();
    }
    this.dialog?.refreshCentre();
  }

  private banner(): boolean {
    if (!Platform.isDesktop || typeof Notification === "undefined" || Notification.permission !== "granted") return false;
    try {
      new Notification(t("due"), { body: t("open-centre") });
      return true;
    } catch {
      return false;
    }
  }

  async tryDesktopBanner(): Promise<boolean> {
    if (!Platform.isDesktop || typeof Notification === "undefined") return false;
    try {
      if (Notification.permission !== "granted" && await Notification.requestPermission() !== "granted") return false;
      if (!this.banner()) return false;
      saveAppLocal(bannerKey, "true");
      return true;
    } catch {
      return false;
    }
  }

  private show(file?: TFile): void {
    this.close();
    this.dialog = new ReminderDialog(this, file);
    this.dialog.open();
  }

  edit(file: TFile): void { this.show(file); }
  centre(): void { this.show(); }
  close(): void { this.dialog?.close(); this.dialog = undefined; }
}

class ReminderDialog extends ProjectTransferModal {
  private field: (DateField & { commitDraft(): boolean }) | undefined;
  private centreBody: HTMLElement | undefined;

  constructor(private readonly reminders: Reminders, private readonly file?: TFile) {
    super(reminders.app);
  }

  onOpen(): void {
    this.setTitle(t(this.file ? "edit" : "centre"));
    const { body, actions } = createTransferLayout(this.contentEl);
    new Setting(actions).addButton(button => button.setButtonText(get(i18n).t("common.cancel")).onClick(() => this.close()));
    if (this.file) {
      this.renderEditor(this.file, body, actions);
      return;
    }
    this.centreBody = body;
    this.refreshCentre();
  }

  refreshCentre(): void {
    const body = this.centreBody;
    if (!body) return;
    body.empty();
    body.createEl("p", { text: t("local-delivery") });
    if (Platform.isDesktop) {
      const status = body.createEl("p", { attr: { role: "status" } });
      new Setting(body).setName(t("banner")).addButton(button => button.setButtonText(t("test-banner")).onClick(() => {
        button.setDisabled(true);
        void this.reminders.tryDesktopBanner().then(ok => {
          status.textContent = t(ok ? "banner-enabled" : "banner-unavailable");
          button.setDisabled(false);
        });
      })).addButton(button => button.setButtonText(t("disable-banner")).onClick(() => {
        saveAppLocal(bannerKey, "false");
        status.textContent = t("banner-disabled");
      }));
    }
    if (!this.reminders.rows.length) body.createEl("p", { text: t("empty") });
    const rows = [...this.reminders.rows].sort((first, second) => first.at - second.at);
    for (const row of rows) {
      new Setting(body).setName(row.path).setDesc(`${new Date(row.at).toLocaleString()} · ${t(row.state)}`)
        .addButton(button => button.setButtonText(t("open-note")).onClick(() => {
          const file = this.app.vault.getAbstractFileByPath(row.path);
          if (!(file instanceof TFile)) return;
          this.close();
          void this.app.workspace.getLeaf(false).openFile(file);
        })).addButton(button => button.setButtonText(t("remove")).onClick(() => {
          this.reminders.cancel(row.path);
          this.refreshCentre();
        }));
    }
  }

  private renderEditor(file: TFile, body: HTMLElement, actions: HTMLElement): void {
    const existing = this.reminders.rows.find(row => row.path === file.path);
    body.createEl("p", { text: file.path });
    body.createEl("p", { text: t("local-delivery") });
    let chosen: Date | null = existing ? new Date(existing.at) : null;
    const row = new Setting(body).setName(t("time"));
    this.field = new DateField({ target: row.controlEl, props: {
      value: chosen,
      required: true,
      withTime: true,
      ariaLabel: t("time"),
    } }) as DateField & { commitDraft(): boolean };
    this.field.$on("change", (event: CustomEvent<Date | null>) => { chosen = event.detail; });
    const status = body.createEl("p", { attr: { role: "status" } });
    const buttons = new Setting(actions).addButton(button => button.setButtonText(t("save")).setCta().onClick(() => {
      if (!this.field?.commitDraft() || !chosen || !this.reminders.schedule(file, chosen.getTime())) {
        status.textContent = t("save-error");
        return;
      }
      this.close();
    }));
    if (existing) buttons.addButton(button => button.setButtonText(t("remove")).onClick(() => {
      this.reminders.cancel(file.path);
      this.close();
    }));
  }

  onClose(): void {
    this.field?.$destroy();
    this.field = undefined;
    this.centreBody = undefined;
    this.contentEl.empty();
  }
}
