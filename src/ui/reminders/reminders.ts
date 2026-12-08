import { getFrontMatterInfo, Notice, parseYaml, Platform, Setting, TextComponent, TFile, type App, type Plugin } from "obsidian";
import { get } from "svelte/store";
import { v4 as uuid } from "uuid";
import { loadAppLocal, saveAppLocal } from "src/lib/appStorage";
import { readReminders, reconcileEventReminder, transitionReminders, type LocalReminder } from "src/lib/reminders/localReminders";
import { eventStart, reminderLeadTimes, validEventBinding, type EventTimeMapping, type EventReminderBinding } from "src/lib/reminders/eventTime";
import { toNumber } from "src/lib/engine/numeric";
import { createFrontmatterWriter } from "src/lib/frontmatter/writer";
import {
  adoptSharedReminder, readSharedReminder, reconcileSharedReminder, reviseSharedReminder, SHARED_REMINDER_KEY,
  sharedFireAt, type SharedReminder, type SharedSchedule,
} from "src/lib/reminders/sharedReminder";
import { i18n } from "src/lib/stores/i18n";
import DateField from "src/ui/components/fields/DateField.svelte";
import { createTransferLayout, ProjectTransferModal } from "src/ui/projectFiles/transferModal";
import { settings } from "src/lib/stores/settings";
import type { LatestProjectsPluginSettings } from "src/settings/settings";
import { collectCalendarReminders } from "src/ui/views/Calendar/calendarReminderRules";
import { calendarReminderScope } from "src/ui/views/Calendar/calendarReminderScope";
import { CalendarDeliveries } from "src/lib/reminders/calendarDelivery";
import { exportReminderCalendar } from "src/lib/reminders/calendarExport";

const storageKey = "local-reminders.v1";
const bannerKey = "reminders.desktop-banners";
const calendarExceptionsKey = "reminders.calendar-exceptions.v1";
const calendarDeliveriesKey = "reminders.calendar-deliveries.v1";
const calendarExportKey = "reminders.calendar-export-id";
const recordLimit = 500;
const services = new WeakMap<App, Reminders>();
type ShareSnapshot = { note: Record<string, unknown>; raw: unknown; rule: SharedReminder | undefined };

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
  plugin.registerEvent(app.vault.on("rename", (file, oldPath) => { reminders.rename(oldPath, file.path); reminders.invalidateCalendar(); }));
  plugin.registerEvent(app.vault.on("delete", file => { reminders.removeTree(file.path); reminders.invalidateCalendar(); }));
  let scope: ReturnType<typeof calendarReminderScope> | undefined;
  if (app.metadataCache) plugin.registerEvent(app.metadataCache.on("changed", (file, data) => {
    reminders.eventChanged(file, data);
    if (scope?.includes(file.path)) reminders.invalidateCalendar();
  }));
  let previous: LatestProjectsPluginSettings | undefined;
  plugin.register(settings.subscribe(current => {
    const { projects, preferences } = current;
    if (projects === previous?.projects && preferences === previous?.preferences) return;
    previous = current;
    scope = calendarReminderScope(app, current);
    reminders.setCalendarEnabled(scope.enabled);
  }));
  app.workspace.onLayoutReady?.(() => reminders.startCalendar());
  plugin.register(() => { reminders.dispose(); services.delete(app); });
  reminders.tick(false);
}

export function openNoteReminder(app: App, file: TFile, event?: EventTimeMapping | null, canWriteNote?: () => boolean): void {
  services.get(app)?.edit(file, event, canWriteNote);
}

export function openReminders(app: App): void {
  services.get(app)?.centre();
}

export async function setDraftReminder(
  app: App, path: string, preference: "off" | number, event?: EventTimeMapping,
): Promise<boolean> {
  const reminders = services.get(app);
  const file = app.vault.getAbstractFileByPath(path);
  if (!reminders || !(file instanceof TFile)) return false;
  if (preference === "off") return reminders.overrideCalendar(path, true);
  return event !== undefined && reminders.scheduleEvent(file, { ...event, beforeMinutes: preference }, () => file.path === path);
}

class Reminders {
  private records = readReminders(loadAppLocal(storageKey));
  private readonly calendarDeliveries: CalendarDeliveries;
  private calendarDay = "";
  private readonly checking = new WeakSet<LocalReminder>();
  private checkingDueEvents = false;
  private alive = true;
  private dialog: ReminderDialog | undefined;
  private dueNotice: Notice | undefined;
  private calendarEnabled = false;
  private calendarReady = false;
  private calendarRevision = 0;
  private appliedCalendarRevision = -1;
  private readingCalendar = false;
  private calendarPaths = new Set<string>();
  private calendarExceptions = this.readCalendarExceptions();

  constructor(readonly app: App) {
    const stored = loadAppLocal(calendarDeliveriesKey);
    this.calendarDeliveries = new CalendarDeliveries(stored, this.records, Date.now());
    const serialized = this.calendarDeliveries.serialize();
    if (serialized !== (stored ?? "[]")) saveAppLocal(calendarDeliveriesKey, serialized);
  }

  get rows(): readonly LocalReminder[] { return this.records; }
  row(path: string): LocalReminder | undefined { return this.records.find(rule => rule.path === path); }

  private readCalendarExceptions(): Set<string> {
    const stored = loadAppLocal(calendarExceptionsKey);
    if (!stored || stored.length > 1024 * 1024) return new Set();
    try {
      const paths: unknown = JSON.parse(stored);
      return new Set(Array.isArray(paths) ? paths.filter((path): path is string => typeof path === "string").slice(0, 5000) : []);
    } catch { return new Set(); }
  }

  private saveCalendarExceptions(): void {
    saveAppLocal(calendarExceptionsKey, JSON.stringify([...this.calendarExceptions]));
  }

  startCalendar(): void {
    if (this.calendarReady || !this.alive) return;
    this.calendarReady = true;
    void this.restoreEventTimes();
  }
  setCalendarEnabled(enabled: boolean): void {
    this.calendarEnabled = enabled;
    this.invalidateCalendar();
  }
  invalidateCalendar(): void { this.calendarRevision += 1; }

  hasCalendarRule(path: string): boolean {
    return this.calendarPaths.has(path) || this.calendarExceptions.has(path) || this.row(path)?.calendar !== undefined;
  }

  overrideCalendar(path: string, muted: boolean): boolean {
    if (this.row(path)?.shared || muted && !this.calendarExceptions.has(path) && this.calendarExceptions.size >= 5000) return false;
    if (muted) this.calendarExceptions.add(path);
    else this.calendarExceptions.delete(path);
    this.saveCalendarExceptions();
    this.cancel(path);
    this.invalidateCalendar();
    return true;
  }

  private async refreshCalendar(now: number): Promise<void> {
    if (!this.calendarReady || this.readingCalendar || this.appliedCalendarRevision === this.calendarRevision) return;
    const revision = this.calendarRevision;
    const isCurrent = () => this.alive && revision === this.calendarRevision;
    this.readingCalendar = true;
    try {
      const incoming = this.calendarEnabled ? await collectCalendarReminders(this.app, now, isCurrent) : [];
      if (!isCurrent()) return;
      this.calendarPaths = new Set(incoming.map(row => row.path));
      const manual = this.records.filter(row => row.calendar === undefined);
      const past = new Map(this.records.filter(row => row.calendar !== undefined).map(row => [row.path, row]));
      const overridden = new Set([...manual.map(row => row.path), ...this.calendarExceptions]);
      const calendar = incoming.flatMap(row => {
        if (overridden.has(row.path) || !(this.app.vault.getAbstractFileByPath(row.path) instanceof TFile)) return [];
        const prior = past.get(row.path);
        if (this.calendarDeliveries.has(row)) return prior?.state === "due" ? [prior] : [];
        if (prior && prior.at === row.at && JSON.stringify(prior.event) === JSON.stringify(row.event)) {
          return [prior.calendar === row.calendar ? prior : { ...prior, calendar: row.calendar! }];
        }
        return row.at > now ? [row] : [];
      });
      const rows = [...manual, ...calendar.slice(0, Math.max(0, recordLimit - manual.length))];
      this.appliedCalendarRevision = revision;
      if (rows.length === this.records.length && rows.every((row, i) => row === this.records[i])) return;
      this.save(rows);
      this.dialog?.refreshCentre();
    } catch (error) {
      console.warn("[Projects+] Calendar reminders could not refresh", error);
    } finally { this.readingCalendar = false; }
  }

  private reserveReminderSlot(others: LocalReminder[]): boolean {
    if (others.length < recordLimit) return true;
    const index = others.map(row => row.calendar !== undefined).lastIndexOf(true);
    if (index < 0) return false;
    others.splice(index, 1);
    return true;
  }

  private save(rows: LocalReminder[]): void {
    saveAppLocal(storageKey, JSON.stringify(rows));
    this.records = rows;
  }

  schedule(file: TFile, at: number, event?: EventReminderBinding): boolean {
    if (this.app.vault.getAbstractFileByPath(file.path) !== file || !Number.isFinite(at) || at <= Date.now()) return false;
    const others = this.records.filter(row => row.path !== file.path);
    if (!this.reserveReminderSlot(others)) return false;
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

  private readNote(content: string): Record<string, unknown> | undefined {
    try {
      const { exists, frontmatter } = getFrontMatterInfo(content);
      const data: unknown = exists ? parseYaml(frontmatter) ?? {} : {};
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      return data as Record<string, unknown>;
    } catch { return undefined; }
  }

  private readEvent(mapping: EventTimeMapping, content: string): number | undefined {
    const note = this.readNote(content);
    return note && eventStart(mapping, note);
  }

  async shareSnapshot(file: TFile): Promise<ShareSnapshot | undefined> {
    try {
      const note = this.readNote(await this.app.vault.read(file));
      if (!note || !this.alive || this.app.vault.getAbstractFileByPath(file.path) !== file) return;
      const raw = note[SHARED_REMINDER_KEY];
      return { note, raw, rule: readSharedReminder(raw) };
    } catch { return undefined; }
  }

  private storeShared(file: TFile, shared: SharedReminder, note: Readonly<Record<string, unknown>>): boolean {
    const path = file.path;
    const other = this.records.filter(row => row.path !== path);
    if (other.some(row => row.shared?.id === shared.id) || !this.reserveReminderSlot(other)) return false;
    const next = adoptSharedReminder(path, shared, note, Date.now(), this.row(path));
    this.save([...other, next]);
    return true;
  }

  async followShared(file: TFile, preview: ShareSnapshot, current: () => boolean): Promise<boolean> {
    const oldRule = this.row(file.path);
    const loaded = await this.shareSnapshot(file);
    // Re-read the exact revision shown in the dialog. Joining a copied note
    // cannot install a second schedule for the original rule on this device.
    if (!current() || !loaded || loaded.raw !== preview.raw || !loaded.rule || loaded.rule.kind === "cancelled") return false;
    if (this.row(file.path) !== oldRule || oldRule?.shared?.id === loaded.rule.id) return false;
    return this.storeShared(file, loaded.rule, loaded.note);
  }

  async writeShared(file: TFile, preview: ShareSnapshot, schedule: SharedSchedule, current: () => boolean): Promise<boolean> {
    if (!this.alive || !current() || typeof this.app.fileManager.processFrontMatter !== "function") return false;
    const oldRule = this.row(file.path);
    const path = file.path;
    const active = preview.rule && preview.rule.kind !== "cancelled";
    if (active && oldRule?.shared?.id !== preview.rule?.id) return false;
    if (schedule.kind === "cancelled" && !active) return false;
    if (!preview.rule && preview.raw !== undefined) return false;
    if (!oldRule && this.records.length >= 500) return false;
    let properties = preview.note;
    try {
      const next = reviseSharedReminder(preview.rule, schedule, uuid, oldRule?.shared);
      const raw = JSON.stringify(next);
      if (!readSharedReminder(raw)) return false;
      await createFrontmatterWriter(this.app).setField(file, SHARED_REMINDER_KEY, raw, {
        retry: 0,
        validate: live => {
          if (!this.alive || !current() || file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file ||
              live[SHARED_REMINDER_KEY] !== preview.raw || this.row(path) !== oldRule) {
            throw new Error("Reminder changed before save");
          }
          const due = sharedFireAt(next, live);
          if (schedule.kind !== "cancelled" && (due === undefined || due <= Date.now())) {
            throw new Error("Invalid reminder time");
          }
          properties = { ...live };
        },
      });
      if (!this.alive || this.app.vault.getAbstractFileByPath(file.path) !== file) return true;
      // A metadata notification or a newer local action may have replaced the
      // row while the write finished. Preserve that state after committing YAML.
      if (this.row(file.path) !== oldRule) return true;
      return this.storeShared(file, next, properties);
    } catch { return false; }
  }

  private reconcileFromNote(rule: LocalReminder, content: string, now: number): LocalReminder {
    const note = this.readNote(content);
    if (rule.shared) return reconcileSharedReminder(rule, note ?? {}, now);
    return reconcileEventReminder(rule, note && rule.event && eventStart(rule.event, note), now);
  }

  private replaceEvent(before: LocalReminder, after: LocalReminder): void {
    if (!this.alive || before === after || !this.records.includes(before)) return;
    this.save(this.records.map(rule => rule === before ? after : rule));
    this.dialog?.refreshCentre();
  }

  eventChanged(file: TFile, data: string): void {
    const rule = this.records.find(row => row.path === file.path);
    if (!rule || rule.calendar !== undefined || !rule.event && !rule.shared) return;
    if (this.app.vault.getAbstractFileByPath(file.path) !== file) return;
    this.replaceEvent(rule, this.reconcileFromNote(rule, data, Date.now()));
  }

  async restoreEventTimes(): Promise<void> {
    for (const rule of this.records) {
      if (!this.alive) return;
      if (rule.calendar === undefined && (rule.event || rule.shared)) await this.checkEvent(rule, false);
    }
  }

  private async checkEvent(rule: LocalReminder, canDeliver: boolean): Promise<void> {
    if ((!rule.event && !rule.shared) || this.checking.has(rule) || !this.alive) return;
    const calendarRevision = this.appliedCalendarRevision;
    if (rule.calendar !== undefined && calendarRevision !== this.calendarRevision) return;
    const file = this.app.vault.getAbstractFileByPath(rule.path);
    if (!(file instanceof TFile)) {
      this.replaceEvent(rule, rule.shared ? reconcileSharedReminder(rule, {}, Date.now()) :
        reconcileEventReminder(rule, undefined, Date.now()));
      return;
    }
    this.checking.add(rule);
    try {
      // Read the note before delivering. A dirty metadata cache after drag,
      // sync or restart must never cause an alert at the previous event time.
      const content = await this.app.vault.read(file);
      if (!this.alive || !this.records.includes(rule) || file.path !== rule.path ||
          this.app.vault.getAbstractFileByPath(rule.path) !== file) return;
      if (rule.calendar !== undefined &&
          (calendarRevision !== this.calendarRevision || calendarRevision !== this.appliedCalendarRevision)) return;
      const now = Date.now();
      const updated = this.reconcileFromNote(rule, content, now);
      if (rule.calendar !== undefined && updated !== rule) {
        this.invalidateCalendar();
        return;
      }
      const result = transitionReminders([updated], now, canDeliver);
      this.replaceEvent(rule, result.rows[0] ?? updated);
      const delivery = result.deliver[0];
      if (!delivery || this.calendarDeliveries.has(delivery)) return;
      if (this.calendarDeliveries.remember(delivery, now)) {
        saveAppLocal(calendarDeliveriesKey, this.calendarDeliveries.serialize());
      }
      this.deliver(file);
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
    const rows = this.records.flatMap(row => {
      if (row.path !== path && !row.path.startsWith(path + "/")) return [row];
      if (!row.shared) return [];
      // A sync transport can delete a file before placing its replacement.
      // Retain the subscription so a restored rule can resume by ID.
      if (row.sharedIssue === "cancelled") return [row];
      return [reconcileSharedReminder(row, {}, Date.now())];
    });
    if (rows.length === this.records.length && rows.every((row, index) => row === this.records[index])) return;
    this.save(rows);
    this.dialog?.refreshCentre();
  }

  rename(before: string, after: string): void {
    const matching = (path: string) => path === before || path.startsWith(before + "/");
    if (this.calendarDeliveries.rename(matching, before, after)) {
      saveAppLocal(calendarDeliveriesKey, this.calendarDeliveries.serialize());
    }
    if ([...this.calendarExceptions].some(matching)) {
      this.calendarExceptions = new Set([...this.calendarExceptions].map(path => matching(path) ? after + path.slice(before.length) : path));
      this.saveCalendarExceptions();
    }
    if (!this.records.some(row => matching(row.path))) return;
    this.save(this.records.map(row => matching(row.path) ? { ...row, path: after + row.path.slice(before.length) } : row));
  }

  tick(canDeliver: boolean): void {
    if (!this.calendarReady && this.app.workspace.layoutReady) this.startCalendar();
    const now = Date.now();
    const day = new Date(now).toDateString();
    if (this.calendarDay !== day) {
      this.calendarDay = day;
      this.invalidateCalendar();
    }
    void this.refreshCalendar(now);
    void this.checkDueEvents(now, canDeliver);
    const current = transitionReminders(this.records, now, canDeliver, rule => !rule.event && !rule.shared);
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
        if (rule.calendar !== undefined && this.appliedCalendarRevision !== this.calendarRevision) continue;
        if ((rule.event || rule.shared) && !rule.unavailable && !rule.sharedIssue && rule.state === "scheduled" && rule.at <= now) {
          await this.checkEvent(rule, canDeliver);
        }
      }
    } finally {
      this.checkingDueEvents = false;
    }
  }

  private deliver(file: TFile): void {
    this.dueNotice?.hide();
    this.dueNotice = new Notice(get(i18n).t("reminders.due-note", { note: file.basename }), 0);
    if (loadAppLocal(bannerKey) === "true") this.banner();
  }

  private banner(): boolean {
    if (!Platform.isDesktop || typeof Notification === "undefined" || Notification.permission !== "granted") return false;
    try {
      const notification = new Notification(t("due"), { body: t("open-centre"), silent: false, requireInteraction: true });
      notification.onclick = () => {
        this.app.workspace.containerEl.ownerDocument.defaultView?.focus();
        if (this.alive) this.centre();
        notification.close();
      };
      return true;
    } catch {
      return false;
    }
  }

  async enableDesktopBanners(): Promise<boolean> {
    if (!Platform.isDesktop || typeof Notification === "undefined") return false;
    try {
      if (Notification.permission !== "granted" && await Notification.requestPermission() !== "granted") return false;
      saveAppLocal(bannerKey, "true");
      return true;
    } catch {
      return false;
    }
  }

  testDesktopBanner(): boolean { return this.banner(); }

  exportCalendar(includeTitles: boolean, now: number): string | undefined {
    const stored = loadAppLocal(calendarExportKey);
    const namespace = stored && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(stored) ? stored : uuid();
    const data = exportReminderCalendar(this.records, namespace, now, reminder => {
      const note = includeTitles ? this.app.vault.getAbstractFileByPath(reminder.path) : undefined;
      return note instanceof TFile ? note.basename : t("due");
    });
    if (data && stored !== namespace) saveAppLocal(calendarExportKey, namespace);
    return data;
  }

  private show(file?: TFile, event?: EventTimeMapping, canWriteNote?: () => boolean): void {
    this.close();
    this.dialog = new ReminderDialog(this, file, event, canWriteNote);
    this.dialog.open();
  }

  edit(file: TFile, event?: EventTimeMapping | null, canWriteNote?: () => boolean): void {
    this.show(file, event === null ? undefined : event ?? this.row(file.path)?.event, canWriteNote);
  }
  centre(): void { this.show(); }
  close(): void { this.dialog?.close(); this.dialog = undefined; }
  dispose(): void { this.alive = false; this.dueNotice?.hide(); this.close(); }
}

class ReminderDialog extends ProjectTransferModal {
  private field: (DateField & { commitDraft(): boolean }) | undefined;
  private centreBody: HTMLElement | undefined;
  private centreHistory: HTMLDetailsElement | undefined;
  private historyRows: HTMLElement | undefined;
  private calendarExport: HTMLDetailsElement | undefined;
  private share: ShareSnapshot | undefined;
  private shareOnSave = false;
  private following = false;
  private exportTitles = false;
  private exporting = false;

  constructor(
    private readonly reminders: Reminders,
    private readonly file?: TFile,
    private readonly event?: EventTimeMapping,
    private readonly canWriteNote: () => boolean = () => true,
  ) {
    super(reminders.app);
  }

  onOpen(): void {
    this.setTitle(this.file
      ? get(i18n).t("reminders.edit-note", { note: this.file.basename })
      : t("centre"));
    const { body, actions } = createTransferLayout(this.contentEl);
    new Setting(actions).addButton(button => button.setButtonText(this.file ? get(i18n).t("common.cancel") : t("close-centre")).onClick(() => this.close()));
    if (this.file) {
      const local = this.reminders.row(this.file.path);
      this.following = Boolean(local?.shared && local.sharedIssue !== "cancelled");
      if (this.event) this.renderEventEditor(this.file, this.event, body, actions);
      else this.renderEditor(this.file, body, actions);
      this.renderCalendarOverride(this.file, local, body);
      this.renderSharing(this.file, body);
      return;
    }
    this.contentEl.addClass("ppp-reminder-centre");
    const delivery = body.createEl("details", { cls: "ppp-transfer-disclosure" });
    const summary = delivery.createEl("summary", { text: t("delivery-settings") });
    delivery.createEl("p", { text: t("local-delivery") });
    if (Platform.isDesktop) this.renderBannerSettings(delivery, summary);
    this.calendarExport = this.renderCalendarExport(body);
    this.centreBody = body.createDiv();
    this.centreHistory = body.createEl("details", { cls: "ppp-transfer-disclosure" });
    this.centreHistory.createEl("summary", { text: t("history") });
    this.historyRows = this.centreHistory.createDiv();
    this.refreshCentre();
  }

  private renderCalendarOverride(file: TFile, local: LocalReminder | undefined, body: HTMLElement): void {
    if (local?.shared || !this.reminders.hasCalendarRule(file.path)) return;
    const setting = new Setting(body).setName(t("calendar-default"));
    if (local?.calendar !== undefined) setting.setDesc(get(i18n).t("reminders.calendar-from-view", { view: local.calendar }));
    const status = body.createDiv({ attr: { role: "status" } });
    const override = (muted: boolean) => {
      if (this.reminders.overrideCalendar(file.path, muted)) this.close();
      else status.textContent = t("save-error");
    };
    if (local?.calendar === undefined) setting.addButton(button =>
      button.setButtonText(t("calendar-use-rule")).onClick(() => override(false)));
    setting.addButton(button => button.setButtonText(t("calendar-mute")).onClick(() => override(true)));
  }

  private renderSharing(file: TFile, body: HTMLElement): void {
    const info = body.createDiv();
    info.createEl("p", { text: t("shared-loading") });
    void this.reminders.shareSnapshot(file).then(snapshot => {
      if (!info.isConnected) return;
      info.empty();
      this.share = snapshot;
      if (!snapshot || (!snapshot.rule && snapshot.raw !== undefined)) {
        info.createEl("p", { text: t("shared-unavailable") });
        return;
      }
      const rule = snapshot.rule;
      const row = this.reminders.row(file.path);
      if (!rule || rule.kind === "cancelled") {
        if (!this.following && this.canWriteNote()) new Setting(info).setName(t("shared-publish")).setDesc(t("shared-disclosure"))
          .addToggle(toggle => toggle.onChange(on => { this.shareOnSave = on; }));
        else if (this.following) info.createEl("p", { text: t("shared-unavailable") });
        return;
      }
      const status = info.createEl("p", { attr: { role: "status" } });
      if (row?.sharedIssue) status.textContent = t(`shared-${row.sharedIssue}`);
      if (row?.shared?.id !== rule.id) {
        new Setting(info).setName(t("shared-available")).setDesc(t("shared-disclosure"))
          .addButton(button => button.setButtonText(t("shared-follow")).onClick(() => {
            button.setDisabled(true);
            void this.reminders.followShared(file, snapshot, () => info.isConnected).then(ok => {
              if (!info.isConnected) return;
              if (ok) this.close();
              else {
                status.textContent = t("shared-save-error");
                button.setDisabled(false);
              }
            });
          }));
        return;
      }
      const following = new Setting(info).setName(t("shared-following")).setDesc(t("shared-disclosure"));
      if (this.canWriteNote()) following.addButton(button => button.setButtonText(t("shared-cancel-all")).onClick(() => {
          button.setDisabled(true);
          void this.reminders.writeShared(file, snapshot, { kind: "cancelled" }, () => info.isConnected && this.canWriteNote()).then(ok => {
            if (!info.isConnected) return;
            if (ok) this.close();
            else {
              status.textContent = t("shared-save-error");
              button.setDisabled(false);
            }
          });
        }));
    });
  }

  private async saveReminder(
    file: TFile, schedule: Exclude<SharedSchedule, { kind: "cancelled" }>, current: () => boolean,
  ): Promise<boolean> {
    if (this.following || this.shareOnSave) {
      const snapshot = this.share;
      if (!snapshot || this.following && (!snapshot.rule || snapshot.rule.kind === "cancelled")) return false;
      return this.reminders.writeShared(file, snapshot, schedule, () => current() && this.canWriteNote());
    }
    return schedule.kind === "event" ? this.reminders.scheduleEvent(file, schedule.event, current) :
      this.reminders.schedule(file, schedule.at);
  }

  private saveMessage(): string {
    return t(this.following || this.shareOnSave ? "shared-save-error" : this.event ? "event-save-error" : "save-error");
  }

  refreshCentre(): void {
    const body = this.centreBody;
    if (!body || !this.centreHistory || !this.historyRows || !this.calendarExport) return;
    body.empty();
    const upcoming = this.reminders.rows.filter(row => row.state === "scheduled" && !row.unavailable && !row.sharedIssue);
    const pending = new Set(upcoming);
    const history = this.reminders.rows.filter(row => !pending.has(row));
    body.createEl("h3", { text: t("upcoming") });
    if (!upcoming.length) body.createEl("p", { text: t("no-upcoming") });
    this.renderReminderRows(body, upcoming.sort((first, second) => first.at - second.at));
    this.calendarExport.hidden = !upcoming.some(row => row.at > Date.now());
    this.centreHistory.hidden = history.length === 0;
    this.historyRows.empty();
    this.renderReminderRows(this.historyRows, history.sort((first, second) => second.at - first.at));
  }

  private renderBannerSettings(body: HTMLElement, summary: HTMLElement): void {
    const setting = new Setting(body).setName(t("banner"));
    const status = body.createEl("p", { cls: "ppp-transfer-status", attr: { role: "status" } });
    const enabled = () => loadAppLocal(bannerKey) === "true";
    const showPreference = () => {
      summary.textContent = t(enabled() ? "delivery-on" : "delivery-off");
    };
    showPreference();
    setting.addToggle(toggle => {
      toggle.toggleEl.setAttribute("aria-label", t("banner"));
      toggle.setValue(enabled()).setTooltip(t("banner")).onChange(async value => {
        if (!value) {
          saveAppLocal(bannerKey, "false");
          status.textContent = t("banner-disabled");
          showPreference();
          return;
        }
        toggle.setDisabled(true);
        const ok = await this.reminders.enableDesktopBanners();
        toggle.setValue(ok).setDisabled(false);
        status.textContent = t(ok ? "banner-on" : "banner-unavailable");
        showPreference();
      });
    });
    setting.addButton(button => button.setButtonText(t("send-test-banner")).onClick(() => {
      status.textContent = t(this.reminders.testDesktopBanner() ? "banner-enabled" : "banner-unavailable");
    }));
    status.textContent = t(enabled() ? "banner-on" : "banner-disabled");
  }

  private renderCalendarExport(body: HTMLElement): HTMLDetailsElement {
    const details = body.createEl("details", { cls: "ppp-transfer-disclosure" });
    details.createEl("summary", { text: t("export-calendar") });
    details.createEl("p", { text: t("export-calendar-hint") });
    new Setting(details).setName(t("export-titles")).addToggle(toggle =>
      toggle.setValue(this.exportTitles).onChange(value => { this.exportTitles = value; }));
    const status = details.createEl("p", { attr: { role: "status" } });
    new Setting(details).addButton(button => button.setButtonText(t("export-file")).setDisabled(this.exporting).onClick(() => {
      if (this.exporting) return;
      this.exporting = true;
      button.setDisabled(true);
      void this.saveCalendar(body.ownerDocument).then(message => { status.textContent = message; }, () => {
        status.textContent = t("export-failed");
      }).finally(() => {
        this.exporting = false;
        button.setDisabled(false);
      });
    }));
    return details;
  }

  private async saveCalendar(document: Document): Promise<string> {
    const now = Date.now();
    const data = this.reminders.exportCalendar(this.exportTitles, now);
    if (!data) return t("export-empty");
    const base = `${t("export-filename")} ${new Date(now).toISOString().slice(0, 10)}`;
    const navigator = document.defaultView?.navigator;
    if (Platform.isMobile && navigator?.canShare && navigator.share) {
      const share = { files: [new File([data], `${base}.ics`, { type: "text/calendar" })] };
      try {
        if (navigator.canShare(share)) {
          await navigator.share(share);
          return t("export-shared");
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return "";
        // Hosts can advertise sharing but reject this file type.
      }
    }
    const { vault } = this.reminders.app;
    let path = `${base}.ics`;
    for (let suffix = 2; await vault.adapter.exists(path); suffix++) path = `${base} (${suffix}).ics`;
    await vault.createBinary(path, new TextEncoder().encode(data).buffer);
    return get(i18n).t("reminders.export-saved", { path });
  }

  private renderReminderRows(body: HTMLElement, rows: readonly LocalReminder[]): void {
    for (const row of rows) {
      const target = this.app.vault.getAbstractFileByPath(row.path);
      const name = target instanceof TFile ? target.basename : row.path.split("/").at(-1) ?? row.path;
      const description = row.sharedIssue ? t(`shared-${row.sharedIssue}`) : row.unavailable ? t("event-unavailable") :
        `${new Date(row.at).toLocaleString()} · ${t(row.state === "due" ? "delivered" : row.state)}${row.shared ? " · " + t("shared-following") : ""}`;
      const source = row.calendar === undefined ? "" : " · " + get(i18n).t("reminders.calendar-from-view", { view: row.calendar });
      const setting = new Setting(body).setName(name).setDesc(description + source);
      setting.nameEl.setAttribute("title", row.path);
      setting
        .addButton(button => button.setButtonText(t("open-note")).onClick(() => {
          const file = this.app.vault.getAbstractFileByPath(row.path);
          if (!(file instanceof TFile)) return;
          this.close();
          void this.app.workspace.getLeaf(false).openFile(file);
        })).addExtraButton(button => {
          const label = t(row.shared ? "shared-stop-local" : row.calendar !== undefined ? "calendar-mute" : "remove");
          button.setIcon(row.shared || row.calendar !== undefined ? "bell-off" : "trash-2").setTooltip(label);
          button.extraSettingsEl.setAttribute("aria-label", label);
          button.onClick(() => {
            if (row.calendar !== undefined) this.reminders.overrideCalendar(row.path, true);
            else this.reminders.cancel(row.path);
            this.refreshCentre();
          });
        });
    }
  }

  private renderEventEditor(file: TFile, mapping: EventTimeMapping, body: HTMLElement, actions: HTMLElement): void {
    const existing = this.reminders.rows.find(row => row.path === file.path);
    const minutesBefore = existing?.event?.beforeMinutes ?? 15;
    const choices = [...new Set([...reminderLeadTimes, minutesBefore])].sort((a, b) => a - b);
    let minutes = minutesBefore;
    body.createEl("p", { text: t("local-delivery") });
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
    new Setting(body).addButton(button => button.setButtonText(t("fixed-time")).onClick(() => this.reminders.edit(file, null, this.canWriteNote)));
    const buttons = new Setting(actions).addButton(button => button.setButtonText(t(this.following ? "shared-save" : "save")).setCta().onClick(() => {
      button.setDisabled(true);
      void this.saveReminder(file, { kind: "event", event: { ...mapping, beforeMinutes: minutes } },
        () => button.buttonEl.isConnected).then(saved => {
        if (!button.buttonEl.isConnected) return;
        if (saved) this.close();
        else {
          status.textContent = this.saveMessage();
          button.setDisabled(false);
        }
      });
    }));
    if (existing) buttons.addButton(button => button.setButtonText(t(existing.shared ? "shared-stop-local" : "remove")).onClick(() => {
      this.reminders.cancel(file.path);
      this.close();
    }));
  }

  private renderEditor(file: TFile, body: HTMLElement, actions: HTMLElement): void {
    const existing = this.reminders.rows.find(row => row.path === file.path);
    body.createEl("p", { text: t("local-delivery") });
    const initial = existing ? new Date(existing.at) : new Date(Date.now() + 15 * 60_000);
    let chosen: Date | null = initial;
    const dateLabel = t("date");
    const row = new Setting(body).setName(dateLabel);
    this.field = new DateField({ target: row.controlEl, props: {
      value: chosen,
      required: true,
      ariaLabel: dateLabel,
    } }) as DateField & { commitDraft(): boolean };
    this.field.$on("change", (event: CustomEvent<Date | null>) => { chosen = event.detail; });
    const hourLabel = t("clock-time");
    const clock = new TextComponent(new Setting(body).setName(hourLabel).controlEl).inputEl;
    clock.type = "time";
    clock.required = true;
    clock.setAttribute("aria-label", hourLabel);
    const pad = (n: number) => String(n).padStart(2, "0");
    clock.value = pad(initial.getHours()) + ":" + pad(initial.getMinutes());
    const status = body.createEl("p", { attr: { role: "status" } });
    const buttons = new Setting(actions).addButton(button => button.setButtonText(t(this.following ? "shared-save" : "save")).setCta().onClick(() => {
      if (!this.field?.commitDraft() || !chosen || !clock.value || !clock.validity.valid) {
        status.textContent = t("save-error");
        return;
      }
      const [hours = 0, minutes = 0] = clock.value.split(":").map(Number);
      const at = new Date(chosen);
      at.setHours(hours, minutes, 0, 0);
      if (at.getHours() !== hours || at.getMinutes() !== minutes) {
        status.textContent = t("save-error");
        return;
      }
      button.setDisabled(true);
      void this.saveReminder(file, { kind: "fixed", at: at.getTime() }, () => button.buttonEl.isConnected).then(saved => {
        if (!button.buttonEl.isConnected) return;
        if (saved) this.close();
        else {
          status.textContent = this.saveMessage();
          button.setDisabled(false);
        }
      });
    }));
    if (existing) buttons.addButton(button => button.setButtonText(t(existing.shared ? "shared-stop-local" : "remove")).onClick(() => {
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
