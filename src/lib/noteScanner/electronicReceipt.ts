import type { ScanDraft, ScanFields } from "./scannedCode";

interface ReceiptItem {
  name: string;
  quantity: number;
  price: number;
  total: number;
}

export interface ElectronicReceipt {
  readonly origin?: "recognized-text";
  fields: ScanFields;
  items: ReceiptItem[];
  total: number;
  itemTotal: number;
}

export const MAX_RECEIPT_JSON_BYTES = 2 * 1024 * 1024;

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ?
    value as Record<string, unknown> : undefined;
}

function integer(value: unknown, max = 99999999999999): number | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) return;
  return value;
}

function documentId(value: unknown): string | undefined {
  if (typeof value === "string" && /^\d{1,10}$/.test(value)) return value;
  const n = integer(value, 4294967295);
  return n === undefined ? undefined : String(n);
}

function readItem(value: unknown): ReceiptItem | undefined {
  const row = object(value);
  const name = row?.["name"];
  const quantity = row?.["quantity"];
  const price = integer(row?.["price"]);
  const total = integer(row?.["sum"]);
  if (typeof name !== "string" || !name.trim() || name.length > 512 || typeof quantity !== "number" ||
      !Number.isFinite(quantity) || quantity <= 0 || price === undefined || total === undefined) return;
  return { name, quantity, price, total };
}

export function decodeElectronicReceipt(value: unknown): ElectronicReceipt | undefined {
  const source = object(value);
  if (!source) return;
  const data = object(source["data"]);
  const envelope = (Object.hasOwn(source, "code") && Object.hasOwn(source, "data")) ||
    (data !== undefined && Object.hasOwn(data, "json"));
  if (envelope && source["code"] !== 1) return;
  const root = envelope ? object(data?.["json"]) : source;
  if (!root) return;
  const document = object(root?.["document"]);
  const receipt = object(document?.["receipt"] ?? root?.["receipt"] ?? root);
  if (!receipt) return;
  const drive = receipt["fiscalDriveNumber"];
  const number = documentId(receipt["fiscalDocumentNumber"]);
  const sign = documentId(receipt["fiscalSign"]);
  const operation = integer(receipt["operationType"], 4);
  const total = integer(receipt["totalSum"]);
  const unix = integer(receipt["dateTime"], 253402300799);
  const rows = receipt["items"];
  if (typeof drive !== "string" || !/^\d{16}$/.test(drive) || !number || !sign || !operation ||
      total === undefined || !unix || !Array.isArray(rows) || !rows.length || rows.length > 500) return;
  const items: ReceiptItem[] = [];
  let itemTotal = 0;
  for (const row of rows) {
    const item = readItem(row);
    if (!item) return;
    items.push(item);
    itemTotal += item.total;
  }
  if (!Number.isSafeInteger(itemTotal)) return;

  const fields: ScanFields = {
    receipt_date: new Date(unix * 1000).toISOString(),
    receipt_total: total / 100,
    receipt_currency: "RUB",
    receipt_operation: operation,
    receipt_drive: drive,
    receipt_document: number,
    receipt_sign: sign,
  };
  const shop = receipt["user"];
  if (typeof shop === "string" && shop.trim() && shop.length <= 512) fields["receipt_merchant"] = shop.trim();
  return { fields, items, total, itemTotal };
}

export function parseElectronicReceiptJson(input: string): ElectronicReceipt | undefined {
  if (input.length > MAX_RECEIPT_JSON_BYTES || new TextEncoder().encode(input).byteLength > MAX_RECEIPT_JSON_BYTES) return;
  try {
    return decodeElectronicReceipt(JSON.parse(input.replace(/^\uFEFF/, "")) as unknown);
  } catch {
    return undefined;
  }
}

function canonicalId(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{1,10}$/.test(value)) return;
  return value.replace(/^0+(?=\d)/, "");
}

export function receiptIdentityConflicts(current: Readonly<Record<string, unknown>>, incoming: ScanFields): boolean {
  return ["receipt_drive", "receipt_document", "receipt_sign"].some(key => {
    const previous = current[key];
    if (previous === undefined || previous === null || previous === "") return false;
    if (key === "receipt_drive") return previous !== incoming[key];
    const id = canonicalId(previous);
    return id === undefined || id !== canonicalId(incoming[key]);
  });
}

export function sameFiscalReceipt(first: Readonly<Record<string, unknown>>, second: ScanFields): boolean {
  const doc = canonicalId(second["receipt_document"]), sign = canonicalId(second["receipt_sign"]);
  return doc !== undefined && sign !== undefined && first["receipt_drive"] === second["receipt_drive"] &&
    canonicalId(first["receipt_document"]) === doc &&
    canonicalId(first["receipt_sign"]) === sign &&
    first["receipt_operation"] === second["receipt_operation"] &&
    first["receipt_total"] === second["receipt_total"];
}

export function updateScannedDraft(
  draft: ScanDraft, patch: ScanFields, receipt?: ScanDraft["section"] | null,
): ScanDraft | undefined {
  const fields = { ...draft.fields, ...patch };
  if (receipt && !sameFiscalReceipt(fields, receipt.fields)) return undefined;
  const section = receipt === undefined ? draft.section : receipt;
  return section && sameFiscalReceipt(fields, section.fields) ? { fields, section } : { fields };
}

export function receiptTable(receipt: ElectronicReceipt, headings: readonly [string, string, string, string]): string {
  const { fields } = receipt;
  const cell = (value: string) => value.replace(/[\r\n\u2028\u2029]/g, " ")
    .replace(/[&<>"'[\]|\\`*_~!]/g, char => `&#${char.charCodeAt(0)};`);
  const row = (values: readonly string[]) => `| ${values.map(cell).join(" | ")} |`;
  const marker = `<!-- ppp-receipt ${fields["receipt_drive"]}:${canonicalId(fields["receipt_document"])}:${canonicalId(fields["receipt_sign"])} -->`;
  return [
    marker, row(headings), "| --- | ---: | ---: | ---: |",
    ...receipt.items.map(item => row([item.name, String(item.quantity), (item.price / 100).toFixed(2), (item.total / 100).toFixed(2)])),
  ].join("\n");
}

export function appendReceiptTable(content: string, table: string): string {
  const marker = table.split("\n", 1)[0];
  if (!marker || content.split(/\r?\n/).includes(marker)) return content;
  return `${content}${content.endsWith("\n\n") ? "" : content.endsWith("\n") ? "\n" : "\n\n"}${table}\n`;
}
