import type { ElectronicReceipt } from "./electronicReceipt";
import type { ScanFields } from "./scannedCode";

export type ReceiptField = "receipt_date" | "receipt_total" | "receipt_merchant" | "items";
export type ReceiptFormat = "original" | "text" | "date";
export type ReceiptMapping = { source: ReceiptField; destination: string; format: ReceiptFormat };
export const receiptMappingSources: readonly ReceiptField[] = ["receipt_date", "receipt_total", "receipt_merchant", "items"];

function isReceiptMapping(value: unknown): value is ReceiptMapping {
  if (!value || typeof value !== "object") return false;
  const { source, destination, format } = value as Partial<ReceiptMapping>;
  return source !== undefined && receiptMappingSources.includes(source) && typeof destination === "string" &&
    (format === "original" || format === "text" || format === "date" && source === "receipt_date");
}

export function readReceiptMappings(stored: string | null): ReceiptMapping[] {
  if (!stored || stored.length > 4096) return [];
  try {
    const data: unknown = JSON.parse(stored);
    return Array.isArray(data) ? [...new Map(data.filter(isReceiptMapping).map(row => [row.source, row])).values()] : [];
  } catch { return []; }
}

export function mapReceiptFields(fields: ScanFields, receipt: ElectronicReceipt | undefined, rows: readonly ReceiptMapping[]) {
  const mapped: ScanFields = {};
  const types: Record<string, string> = {};
  const destinations = new Set(Object.keys(fields).map(field => field.toLowerCase()));
  for (const { source, destination, format } of rows) {
    const key = destination.trim();
    if (!key) continue;
    const normalized = key.toLowerCase();
    if (key.length > 128 || Array.from(key).some(character => character.charCodeAt(0) < 32) ||
      /^(\$|pp_|receipt_|product_)/i.test(key) ||
      ["__proto__", "constructor", "prototype"].includes(normalized) || destinations.has(normalized)) return;
    const value = source === "items"
      ? receipt?.items.map(item => `${item.name} × ${item.quantity}`).join("\n")
      : fields[source];
    if (value === undefined) continue;
    if (typeof value === "string" && value.length > 12000) return;
    if (format === "date") {
      if (source !== "receipt_date" || typeof value !== "string") return;
      mapped[key] = value.slice(0, 10);
      types[key] = "date";
    } else {
      mapped[key] = format === "text" ? String(value) : value;
      if (format === "original" && source === "receipt_date") types[key] = "datetime";
    }
    destinations.add(normalized);
  }
  return { mapped, types };
}
