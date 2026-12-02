import { getFrontMatterInfo, Notice, parseYaml, Platform, Setting, TFile, type App, type Plugin } from "obsidian";
import { get } from "svelte/store";
import { loadAppLocal, saveAppLocal } from "src/lib/appStorage";
import { readReminders, reconcileEventReminder, transitionReminders, type LocalReminder } from "src/lib/reminders/localReminders";
import { eventStart, validEventBinding, type EventTimeMapping, type EventReminderBinding } from "src/lib/reminders/eventTime";
import { toNumber } from "src/lib/engine/numeric";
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
  if (app.metadataCache) plugin.registerEvent(app.metadataCache.on("changed", (file, data) => reminders.eventChanged(file, data)));
  app.workspace.onLayoutReady?.(() => void reminders.restoreEventTimes());
  plugin.register(() => { reminders.dispose(); services.delete(app); });
  reminders.tick(false);
}

export function openNoteReminder(app: App, file: TFile, event?: EventTimeMapping): void {
  services.get(app)?.edit(file, event);
}

export function openReminders(app: App): void {
  services.get(app)?.centre();
}

class Reminders {
  private records = readReminders(loadAppLocal(storageKey));
  private readonly checking = new WeakSet<LocalReminder>();
  private checkingDueEvents = false;
  private alive = true;
  private dialog: ReminderDialog | undefined;

  constructor(readonly app: App) {}

  get rows(): readonly LocalReminder[] { return this.records; }

  private save(rows: LocalReminder[]): void {
    saveAppLocal(storageKey, JSON.stringify(rows));
    this.records = rows;
  }

  schedule(file: TFile, at: number, event?: EventReminderBinding): boolean {
    if (this.app.vault.getAbstractFileByPath(file.path) !== file || !Number.isFinite(at) || at <= Date.now()) return false;
    const others = this.records.filter(row => row.path !== file.path);
    if (others.length >= 500) return false;
    this.save([...others, { path: file.path, at, state: "scheduled", ...(event && { event }) }]);
    return true;
  }

  async scheduleEvent(file: TFile, binding: EventReminderBinding, isCurrent: () => boolean): Promise<boolean> {
    if (!validEventBinding(binding)) return false;
    try {
      const start = this.readEvent(binding, await this.app.vault.read(file));
      return this.alive && isCurrent() && start !== undefined && this.schedule(file, start - binding.beforeMinutes * 60000, binding);
    } catch { return false; }
  }

  private readEvent(mapping: EventTimeMapping, content: string): number | undefined {
    try {
      const { exists, frontmatter } = getFrontMatterInfo(content);
      const data: unknown = exists ? parseYaml(frontmatter) : undefined;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      return eventStart(mapping, data as Record<string, unknown>);
    } catch { return undefined; }
  }

  private replaceEvent(before: LocalReminder, after: LocalReminder): void {
    if (!this.alive || before === after || !this.records.includes(before)) return;
    this.save(this.records.map(rule => rule === before ? after : rule));
    this.dialog?.refreshCentre();
  }

  eventChanged(file: TFile, data: string): void {
    const rule = this.records.find(row => row.path === file.path);
    if (!rule?.event) return;
    this.replaceEvent(rule, reconcileEventReminder(rule, this.readEvent(rule.event, data), Date.now()));
  }

  async restoreEventTimes(): Promise<void> {
    for (const rule of this.records) {
      if (!this.alive) return;
      if (rule.event) await this.checkEvent(rule, false);
    }
  }

  private async checkEvent(rule: LocalReminder, canDeliver: boolean): Promise<void> {
    const binding = rule.event;
    if (!binding || this.checking.has(rule) || !this.alive) return;
    const file = this.app.vault.getAbstractFileByPath(rule.path);
    if (!(file instanceof TFile)) {
      this.replaceEvent(rule, reconcileEventReminder(rule, undefined, Date.now()));
      return;
    }
    this.checking.add(rule);
    try {
      // Read the note before delivering. A dirty metadata cache after drag,
      // sync or restart must never cause an alert at the previous event time.
      const content = await this.app.vault.read(file);
      if (!this.alive || !this.records.includes(rule) || file.path !== rule.path ||
          this.app.vault.getAbstractFileByPath(rule.path) !== file) return;
      const now = Date.now();
      const updated = reconcileEventReminder(rule, this.readEvent(binding, content), now);
      const result = transitionReminders([updated], now, canDeliver);
      this.replaceEvent(rule, result.rows[0] ?? updated);
      if (result.deliver.length) this.deliver(file);
    } catch {
      // A temporary read failure postpones delivery until the next verification.
    } finally {
      this.checking.delete(rule);
    }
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
    const now = Date.now();
    void this.checkDueEvents(now, canDeliver);
    const current = transitionReminders(this.records, now, canDeliver, rule => !rule.event);
    if (!current.changed) return;
    this.save(current.rows);
    for (const rule of current.deliver) {
      const file = this.app.vault.getAbstractFileByPath(rule.path);
      if (!(file instanceof TFile)) continue;
      this.deliver(file);
    }
    this.dialog?.refreshCentre();
  }

  private async checkDueEvents(now: number, canDeliver: boolean): Promise<void> {
    if (this.checkingDueEvents) return;
    this.checkingDueEvents = true;
    try {
      for (const rule of this.records) {
        if (rule.event && !rule.unavailable && rule.state === "scheduled" && rule.at <= now) {
          await this.checkEvent(rule, canDeliver);
        }
      }
    } finally {
      this.checkingDueEvents = false;
    }
  }

  private deliver(file: TFile): void {
    new Notice(get(i18n).t("reminders.due-note", { note: file.basename }));
    if (loadAppLocal(bannerKey) === "true") this.banner();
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

  private show(file?: TFile, event?: EventTimeMapping): void {
    this.close();
    this.dialog = new ReminderDialog(this, file, event);
    this.dialog.open();
  }

  edit(file: TFile, event?: EventTimeMapping | null): void {
    this.show(file, event === null ? undefined : event ?? this.rows.find(row => row.path === file.path)?.event);
  }
  centre(): void { this.show(); }
  close(): void { this.dialog?.close(); this.dialog = undefined; }
  dispose(): void { this.alive = false; this.close(); }
}

class ReminderDialog extends ProjectTransferModal {
  private field: (DateField & { commitDraft(): boolean }) | undefined;
  private centreBody: HTMLElement | undefined;

  constructor(private readonly reminders: Reminders, private readonly file?: TFile, private readonly event?: EventTimeMapping) {
    super(reminders.app);
  }

  onOpen(): void {
    this.setTitle(t(this.file ? "edit" : "centre"));
    const { body, actions } = createTransferLayout(this.contentEl);
    new Setting(actions).addButton(button => button.setButtonText(get(i18n).t("common.cancel")).onClick(() => this.close()));
    if (this.file) {
      if (this.event) this.renderEventEditor(this.file, this.event, body, actions);
      else this.renderEditor(this.file, body, actions);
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
      const description = row.unavailable ? t("event-unavailable") : `${new Date(row.at).toLocaleString()} · ${t(row.state)}`;
      new Setting(body).setName(row.path).setDesc(description)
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

  private renderEventEditor(file: TFile, mapping: EventTimeMapping, body: HTMLElement, actions: HTMLElement): void {
    const existing = this.reminders.rows.find(row => row.path === file.path);
    const choices = [0, 5, 10, 15, 30, 60, 120, 1440];
    let minutes = existing?.event?.beforeMinutes ?? 15;
    body.createEl("p", { text: file.path });
    body.createEl("p", { text: t("event-description") });
    new Setting(body).setName(t("event-source")).setDesc([mapping.dateField, mapping.timeField, mapping.timezone].filter(Boolean).join(" · "));
    const properties = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    const start = properties && eventStart(mapping, properties);
    const preview = body.createEl("p", { attr: { role: "status" } });
    const showTime = () => {
      if (start === undefined) {
        preview.textContent = t("event-unavailable");
        return;
      }
      const time = new Date(start - minutes * 60000).toLocaleString(undefined, {
        dateStyle: "short", timeStyle: "short",
      });
      preview.textContent = get(i18n).t("reminders.notify-at", { time });
    };
    showTime();
    new Setting(body).setName(t("lead-time")).addDropdown(dropdown => {
      for (const value of new Set([...choices, minutes])) {
        dropdown.addOption(String(value), value === 0 ? t("at-start") : get(i18n).t("reminders.minutes-before", { minutes: value }));
      }
      dropdown.setValue(String(minutes)).onChange(value => { minutes = toNumber(value) ?? 0; showTime(); });
    });
    const status = body.createEl("p", { attr: { role: "status" } });
    new Setting(body).addButton(button => button.setButtonText(t("fixed-time")).onClick(() => this.reminders.edit(file, null)));
    const buttons = new Setting(actions).addButton(button => button.setButtonText(t("save")).setCta().onClick(() => {
      button.setDisabled(true);
      void this.reminders.scheduleEvent(file, { ...mapping, beforeMinutes: minutes }, () => button.buttonEl.isConnected).then(saved => {
        if (!button.buttonEl.isConnected) return;
        if (saved) this.close();
        else {
          status.textContent = t("event-save-error");
          button.setDisabled(false);
        }
      });
    }));
    if (existing) buttons.addButton(button => button.setButtonText(t("remove")).onClick(() => {
      this.reminders.cancel(file.path);
      this.close();
    }));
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
