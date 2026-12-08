import { parseElectronicReceiptJson, sameFiscalReceipt, type ElectronicReceipt } from "./electronicReceipt";
import { parseScannedCode, type ScanFields } from "./scannedCode";

export const receiptProviderUrl = "https://proverkacheka.com/api/v1/check/get";

export function receiptProviderForm(reference: ScanFields, token: string): URLSearchParams | undefined {
  const date = reference["receipt_date"];
  const total = reference["receipt_total"];
  const secret = token.trim();
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(date) ||
      typeof total !== "number" || !secret || secret.length > 512) return;
  const fields = new URLSearchParams({
    t: date.replace(/[-:]/g, "").slice(0, date.endsWith(":00") ? 13 : 15),
    s: total.toFixed(2),
    fn: String(reference["receipt_drive"]),
    i: String(reference["receipt_document"]),
    fp: String(reference["receipt_sign"]),
    n: String(reference["receipt_operation"]),
  });
  const qr = fields.toString();
  const parsed = parseScannedCode("receipt", qr);
  if (!parsed || !sameFiscalReceipt(parsed.fields, reference)) return;
  return new URLSearchParams({ qrraw: qr, token: secret });
}

type ReceiptProviderResult =
  | { status: "ok"; receipt: ElectronicReceipt }
  | { status: "receipt-provider-no-result" | "receipt-provider-denied" | "receipt-provider-failed" | "receipt-qr-mismatch" };

export function readReceiptProviderReply(status: number, text: string, reference: ScanFields): ReceiptProviderResult {
  if (status === 401 || status === 403 || status === 429) return { status: "receipt-provider-denied" };
  if (status !== 200) return { status: "receipt-provider-failed" };
  const receipt = parseElectronicReceiptJson(text);
  if (!receipt) return { status: "receipt-provider-no-result" };
  if (!sameFiscalReceipt(reference, receipt.fields)) return { status: "receipt-qr-mismatch" };
  return { status: "ok", receipt };
}
