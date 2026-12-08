import { normalizePath, type App } from "obsidian";
import { unzipSync } from "fflate";
import { maxReceiptTextLength } from "src/lib/noteScanner/receiptText";
import expected from "./receiptOcrPack.json";
import { decodeScannerPhoto } from "./scannerPhoto";

const languages = ["rus", "eng"] as const;

export class ReceiptOcrPackError extends Error {}

function packPath(app: App): string {
  return normalizePath(`${app.vault.configDir}/plugins/obs-projects-plus/receipt-ocr-v1.zip`);
}

async function verifyPack(data: ArrayBuffer): Promise<void> {
  if (data.byteLength !== expected.bytes || !crypto.subtle) throw new ReceiptOcrPackError();
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (hex !== expected.sha256) throw new ReceiptOcrPackError();
}

export async function installReceiptOcrPack(app: App, file: File): Promise<void> {
  if (file.size !== expected.bytes) throw new ReceiptOcrPackError();
  const data = await file.arrayBuffer();
  await verifyPack(data);
  await app.vault.adapter.writeBinary(packPath(app), data);
}

export async function hasReceiptOcrPack(app: App): Promise<boolean> {
  return (await app.vault.adapter.stat(packPath(app)))?.size === expected.bytes;
}

async function readPack(app: App): Promise<Record<string, Uint8Array>> {
  const { adapter } = app.vault;
  const path = packPath(app);
  if (!await hasReceiptOcrPack(app)) throw new ReceiptOcrPackError();
  const data = await adapter.readBinary(path);
  await verifyPack(data);
  return unzipSync(new Uint8Array(data));
}

async function imageForOcr(file: File, document: Document, signal: AbortSignal): Promise<Uint8Array> {
  if (file.size > 20 * 1024 * 1024) throw Error("OCR image too large");
  const { image, width, height, release } = await decodeScannerPhoto(file, document);
  let canvas: HTMLCanvasElement | undefined;
  try {
    if (signal.aborted || !width || !height) throw Error("OCR image unavailable");
    const scale = Math.min(1, 2400 / Math.max(width, height));
    const raster = canvas = document.body.createEl("canvas", { attr: { hidden: "" } });
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw Error("OCR canvas unavailable");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => raster.toBlob(resolve));
    if (!blob) throw Error("OCR image encoding failed");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    canvas?.remove();
    release();
  }
}

interface WorkerReply {
  readonly jobId: string;
  readonly status: "progress" | "resolve" | "reject";
  readonly data: unknown;
}

export async function recognizeReceiptPhoto(app: App, photo: File, document: Document, signal: AbortSignal): Promise<string> {
  const pack = await readPack(app);
  const image = await imageForOcr(photo, document, signal);
  if (signal.aborted) throw Error("OCR cancelled");
  const source = pack["worker.js"];
  if (!source) throw new ReceiptOcrPackError();
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  let worker: Worker | undefined;
  let rejectActive: ((error: Error) => void) | undefined;
  const abort = () => rejectActive?.(Error("OCR cancelled"));
  const deadline = window.setTimeout(() => rejectActive?.(Error("OCR timed out")), 60_000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    worker = new Worker(url);
    const active = worker;
    // Tesseract.js 7.0.0 worker jobs. A separate Worker reference allows
    // cancellation even during initialization. All model bytes travel locally.
    const call = (action: string, payload: Record<string, unknown>): Promise<unknown> => new Promise((resolve, reject) => {
      if (signal.aborted) { reject(Error("OCR cancelled")); return; }
      rejectActive = reject;
      active.onmessage = (event: MessageEvent<WorkerReply>) => {
        const { jobId, status, data } = event.data;
        if (jobId !== action || status === "progress") return;
        if (status === "resolve") resolve(data);
        else reject(Error("OCR worker refused a job"));
      };
      active.onerror = () => reject(Error("OCR worker unavailable"));
      active.postMessage({ workerId: "receipt-ocr", jobId: action, action, payload });
    });
    await call("load", { options: { lstmOnly: true } });
    await call("loadLanguage", {
      langs: languages.map(code => ({ code, data: pack[`${code}.traineddata.gz`] })),
      options: { cacheMethod: "none", lstmOnly: true },
    });
    await call("initialize", { langs: languages, oem: 1, config: {} });
    await call("setParameters", { params: { tessedit_pageseg_mode: "6" } });
    const data = await call("recognize", { image, options: {}, output: { text: true } });
    const raw = typeof data === "object" && data !== null && "text" in data ? data.text : undefined;
    if (typeof raw !== "string" || !raw.trim() || raw.length > maxReceiptTextLength) throw Error("OCR text unavailable");
    return raw;
  } finally {
    signal.removeEventListener("abort", abort);
    window.clearTimeout(deadline);
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
}
