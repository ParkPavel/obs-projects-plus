import { getFrontMatterInfo, parseYaml, requestUrl, Setting, type App, type TFile } from "obsidian";
import { get } from "svelte/store";
import { createFrontmatterWriter } from "src/lib/frontmatter/writer";
import { planScanChanges, isEmptyScanField, scanChangesStillApply, type ScanChange } from "src/lib/noteScanner/scanPatch";
import { parseScannedCode, type ScannedCode, type ScanFields, type ScanKind } from "src/lib/noteScanner/scannedCode";
import { i18n } from "src/lib/stores/i18n";
import { settings } from "src/lib/stores/settings";
import { toNumber } from "src/lib/engine/numeric";
import { productCatalogueAllowed } from "src/lib/noteScanner/cataloguePreference";
import { decodeProductCatalogue, localProductFields, portionNutrition, productRequestUrl } from "src/lib/noteScanner/productCatalogue";
import { createTransferLayout, ProjectTransferModal } from "src/ui/projectFiles/transferModal";
import TextField from "src/ui/components/fields/TextField.svelte";
import ScanPhotoButton from "./ScanPhotoButton.svelte";
import { createScanImageReader } from "./readScanImage";

type Target =
  | { file: TFile; isWritable: () => boolean }
  | { accept: (fields: ScanFields) => void; current: ScanFields; label: string; isWritable: () => boolean };

type ProductCode = Extract<ScannedCode, { kind: "product" }>;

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

class NoteScannerModal extends ProjectTransferModal {
  private readonly path: string | undefined;
  private alive = false;
  private cameraSession = 0;
  private previewSession = 0;
  private stream: MediaStream | undefined;
  private interval: number | undefined;
  private kind: ScanKind = "receipt";
  private video!: HTMLVideoElement;
  private image!: HTMLImageElement;
  private preview!: HTMLElement;
  private status!: HTMLElement;
  private readImage!: ReturnType<typeof createScanImageReader>;
  private currentDraft: ScanFields;
  private photoButton: ScanPhotoButton | undefined;
  private manualField: (TextField & { syncForSubmit(): boolean }) | undefined;
  private portionField: TextField | undefined;

  constructor(app: App, private readonly target: Target, private readonly anchor?: HTMLElement) {
    super(app);
    this.path = "file" in target ? target.file.path : undefined;
    this.currentDraft = "current" in target ? target.current : {};
  }

  onOpen(): void {
    this.alive = true;
    this.setTitle(t("title"));
    const { body, actions } = createTransferLayout(this.contentEl);
    const scratch = body.createDiv({ attr: { hidden: true } });
    this.readImage = createScanImageReader(scratch.createEl("canvas"));
    this.image = scratch.createEl("img", { attr: { alt: "" } });
    body.createEl("p", { text: t("target", { name: "file" in this.target ? this.target.file.path : this.target.label }) });
    this.status = body.createEl("p", { cls: "ppp-transfer-status", attr: { role: "status", "aria-live": "polite" } });
    this.status.hidden = true;

    new Setting(body).setName(t("type")).addDropdown(dropdown => {
      dropdown.addOption("receipt", t("receipt")).addOption("product", t("product"))
        .setValue(this.kind).onChange(value => {
          this.kind = value === "product" ? "product" : "receipt";
          this.clearPreview();
          this.stopCamera();
          upceSetting.settingEl.hidden = this.kind !== "product";
        });
    });
    new Setting(body).setName(t("camera")).setDesc(t("camera-description"))
      .addButton(button => button.setButtonText(t("start-camera")).onClick(() => void this.startCamera()))
      .addButton(button => button.setButtonText(t("stop-camera")).onClick(() => this.stopCamera()));
    this.video = body.createEl("video", {
      cls: "ppp-scan-video",
      attr: { playsinline: "", muted: "", "aria-hidden": "true" },
    });
    this.video.muted = true;
    this.video.hidden = true;
    this.photoButton = new ScanPhotoButton({
      target: new Setting(body).setName(t("photo")).controlEl,
      props: { onSelect: (file: File) => { void this.readPhoto(file); } },
    });

    let manual = "";
    let upce = false;
    const upceSetting = new Setting(body).setName(t("upce")).addToggle(toggle => toggle.onChange(value => { upce = value; }));
    upceSetting.settingEl.hidden = true;
    const manualSetting = new Setting(body).setName(t("manual"));
    const inspect = () => {
      this.stopCamera();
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
    this.preview = body.createDiv();
    new Setting(actions).addButton(button => button.setButtonText(get(i18n).t("common.cancel")).onClick(() => this.close()));
    this.contentEl.ownerDocument.addEventListener("visibilitychange", this.onVisibility);
    this.contentEl.ownerDocument.defaultView?.addEventListener("blur", this.onBlur);
  }

  onClose(): void {
    this.alive = false;
    this.stopCamera();
    this.previewSession++;
    this.image?.removeAttribute("src");
    this.contentEl.ownerDocument.removeEventListener("visibilitychange", this.onVisibility);
    this.contentEl.ownerDocument.defaultView?.removeEventListener("blur", this.onBlur);
    this.photoButton?.$destroy();
    this.manualField?.$destroy();
    this.portionField?.$destroy();
    if (active.get(this.app) === this) active.delete(this.app);
    this.contentEl.empty();
    if (this.anchor?.isConnected) this.anchor.focus();
  }

  private onVisibility = () => {
    if (this.contentEl.ownerDocument.hidden) this.stopCamera();
  };

  private onBlur = () => this.stopCamera();

  private report(key?: string) {
    this.status.textContent = key ? t(key) : "";
    this.status.hidden = !key;
  }

  private clearPreview() {
    this.previewSession++;
    this.portionField?.$destroy();
    this.portionField = undefined;
    this.preview.empty();
    this.report();
  }

  private stopCamera() {
    this.cameraSession++;
    const view = this.contentEl.ownerDocument.defaultView;
    view?.clearInterval(this.interval);
    this.interval = undefined;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined;
    if (this.video) {
      this.video.srcObject = null;
      this.video.hidden = true;
    }
  }

  private async startCamera() {
    this.stopCamera();
    this.clearPreview();
    const view = this.contentEl.ownerDocument.defaultView;
    if (!view?.navigator.mediaDevices?.getUserMedia) {
      this.report("camera-unavailable");
      return;
    }
    const session = this.cameraSession;
    try {
      const stream = await view.navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" } } });
      if (!this.alive || session !== this.cameraSession) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.stream = stream;
      this.video.srcObject = stream;
      this.video.hidden = false;
      await this.video.play();
      if (!this.alive || session !== this.cameraSession) return;
      let rotate = false;
      this.interval = view.setInterval(() => {
        if (this.video.readyState < 2) return;
        try {
          const code = this.readImage(this.kind, this.video, rotate);
          rotate = this.kind === "product" && !rotate;
          if (!code) return;
          this.stopCamera();
          void this.showPreview(code);
        } catch {
          this.stopCamera();
          this.report("camera-unavailable");
        }
      }, 280);
    } catch {
      if (this.alive && session === this.cameraSession) {
        this.stopCamera();
        this.report("camera-unavailable");
      }
    }
  }

  private async readPhoto(file: File) {
    this.stopCamera();
    this.clearPreview();
    if (file.size > 20 * 1024 * 1024) {
      this.report("photo-too-large");
      return;
    }
    const session = this.previewSession;
    const image = this.image;
    const url = URL.createObjectURL(file);
    try {
      image.src = url;
      await image.decode();
      if (!this.alive || this.previewSession !== session) return;
      const code = this.readImage(this.kind, image) ?? this.readImage(this.kind, image, true);
      if (code) await this.showPreview(code);
      else this.report("invalid");
    } catch {
      if (this.alive && this.previewSession === session) this.report("invalid");
    } finally {
      if (image.src === url) image.removeAttribute("src");
      URL.revokeObjectURL(url);
    }
  }

  private canWrite(): boolean {
    return this.alive && this.target.isWritable() && (!("file" in this.target) ||
      (this.path === this.target.file.path && this.app.vault.getAbstractFileByPath(this.target.file.path) === this.target.file &&
        typeof this.app.fileManager.processFrontMatter === "function"));
  }

  private async loadCurrent(): Promise<Record<string, unknown>> {
    if (!("file" in this.target)) return this.currentDraft;
    const { exists, frontmatter } = getFrontMatterInfo(await this.app.vault.read(this.target.file));
    const data: unknown = exists ? parseYaml(frontmatter) : null;
    if (data === null || data === undefined) return {};
    if (typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid frontmatter object");
    return data as Record<string, unknown>;
  }

  private schemas() {
    // A note may belong to more than one project, including query projects.
    return get(settings).projects.map(project => project.fieldConfig);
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
              void this.showPreview(code, { ...product, product_nutrition_unit: value });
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
      await this.showPreview(code, result);
    } catch {
      if (this.alive && session === this.previewSession) this.report("catalogue-failed");
    }
  }

  private async showPreview(code: ScannedCode, remote?: ScanFields) {
    this.clearPreview();
    const session = this.previewSession;
    try {
      if (!this.canWrite()) throw new Error("Scanner target unavailable");
      const current = await this.loadCurrent();
      if (!this.alive || session !== this.previewSession) return;
      if (code.kind === "product" && !isEmptyScanField(current["product_gtin"]) &&
          current["product_gtin"] !== code.fields["product_gtin"]) {
        this.report("product-target-mismatch");
        return;
      }
      const product = code.kind === "product" ? remote ?? this.findLocalProduct(code, current) : undefined;
      const { changes, blocked } = planScanChanges({ ...code.fields, ...product }, current, this.schemas());
      this.preview.createEl("h3", { text: t("preview") });
      if (!product) this.preview.createEl("p", { text: t(code.kind === "receipt" ? "receipt-missing" : "product-missing") });
      if (code.kind === "product") this.addProductTools(code, product, session);
      if (blocked.length) this.preview.createEl("p", { text: t("blocked", { fields: blocked.map(key => t(`fields.${key}`)).join(", ") }) });
      if (!changes.length) {
        this.preview.createEl("p", { text: t("no-changes") });
        return;
      }
      const selected = new Set(changes.filter(change => isEmptyScanField(change.before)));
      let busy = false;
      const controls = changes.map(change => ({
        change,
        setting: new Setting(this.preview).setName(t(`fields.${change.key}`))
          .setDesc(isEmptyScanField(change.before) ? String(change.after) :
            t("replacement", { before: String(change.before), after: String(change.after) })),
      }));
      const applySetting = new Setting(this.preview);
      applySetting.addButton(apply => {
        const toggles = controls.map(({ change, setting }) => {
          let toggleControl: import("obsidian").ToggleComponent | undefined;
          setting.addToggle(toggle => {
            toggleControl = toggle;
            toggle.setTooltip(t(`fields.${change.key}`)).setValue(selected.has(change)).onChange(enabled => {
              if (enabled) selected.add(change);
              else selected.delete(change);
              apply.setDisabled(selected.size === 0);
            });
          });
          return toggleControl;
        });
        const applySelected = async () => {
          if (busy || !selected.size || session !== this.previewSession) return;
          busy = true;
          apply.setDisabled(true);
          toggles.forEach(toggle => { toggle?.setDisabled(true); });
          try {
            await this.apply([...selected], session);
            if (this.alive && session === this.previewSession) this.close();
          } catch {
            if (this.alive && session === this.previewSession) {
              this.report("write-failed");
              apply.setDisabled(false);
              toggles.forEach(toggle => { toggle?.setDisabled(false); });
            }
          } finally {
            busy = false;
          }
        };
        apply.setButtonText(t("apply")).setCta().setDisabled(selected.size === 0).onClick(() => void applySelected());
      });
    } catch {
      if (this.alive && session === this.previewSession) this.report("target-unavailable");
    }
  }

  private async apply(changes: ScanChange[], session: number) {
    if (!this.canWrite() || session !== this.previewSession) throw new Error("Scanner target unavailable");
    const patch: ScanFields = Object.fromEntries(changes.map(({ key, after }) => [key, after]));
    if ("accept" in this.target) {
      this.target.accept({ ...this.currentDraft, ...patch });
      return;
    }
    await createFrontmatterWriter(this.app).setFields(this.target.file, patch, {
      retry: 0,
      validate: current => {
        if (!this.canWrite() || session !== this.previewSession || !scanChangesStillApply(changes, current, this.schemas())) {
          throw new Error("Scanner preview expired");
        }
      },
    });
  }
}
