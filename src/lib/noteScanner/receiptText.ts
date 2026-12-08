import { sameFiscalReceipt, type ElectronicReceipt } from "./electronicReceipt";
import type { ScanFields } from "./scannedCode";
import { toNumber } from "src/lib/engine/numeric";

export const maxReceiptTextLength = 64 * 1024;
const fiscalLine = /^(ФН|ФД|ФПД?)\s*[:#№]?\s*(\d{1,16})$/iu;
const totalLine = /^(?:ИТОГ|ИТОГО)\s*[:=]?\s*(\d{1,12}[.,]\d{2})$/iu;
const itemLine = /^(?:(.{1,160}?)\s+)?(\d{1,6}(?:[.,]\d{1,3})?)\s*[xх×*]\s*(\d{1,9}[.,]\d{2})\s*(?:=\s*|\s+)(\d{1,12}[.,]\d{2})$/iu;
const receiptHeading = /^(?:КАССОВЫЙ ЧЕК|ПРИХОД|РАСХОД|ВОЗВРАТ ПРИХОДА|ВОЗВРАТ РАСХОДА)$/iu;
const fiscalFields: Record<string, string> = {
  ФН: "receipt_drive", ФД: "receipt_document", ФП: "receipt_sign", ФПД: "receipt_sign",
};

function cents(raw: string): number {
  return toNumber(raw.replace(/[.,]/u, ""))!;
}

/** Accept compact fiscal receipt text only when both the identity and the item sum match QR. */
export function receiptFromText(input: string, reference: ScanFields): ElectronicReceipt | undefined {
  if (input.length > maxReceiptTextLength) return;
  const lines = input.split(/\r?\n/u).map(line => line.trim().replace(/[ \t\u00a0\u202f]+/gu, " ")).filter(Boolean);
  const ids: ScanFields = {};
  const items: ElectronicReceipt["items"] = [];
  let printedTotal: number | undefined;
  let itemTotal = 0;
  let lastLine = "";
  for (const line of lines) {
    const fiscal = fiscalLine.exec(line);
    if (fiscal) {
      const key = fiscalFields[fiscal[1]!.toUpperCase()]!;
      if (ids[key] !== undefined && ids[key] !== fiscal[2]) return;
      ids[key] = fiscal[2]!;
      lastLine = "";
      continue;
    }
    const total = totalLine.exec(line);
    if (total) {
      if (printedTotal !== undefined) return;
      printedTotal = cents(total[1]!);
      lastLine = "";
      continue;
    }
    const row = itemLine.exec(line);
    if (!row) {
      lastLine = line;
      continue;
    }
    if (printedTotal !== undefined || items.length >= 500) return;
    const name = (row[1] ?? lastLine).trim();
    const [whole, fraction = ""] = row[2]!.split(/[.,]/u);
    const thousandths = toNumber(`${whole}${fraction.padEnd(3, "0")}`)!;
    const price = cents(row[3]!);
    const sum = cents(row[4]!);
    const rounded = thousandths * price + 500;
    if (!/\p{L}/u.test(name) || receiptHeading.test(name) || name.length > 160 ||
      thousandths === 0 || !Number.isSafeInteger(rounded) || Math.floor(rounded / 1000) !== sum) return;
    itemTotal += sum;
    if (!Number.isSafeInteger(itemTotal)) return;
    items.push({ name, quantity: thousandths / 1000, price, total: sum });
    lastLine = "";
  }
  if (printedTotal === undefined || !items.length || itemTotal !== printedTotal || typeof ids["receipt_drive"] !== "string" ||
    !/^\d{16}$/u.test(ids["receipt_drive"])) return;
  const fields = { ...reference, ...ids, receipt_total: printedTotal / 100 };
  if (!sameFiscalReceipt(reference, fields) || ids["receipt_document"] === undefined || ids["receipt_sign"] === undefined) return;
  return { origin: "recognized-text", fields: { ...reference }, items, total: printedTotal, itemTotal };
}
