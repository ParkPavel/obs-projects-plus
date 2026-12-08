import { getFrontMatterInfo, parseYaml, requestUrl, Setting, type App, type TFile } from "obsidian";
import { get } from "svelte/store";
import { createFrontmatterWriter } from "src/lib/frontmatter/writer";
import { planScanChanges, isEmptyScanField, scanChangesStillApply, scanPreviewChoices, type ScanChange, type ScanChoices } from "src/lib/noteScanner/scanPatch";
import { parseScannedCode, type ScannedCode, type ScanDraft, type ScanFields, type ScanMode } from "src/lib/noteScanner/scannedCode";
import { i18n } from "src/lib/stores/i18n";
import { settings } from "src/lib/stores/settings";
import { toNumber } from "src/lib/engine/numeric";
import { productCatalogueAllowed } from "src/lib/noteScanner/cataloguePreference";
import { decodeProductCatalogue, localProductFields, portionNutrition, productRequestUrl } from "src/lib/noteScanner/productCatalogue";
import { MAX_RECEIPT_JSON_BYTES, parseElectronicReceiptJson, receiptIdentityConflicts, receiptTable, sameFiscalReceipt, updateScannedDraft, type ElectronicReceipt } from "src/lib/noteScanner/electronicReceipt";
import { maxReceiptTextLength, receiptFromText } from "src/lib/noteScanner/receiptText";
import { readReceiptProviderReply, receiptProviderForm, receiptProviderUrl } from "src/lib/noteScanner/receiptProvider";
import { createTransferLayout, ProjectTransferModal } from "src/ui/projectFiles/transferModal";
import TextField from "src/ui/components/fields/TextField.svelte";
import ComboField from "src/ui/components/fields/ComboField.svelte";
import { namesToOptions } from "src/ui/components/fields/comboOptions";
import ScanFileButton from "./ScanFileButton.svelte";
import { receiptSectionForNote } from "./receiptSection";
import { createScanImageReader } from "./readScanImage";
import { ScannerCamera } from "./scannerCamera";
import { decodeScannerPhoto } from "./scannerPhoto";
import { hasReceiptOcrPack, installReceiptOcrPack, recognizeReceiptPhoto, ReceiptOcrPackError } from "./receiptOcr";
import { mapReceiptFields, readReceiptMappings, receiptMappingSources, type ReceiptFormat, type ReceiptMapping } from "src/lib/noteScanner/receiptMapping";
import { loadAppLocal, saveAppLocal } from "src/lib/appStorage";
import { createDataSource } from "src/lib/datasources";
import { isAcquirable } from "src/lib/datasources/derivedSource";
import { getAPI } from "src/lib/datasources/dataview/host";
import { ObsidianFileSystem } from "src/lib/filesystem/obsidian/filesystem";
import type { FieldConfig } from "src/settings/base/settings";

type Target =
  | { file: TFile; isWritable: () => boolean }
  | { accept: (draft: ScanDraft) => void; current: ScanDraft; label: string; isWritable: () => boolean; schema?: () => Record<string, FieldConfig> };

type ProductCode = Extract<ScannedCode, { kind: "product" }>;
type MappingInput = ComboField & { isComposing(): boolean; syncForSubmit(): boolean };

const active = new WeakMap<App, NoteScannerModal>();

export function openNoteScanner(app: App, target: Target, anchor?: HTMLElement) {
  closeNoteScanner(app);
  const modal = new NoteScannerModal(app, target, anchor);
  active.set(app, modal);
  modal.open();
}

export function closeNoteScanner(app: App) {
  active.get(app)?.close();
}

function t(key: string, options: Record<string, string> = {}) {
  return get(i18n).t(`note-scanner.${key}`, options);
}

function scanTargetConflict(code: ScannedCode, current: Readonly<Record<string, unknown>>): string | undefined {
  if (code.kind === "receipt") return receiptIdentityConflicts(current, code.fields) ? "receipt-note-mismatch" : undefined;
  const gtin = current["product_gtin"];
  return !isEmptyScanField(gtin) && gtin !== code.fields["product_gtin"] ? "product-target-mismatch" : undefined;
}

class NoteScannerModal extends ProjectTransferModal {
  private readonly path: string | undefined;
  private alive = false;
  private previewSession = 0;
  private camera?: ScannerCamera;
  private kind: ScanMode = "auto";
  private cameraDevice = "";
  private cameraChoice: import("obsidian").DropdownComponent | undefined;
  private cameraSetting: Setting | undefined;
  private video!: HTMLVideoElement;
  private preview!: HTMLElement;
  private status!: HTMLElement;
  private body!: HTMLElement;
  private sourceAction: HTMLButtonElement | undefined;
  private applyButton!: import("obsidian").ButtonComponent;
  private applyPreview: (() => void) | undefined;
  private previewChoices: ScanChoices | undefined;
  private includeReceiptItems = true;
  private readImage!: ReturnType<typeof createScanImageReader>;
  private currentDraft: ScanDraft;
  private receiptReference: ScanFields | undefined;
  private receiptOcrRequest: AbortController | undefined;
  private receiptOcrControls: ScanFileButton[] = [];
  private readonly profileKey = "scanner.receipt-mappings.v1";
  private receiptMappings = readReceiptMappings(loadAppLocal(this.profileKey));
  private rememberMappings = this.receiptMappings.length > 0;
  private mappingInputs: MappingInput[] = [];
  private photoButton: ScanFileButton | undefined;
  private receiptButton: ScanFileButton | undefined;
  private manualField: (TextField & { syncForSubmit(): boolean }) | undefined;
  private portionField: TextField | undefined;

  constructor(app: App, private readonly target: Target, private readonly anchor?: HTMLElement) {
    super(app);
    this.path = "file" in target ? target.file.path : undefined;
    this.currentDraft = "current" in target ? target.current : { fields: {} };
  }

  onOpen(): void {
    this.alive = true;
    this.setTitle(t("title"));
    const { body, actions } = createTransferLayout(this.contentEl);
    this.contentEl.addClass("ppp-note-scanner");
    this.body = body;
    const scratch = body.createDiv({ attr: { hidden: true } });
    this.readImage = createScanImageReader(scratch.createEl("canvas"));
    body.createEl("p", { text: t("target", { name: "file" in this.target ? this.target.file.path : this.target.label }) });
    this.status = actions.createEl("p", { cls: "ppp-transfer-status", attr: { role: "status", "aria-live": "polite" } });
    this.status.hidden = true;

    const options = body.createEl("details", { cls: "ppp-transfer-disclosure ppp-scan-options" });
    options.createEl("summary", { text: t("scan-options") });
    new Setting(options).setName(t("type")).addDropdown(dropdown => {
      dropdown.addOption("auto", t("scan-auto")).addOption("receipt", t("receipt")).addOption("product", t("product"))
        .setValue(this.kind).onChange(value => {
          this.kind = value === "product" || value === "receipt" ? value : "auto";
          this.receiptReference = undefined;
          this.clearPreview();
          this.camera?.stop();
          upceSetting.settingEl.hidden = this.kind !== "product";
          receiptImport.hidden = this.kind === "product";
        });
      dropdown.selectEl.setAttribute("aria-label", t("type"));
    });
    const sources = body.createDiv({ cls: "ppp-scan-sources" });
    body.insertBefore(sources, options);
    let cameraButton: import("obsidian").ButtonComponent | undefined;
    let focusButton: import("obsidian").ButtonComponent | undefined;
    new Setting(sources).setName(t("camera")).setDesc(t("camera-description")).addButton(button => {
      this.sourceAction = button.buttonEl;
      cameraButton = button.setButtonText(t("start-camera")).setCta().onClick(() => {
        if (this.camera?.active) this.camera.stop();
        else void this.startCamera();
      });
    }).addButton(button => {
      focusButton = button.setButtonText(t("camera-refocus")).onClick(() => {
        const camera = this.camera;
        if (!camera?.canRefocus) return;
        button.setDisabled(true);
        void camera.refocus().then(focused => {
          if (!this.alive || focused === undefined) return;
          button.setDisabled(false);
          if (!focused) this.report("camera-refocus-failed");
        });
      });
      button.buttonEl.hidden = true;
    });
    this.cameraSetting = new Setting(sources).setName(t("camera-device")).addDropdown(dropdown => {
      this.cameraChoice = dropdown;
      dropdown.selectEl.setAttribute("aria-label", t("camera-device"));
      dropdown.onChange(device => {
        this.cameraDevice = device;
        if (this.camera?.active) {
          this.camera.stop();
          void this.startCamera();
        }
      });
    });
    this.cameraSetting.settingEl.hidden = true;
    this.video = sources.createEl("video", {
      cls: "ppp-scan-video",
      attr: { playsinline: "", muted: "", "aria-hidden": "true" },
    });
    this.video.muted = true;
    this.video.hidden = true;
    this.camera = new ScannerCamera(this.video, () => this.report("camera-unavailable"), enabled => {
      cameraButton?.setButtonText(t(enabled ? "stop-camera" : "start-camera"));
      cameraButton?.buttonEl.classList.toggle("mod-cta", !enabled);
      if (focusButton) {
        focusButton.setDisabled(false);
        focusButton.buttonEl.hidden = !this.camera?.canRefocus;
      }
    });
    this.photoButton = new ScanFileButton({
      target: new Setting(sources).setName(t("photo")).controlEl,
      props: { label: t("select-photo"), accept: "image/*", onSelect: (file: File) => { void this.readPhoto(file); } },
    });
    const receiptImport = options.createEl("details", { cls: "ppp-transfer-disclosure" });
    receiptImport.createEl("summary", { text: t("receipt-file") });
    const receiptSetting = new Setting(receiptImport);
    this.receiptButton = new ScanFileButton({
      target: receiptSetting.controlEl,
      props: { label: t("choose-json"), accept: ".json,application/json", onSelect: (file: File) => {
        void this.readReceipt(() => file.size <= MAX_RECEIPT_JSON_BYTES ? file.text() : "");
      } },
    });
    const pasteReceipt = receiptImport.createEl("details", { cls: "ppp-transfer-disclosure" });
    pasteReceipt.createEl("summary", { text: t("receipt-paste") });
    let receiptInput: import("obsidian").TextAreaComponent;
    new Setting(pasteReceipt).setName(t("receipt-json-input")).addTextArea(input => {
      receiptInput = input;
      input.inputEl.setAttribute("aria-label", t("receipt-json-input"));
      input.inputEl.maxLength = MAX_RECEIPT_JSON_BYTES;
      input.inputEl.spellcheck = false;
    }).addButton(button => button.setButtonText(t("inspect")).onClick(() => {
      const submitted = receiptInput.getValue();
      void this.readReceipt(() => submitted).then(ok => {
        if (ok && receiptInput.getValue() === submitted) receiptInput.setValue("");
      });
    }));

    let manual = "";
    let upce = false;
    const upceSetting = new Setting(options).setName(t("upce")).addToggle(toggle => toggle.onChange(value => { upce = value; }));
    upceSetting.settingEl.hidden = true;
    const manualSetting = new Setting(options).setName(t("manual"));
    const inspect = () => {
      this.camera?.stop();
      this.clearPreview();
      const code = parseScannedCode(this.kind, manual, this.kind === "product" && upce);
      if (code) void this.showPreview(code);
      else this.report("invalid");
    };
    this.manualField = new TextField({
      target: manualSetting.controlEl,
      props: { value: "", ariaLabel: t("manual") },
    }) as TextField & { syncForSubmit(): boolean };
    this.manualField.$on("input", (event: CustomEvent<string>) => { manual = event.detail; });
    this.manualField.$on("commit", (event: CustomEvent<{ value: string; reason: string }>) => {
      manual = event.detail.value;
      this.manualField?.$set({ value: manual });
      if (event.detail.reason === "enter") inspect();
    });
    manualSetting.addButton(button => button.setButtonText(t("inspect")).onClick(() => {
      if (this.manualField?.syncForSubmit()) inspect();
    }));
    this.preview = body.createDiv({ cls: "ppp-scan-preview" });
    new Setting(actions)
      .addButton(button => button.setButtonText(get(i18n).t("common.cancel")).onClick(() => this.close()))
      .addButton(button => {
        this.applyButton = button.setButtonText(t("apply")).setCta().onClick(() => this.applyPreview?.());
        button.buttonEl.hidden = true;
      });
  }

  onClose(): void {
    this.alive = false;
    this.camera?.dispose();
    this.previewSession++;
    this.photoButton?.$destroy();
    this.receiptButton?.$destroy();
    this.resetReceiptOcr();
    this.manualField?.$destroy();
    this.portionField?.$destroy();
    this.mappingInputs.forEach(input => input.$destroy());
    if (active.get(this.app) === this) active.delete(this.app);
    this.contentEl.empty();
    if (this.anchor?.isConnected) this.anchor.focus();
  }

  private report(key?: string) {
    this.status.textContent = key ? t(key) : "";
    this.status.hidden = !key;
  }

  private clearPreview(continuation = false) {
    this.previewSession++;
    this.applyPreview = undefined;
    this.applyButton.buttonEl.hidden = true;
    this.resetReceiptOcr();
    if (!continuation) {
      this.previewChoices = undefined;
      this.includeReceiptItems = true;
    }
    this.portionField?.$destroy();
    this.portionField = undefined;
    this.mappingInputs.forEach(input => input.$destroy());
    this.mappingInputs = [];
    this.preview.empty();
    this.report();
  }

  private async startCamera() {
    const camera = this.camera;
    if (!camera) return;
    this.clearPreview();
    let rotate = false;
    const chosen = this.cameraDevice;
    const started = await camera.start(() => {
      const code = this.readImage(this.kind, this.video, rotate);
      rotate = this.kind !== "receipt" && !rotate;
      if (!code) return false;
      void this.showPreview(code);
      return true;
    }, chosen || undefined);
    if (!started) return;
    const devices = await camera.devices();
    if (!this.alive || this.cameraDevice !== chosen || !this.cameraChoice || !this.cameraSetting) return;
    this.cameraChoice.selectEl.replaceChildren();
    this.cameraChoice.addOption("", t("scan-auto"));
    devices.forEach((device, index) => {
      this.cameraChoice?.addOption(device.deviceId, device.label || t("camera-number", { number: String(index + 1) }));
    });
    this.cameraChoice.setValue(chosen);
    this.cameraSetting.settingEl.hidden = devices.length < 2;
  }

  private async readPhoto(file: File) {
    this.camera?.stop();
    this.clearPreview();
    if (file.size > 20 * 1024 * 1024) {
      this.report("photo-too-large");
      return;
    }
    const session = this.previewSession;
    try {
      const { image, release } = await decodeScannerPhoto(file, this.contentEl.ownerDocument);
      let code: ScannedCode | undefined;
      try {
        if (!this.alive || this.previewSession !== session) return;
        code = this.readImage(this.kind, image) ?? this.readImage(this.kind, image, true);
      } finally { release(); }
      if (code) await this.showPreview(code, undefined, undefined, false, code.kind === "receipt" ? file : undefined);
      else this.report("invalid");
    } catch {
      if (this.alive && this.previewSession === session) this.report("invalid");
    }
  }

  private canWrite(): boolean {
    return this.alive && this.target.isWritable() && (!("file" in this.target) ||
      (this.path === this.target.file.path && this.app.vault.getAbstractFileByPath(this.target.file.path) === this.target.file &&
        typeof this.app.fileManager.processFrontMatter === "function"));
  }

  private async loadCurrent(): Promise<Record<string, unknown>> {
    if (!("file" in this.target)) return this.currentDraft.fields;
    const { exists, frontmatter } = getFrontMatterInfo(await this.app.vault.read(this.target.file));
    const data: unknown = exists ? parseYaml(frontmatter) : null;
    if (data === null || data === undefined) return {};
    if (typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid frontmatter object");
    return data as Record<string, unknown>;
  }

  private schemas() {
    if ("schema" in this.target && this.target.schema) return [this.target.schema()];
    if (!("file" in this.target)) return [];
    const path = this.target.file.path;
    const { projects, preferences } = get(settings);
    const deps = { fileSystem: new ObsidianFileSystem(this.app), preferences, dataviewApi: getAPI(this.app) };
    return projects.filter(project => [project.dataSource, ...(project.additionalSources ?? []).filter(isAcquirable)].some(source => {
      const resolution = createDataSource({ ...project, dataSource: source }, deps);
      return resolution.kind === "ok" && resolution.source.includes(path);
    })).map(project => project.fieldConfig);
  }

  private renderReceiptMappings(
    code: ScannedCode, receipt: ElectronicReceipt | undefined, current: Record<string, unknown>,
    schemas: ReturnType<NoteScannerModal["schemas"]>, session: number,
  ) {
    const details = this.preview.createEl("details");
    details.open = this.receiptMappings.length > 0;
    details.createEl("summary", { text: t("mapping-title") });
    const sourcesByDestination = new Map(this.receiptMappings.map(row => [row.destination, row.source]));
    const fieldOptions = new Set([...Object.keys(current), ...schemas.flatMap(schema => Object.keys(schema))]);
    const options = namesToOptions([...fieldOptions]);
    const mappings: ReceiptMapping[] = [];
    for (const source of receiptMappingSources) {
      if (source === "items" ? !receipt : code.fields[source] === undefined) continue;
      const previous = this.receiptMappings.find(row => row.source === source);
      const row: ReceiptMapping = { source, destination: previous?.destination ?? "", format: previous?.format ?? "original" };
      mappings.push(row);
      const label = t(source === "items" ? "mapping-items" : `fields.${source}`);
      new Setting(details).setName(label)
        .then(setting => {
          const field = new ComboField({ target: setting.controlEl, props: {
            value: row.destination, options, allowCustom: true, allowEmpty: true, commitOnDestroy: false,
            placeholder: t("mapping-field"), ariaLabel: `${label} · ${t("mapping-field")}`,
          } });
          field.$on("draftChange", (event: CustomEvent<string>) => { row.destination = event.detail; });
          field.$on("commit", (event: CustomEvent<{ value: string }>) => { row.destination = event.detail.value; });
          this.mappingInputs.push(field as MappingInput);
        })
        .addDropdown(format => {
          format.addOption("original", t("mapping-original")).addOption("text", t("mapping-text"));
          if (source === "receipt_date") format.addOption("date", t("mapping-date"));
          format.setValue(row.format).onChange(value => { row.format = value as ReceiptFormat; });
          format.selectEl.setAttribute("aria-label", label);
        });
    }
    let remember = this.rememberMappings;
    new Setting(details).setName(t("mapping-remember")).addToggle(toggle => {
      toggle.setValue(remember).onChange(checked => { remember = checked; });
      toggle.setTooltip(t("mapping-remember"));
    });
    new Setting(details).addButton(button => button.setButtonText(t("mapping-preview")).onClick(() => {
      if (session !== this.previewSession) return;
      if (this.mappingInputs.some(field => field.isComposing())) return;
      this.mappingInputs.forEach(field => { field.syncForSubmit(); });
      const available = new Set(mappings.map(row => row.source));
      const rows = [
        ...this.receiptMappings.filter(row => !available.has(row.source)),
        ...mappings.flatMap(row => row.destination.trim() ? [{ ...row, destination: row.destination.trim() }] : []),
      ];
      if (!mapReceiptFields(code.fields, receipt, rows)) { this.report("mapping-invalid"); return; }
      this.receiptMappings = rows;
      this.rememberMappings = remember;
      saveAppLocal(this.profileKey, remember && rows.length ? JSON.stringify(rows) : null);
      void this.showPreview(code, undefined, receipt, true);
    }));
    return sourcesByDestination;
  }

  private async readReceipt(loadText: () => string | Promise<string>): Promise<boolean> {
    if (!this.alive || this.kind === "product") return false;
    this.camera?.stop();
    const reference = this.receiptReference;
    this.clearPreview(Boolean(reference));
    const request = this.previewSession;
    try {
      const input = await loadText();
      if (!this.alive || this.previewSession !== request) return false;
      const receipt = parseElectronicReceiptJson(input);
      if (!receipt) throw new Error("Invalid receipt data");
      if (reference && !sameFiscalReceipt(reference, receipt.fields)) {
        this.report("receipt-qr-mismatch");
        return false;
      }
      const fields = { ...receipt.fields, ...reference };
      return await this.showPreview({ kind: "receipt", fields }, undefined, receipt, Boolean(reference));
    } catch {
      if (this.alive && request === this.previewSession) this.report("receipt-file-invalid");
      return false;
    }
  }

  private addReceiptTools(receipt: ElectronicReceipt, current: Record<string, unknown>, session: number) {
    const details = this.preview.createEl("details");
    details.open = true;
    details.createEl("summary", { text: t("receipt-items", { count: String(receipt.items.length) }) });
    const list = details.createEl("ul");
    for (const item of receipt.items) {
      list.createEl("li", { text: `${item.name} · ${item.quantity} × ${(item.price / 100).toFixed(2)} → ${(item.total / 100).toFixed(2)} ₽` });
    }
    if (receipt.total !== receipt.itemTotal) {
      this.preview.createEl("p", { text: t("receipt-total-mismatch", {
        items: (receipt.itemTotal / 100).toFixed(2), receipt: (receipt.total / 100).toFixed(2),
      }) });
    }
    const section = {
      fields: receipt.fields,
      markdown: receiptTable(receipt, [t("receipt-item-name"), t("receipt-quantity"), t("receipt-price"), t("receipt-line-total")]),
    };
    if (!("file" in this.target)) {
      new Setting(this.preview).setName(t("receipt-append")).addToggle(toggle =>
        toggle.setValue(this.includeReceiptItems).onChange(value => { this.includeReceiptItems = value; }));
      return () => this.includeReceiptItems ? section : null;
    }
    const file = this.target.file;
    const matching = sameFiscalReceipt(current, section.fields);
    new Setting(this.preview).setName(t("receipt-append")).setDesc(t(matching ? "receipt-append-desc" : "receipt-save-fields"))
      .addButton(button => button.setButtonText(t("receipt-append")).setDisabled(!matching).onClick(() => {
        if (!this.alive || session !== this.previewSession) return;
        button.setDisabled(true);
        const append = async () => {
          try {
            await this.app.vault.process(file, content => {
              if (!this.canWrite() || session !== this.previewSession) throw new Error("Scanner preview expired");
              const updated = receiptSectionForNote(content, section);
              if (updated === undefined) throw new Error("Receipt target mismatch");
              return updated;
            });
            if (this.alive && session === this.previewSession) this.report("receipt-items-saved");
          } catch {
            if (this.alive && session === this.previewSession) {
              this.report("receipt-target-mismatch");
              button.setDisabled(false);
            }
          }
        };
        void append();
      }));
    return undefined;
  }

  private resetReceiptOcr(): void {
    this.receiptOcrRequest?.abort();
    this.receiptOcrRequest = undefined;
    this.receiptOcrControls.forEach(control => control.$destroy());
    this.receiptOcrControls = [];
  }

  private addReceiptProvider(reference: ScanFields, session: number): void {
    const details = this.preview.createEl("details", { cls: "ppp-transfer-disclosure" });
    details.createEl("summary", { text: t("receipt-provider") });
    details.createEl("p", { text: t("receipt-provider-disclosure") });
    const current = () => this.alive && session === this.previewSession && this.canWrite();
    let input: HTMLInputElement;
    const row = new Setting(details).setName(t("receipt-provider-token")).addText(field => {
      input = field.inputEl;
      input.type = "password";
      input.autocomplete = "off";
      input.autocapitalize = "none";
      input.spellcheck = false;
      input.maxLength = 512;
      input.setAttribute("aria-label", t("receipt-provider-token"));
    });
    row.addButton(button => button.setButtonText(t("receipt-provider-search")).onClick(() => {
      if (!current()) return;
      const body = receiptProviderForm(reference, input.value);
      if (!body) { this.report("receipt-provider-token-needed"); input.focus(); return; }
      input.value = "";
      button.setDisabled(true);
      this.report("receipt-provider-loading");
      void requestUrl({
        url: receiptProviderUrl, method: "POST", contentType: "application/x-www-form-urlencoded",
        body: body.toString(), throw: false,
      }).then(async response => {
        if (!current()) return;
        const result = readReceiptProviderReply(response.status, response.text, reference);
        if (result.status !== "ok") { this.report(result.status); return; }
        const fields = { ...result.receipt.fields, ...reference };
        await this.showPreview({ kind: "receipt", fields }, undefined, result.receipt, true);
      }).catch(() => {
        if (current()) this.report("receipt-provider-failed");
      }).finally(() => {
        if (current()) button.setDisabled(false);
      });
    }));
  }

  private addReceiptText(reference: ScanFields, session: number, photo?: File): void {
    const details = this.preview.createEl("details");
    details.createEl("summary", { text: t("receipt-ocr-section") });
    const current = () => this.alive && this.previewSession === session;
    let source: import("obsidian").TextAreaComponent;
    const submit = () => {
      if (!current()) return;
      const receipt = receiptFromText(source.getValue(), reference);
      if (!receipt) {
        this.report("receipt-text-invalid");
        return;
      }
      void this.showPreview({ kind: "receipt", fields: reference }, undefined, receipt, true);
    };
    const install = new Setting(details).setName(t("receipt-ocr-pack")).setDesc(t("receipt-ocr-pack-hint"));
    let installing = false;
    const run = (file: File) => {
      if (!current() || installing) return;
      this.receiptOcrRequest?.abort();
      const request = this.receiptOcrRequest = new AbortController();
      const original = source.getValue();
      const active = () => current() && !request.signal.aborted;
      this.report("receipt-ocr-running");
      void recognizeReceiptPhoto(this.app, file, details.ownerDocument, request.signal).then(text => {
        if (!active()) return;
        if (source.getValue() !== original) { this.report(); return; }
        source.setValue(text);
        submit();
      }).catch((error: unknown) => {
        if (!active()) return;
        if (error instanceof ReceiptOcrPackError) {
          install.settingEl.hidden = false;
          this.report("receipt-ocr-pack-needed");
        } else this.report("receipt-ocr-failed");
      }).finally(() => {
        if (this.receiptOcrRequest === request) this.receiptOcrRequest = undefined;
      });
    };
    this.receiptOcrControls.push(new ScanFileButton({
      target: install.controlEl, props: {
        accept: ".zip,application/zip", label: t("receipt-ocr-install"), onSelect: (file: File) => {
          if (installing || !current()) return;
          installing = true;
          this.receiptOcrRequest?.abort();
          void installReceiptOcrPack(this.app, file).then(() => {
            if (!current()) return;
            install.settingEl.hidden = true;
            this.report("receipt-ocr-ready");
          }).catch(() => {
            if (current()) this.report("receipt-ocr-pack-invalid");
          }).finally(() => { installing = false; });
        },
      },
    }));
    void hasReceiptOcrPack(this.app).then(installed => {
      if (!current() || installing || !installed) return;
      install.settingEl.hidden = true;
      if (photo && !source.getValue()) {
        details.open = true;
        run(photo);
      }
    }).catch(() => undefined);
    const capture = new Setting(details).setName(t("receipt-ocr-photo"));
    if (photo) capture.addButton(button => button.setButtonText(t("receipt-ocr-current-photo")).onClick(() => run(photo)));
    this.receiptOcrControls.push(new ScanFileButton({
      target: capture.controlEl, props: { accept: "image/*", label: t("select-photo"), onSelect: run },
    }));
    new Setting(details).setName(t("receipt-text")).setDesc(t("receipt-text-hint")).addTextArea(input => {
      source = input;
      input.inputEl.setAttribute("aria-label", t("receipt-text"));
      input.inputEl.maxLength = maxReceiptTextLength;
      input.inputEl.spellcheck = false;
    }).addButton(button => button.setButtonText(t("inspect")).onClick(submit));
  }

  private findLocalProduct(code: ProductCode, current: Record<string, unknown>): ScanFields | undefined {
    const gtin = code.fields["product_gtin"];
    if (current["product_gtin"] === gtin) {
      const ownProduct = localProductFields(current);
      if (Object.keys(ownProduct).length) return ownProduct;
    }
    let found: ScanFields | undefined;
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (file.path === this.path) continue;
      const note = this.app.metadataCache.getFileCache(file)?.frontmatter;
      if (note?.["product_gtin"] !== gtin) continue;
      const fields = localProductFields(note as Record<string, unknown>);
      if (!Object.keys(fields).length) continue;
      if (found) return;
      found = fields;
    }
    return found;
  }

  private addProductTools(code: ProductCode, product: ScanFields | undefined, session: number) {
    if (product) {
      this.preview.createEl("p", { text: t(product["product_source"] ? "product-with-source" : "product-from-vault") });
      const unit = product["product_nutrition_unit"];
      if (unit === "g" || unit === "ml") this.addPortionCalculator(product, unit);
      else new Setting(this.preview).setName(t("portion")).setDesc(t("portion-basis-unknown"))
        .addDropdown(dropdown => dropdown.addOption("", t("confirm-basis")).addOption("g", t("unit-g"))
          .addOption("ml", t("unit-ml")).onChange(value => {
            if (value === "g" || value === "ml") {
              void this.showPreview(code, { ...product, product_nutrition_unit: value }, undefined, true);
            }
          }));
    }
    const allowed = productCatalogueAllowed();
    const row = new Setting(this.preview).setName(t("catalogue"))
      .setDesc(t(allowed ? "catalogue-disclosure" : "catalogue-disabled"));
    row.addButton(button => button.setButtonText(t("catalogue-search")).setDisabled(!allowed).onClick(() => {
      if (!productCatalogueAllowed() || !this.alive || session !== this.previewSession) return;
      button.setDisabled(true);
      this.report("catalogue-loading");
      void this.loadProduct(code, session).finally(() => {
        if (this.alive && session === this.previewSession) button.setDisabled(!productCatalogueAllowed());
      });
    }));
  }

  private addPortionCalculator(fields: ScanFields, basis: "g" | "ml") {
    const result = this.preview.createEl("p", { attr: { role: "status" } });
    let size = "";
    let unit = basis;
    const update = () => {
      const value = toNumber(size);
      const preview = value === null ? {} : portionNutrition(fields, value, unit);
      const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
      const items = Object.entries(preview).map(([key, amount]) => `${t(`fields.${key}`)} · ${number.format(amount as number)}`);
      result.textContent = items.join(" · ");
    };
    const row = new Setting(this.preview).setName(t("portion"));
    row.addDropdown(dropdown => dropdown.addOption("g", t("unit-g")).addOption("ml", t("unit-ml"))
      .setValue(unit).onChange(value => { unit = value === "ml" ? "ml" : "g"; update(); }));
    this.portionField = new TextField({
      target: row.controlEl,
      props: { value: "", ariaLabel: t("portion"), inputMode: "decimal" },
    });
    this.portionField.$on("input", (event: CustomEvent<string>) => { size = event.detail; update(); });
  }

  private async loadProduct(code: ProductCode, session: number) {
    try {
      const response = await requestUrl({
        url: productRequestUrl(code.barcode),
        headers: { "User-Agent": "ProjectsPlus/3.7.4 (https://github.com/ParkPavel/obs-projects-plus)" },
        throw: false,
      });
      if (!this.alive || session !== this.previewSession) return;
      if (!productCatalogueAllowed()) {
        this.report("catalogue-disabled");
        return;
      }
      if (response.status === 404) {
        this.report("catalogue-not-found");
        return;
      }
      if (response.status !== 200) throw new Error("Catalogue request failed");
      const result = decodeProductCatalogue(response.json as unknown, code.barcode, new Date().toISOString().slice(0, 10));
      if (!result) {
        this.report("catalogue-not-found");
        return;
      }
      await this.showPreview(code, result, undefined, true);
    } catch {
      if (this.alive && session === this.previewSession) this.report("catalogue-failed");
    }
  }

  private async showPreview(code: ScannedCode, remote?: ScanFields, receipt?: ElectronicReceipt, continuation = false, photo?: File): Promise<boolean> {
    this.clearPreview(continuation);
    if (code.kind === "receipt" && !receipt) this.receiptReference = code.fields;
    const session = this.previewSession;
    try {
      if (!this.canWrite()) throw new Error("Scanner target unavailable");
      const current = await this.loadCurrent();
      if (!this.alive || session !== this.previewSession) return false;
      const conflict = scanTargetConflict(code, current);
      if (conflict) {
        this.report(conflict);
        return false;
      }
      const product = code.kind === "product" ? remote ?? this.findLocalProduct(code, current) : undefined;
      const bar = this.preview.createDiv({ cls: "ppp-scan-preview-bar" });
      const heading = bar.createEl("h3", { text: t("preview"), attr: { tabindex: "-1" } });
      const retry = bar.createEl("button", { text: t("scan-again"), attr: { type: "button" } });
      retry.addEventListener("click", () => {
        this.camera?.stop();
        this.receiptReference = undefined;
        this.clearPreview();
        this.body.scrollTop = 0;
        this.sourceAction?.focus({ preventScroll: true });
      });
      if (!product && !receipt) this.preview.createEl("p", { text: t(code.kind === "receipt" ? "receipt-missing" : "product-missing") });
      if (code.kind === "receipt" && !receipt) {
        this.addReceiptText(code.fields, session, photo);
        this.addReceiptProvider(code.fields, session);
      }
      if (code.kind === "product") this.addProductTools(code, product, session);
      const schemas = this.schemas();
      const mapped = code.kind === "receipt" ? mapReceiptFields(code.fields, receipt, this.receiptMappings) : undefined;
      const sources = code.kind === "receipt" ? this.renderReceiptMappings(code, receipt, current, schemas, session) : undefined;
      if (sources && !mapped) this.preview.createEl("p", { text: t("mapping-invalid") });
      const label = (key: string) => {
        const source = sources?.get(key);
        return source ? `${key} ← ${t(source === "items" ? "mapping-items" : `fields.${source}`)}` : t(`fields.${key}`);
      };
      const { changes, blocked } = planScanChanges({ ...code.fields, ...product, ...mapped?.mapped }, current, schemas, mapped?.types);
      const selectedSection = receipt ? this.addReceiptTools(receipt, current, session) : undefined;
      const choices = scanPreviewChoices(changes, sources, this.previewChoices);
      this.previewChoices = choices;
      if (blocked.length) this.preview.createEl("p", { text: t("blocked", { fields: blocked.map(label).join(", ") }) });
      if (!changes.length && !selectedSection) {
        this.preview.createEl("p", { text: t("no-changes") });
        this.revealPreview(heading);
        return true;
      }
      const selected = new Set(changes.filter(change => choices.get(change.key)?.included));
      let busy = false;
      const controls = changes.map(change => ({
        change,
        setting: new Setting(this.preview).setName(label(change.key))
          .setDesc(isEmptyScanField(change.before) ? String(change.after) :
            t("replacement", { before: String(change.before), after: String(change.after) })),
      }));
      const apply = this.applyButton;
      const toggles: import("obsidian").ToggleComponent[] = [];
      for (const { change, setting } of controls) {
        setting.addToggle(toggle => {
          toggles.push(toggle);
          toggle.setTooltip(label(change.key)).setValue(selected.has(change)).onChange(enabled => {
            if (enabled) selected.add(change);
            else selected.delete(change);
            const choice = choices.get(change.key);
            if (choice) choice.included = enabled;
            apply.setDisabled(selected.size === 0 && !selectedSection);
          });
        });
      }
      const showWriteError = (key: string) => {
        this.report(key);
        apply.setDisabled(false);
        toggles.forEach(toggle => { toggle.setDisabled(false); });
      };
      const applySelected = async () => {
        if (busy || (!selected.size && !selectedSection) || session !== this.previewSession) return;
        busy = true;
        apply.setDisabled(true);
        toggles.forEach(toggle => { toggle.setDisabled(true); });
        try {
          const written = await this.apply(code, [...selected], session, selectedSection?.());
          if (!this.alive || session !== this.previewSession) return;
          if (!written) {
            showWriteError("receipt-save-fields");
            return;
          }
          if (receipt && "file" in this.target) await this.showPreview(code, undefined, receipt, true);
          else this.close();
        } catch {
          if (this.alive && session === this.previewSession) showWriteError("write-failed");
        } finally {
          busy = false;
        }
      };
      this.applyPreview = () => void applySelected();
      apply.setDisabled(selected.size === 0 && !selectedSection);
      apply.buttonEl.hidden = false;
      this.revealPreview(heading);
      return true;
    } catch {
      if (this.alive && session === this.previewSession) this.report("target-unavailable");
      return false;
    }
  }

  private revealPreview(heading: HTMLElement): void {
    heading.focus({ preventScroll: true });
    this.body.scrollTop += heading.getBoundingClientRect().top - this.body.getBoundingClientRect().top;
  }

  private async apply(code: ScannedCode, changes: ScanChange[], session: number, section?: ScanDraft["section"] | null) {
    if (!this.canWrite() || session !== this.previewSession) throw new Error("Scanner target unavailable");
    const patch: ScanFields = Object.fromEntries(changes.map(({ key, after }) => [key, after]));
    if ("accept" in this.target) {
      if (!scanChangesStillApply(changes, this.currentDraft.fields, this.schemas())) return false;
      const next = updateScannedDraft(this.currentDraft, patch, section);
      if (!next) return false;
      this.target.accept(next);
      return true;
    }
    await createFrontmatterWriter(this.app).setFields(this.target.file, patch, {
      retry: 0,
      validate: current => {
        if (!this.canWrite() || session !== this.previewSession || !scanChangesStillApply(changes, current, this.schemas()) ||
            scanTargetConflict(code, current)) {
          throw new Error("Scanner preview expired");
        }
      },
    });
    return true;
  }
}
