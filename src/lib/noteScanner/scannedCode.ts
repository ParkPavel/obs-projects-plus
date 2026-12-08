import { toNumber, toNumbers } from "src/lib/engine/numeric";

export type ScanKind = "receipt" | "product";
export type ScanMode = ScanKind | "auto";
export type ScanValue = string | number;
export type ScanFields = Record<string, ScanValue>;
export interface ScanDraft {
  fields: ScanFields;
  section?: { fields: ScanFields; markdown: string };
}

export type ScannedCode =
  | { kind: "receipt"; fields: ScanFields }
  | { kind: "product"; fields: ScanFields; barcode: string };

const receiptKeys = ["t", "s", "fn", "i", "fp", "n"];

function receiptDate(input: string): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?$/.exec(input);
  if (!match) return;
  const [, year, month, day, hour, minute, second = "00"] = match;
  const stamp = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const date = new Date(stamp + "Z");
  if (Number.isNaN(date.getTime()) || !date.toISOString().startsWith(stamp)) return;
  return stamp;
}

function decodeReceipt(code: string): ScannedCode | undefined {
  if (!/^[a-z][a-z]*=/.test(code)) return;
  const query = new URLSearchParams(code);
  if (Array.from(query.keys()).length !== receiptKeys.length ||
      receiptKeys.some(key => query.getAll(key).length !== 1)) return;
  const date = receiptDate(query.get("t") ?? "");
  const amount = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(query.get("s") ?? "");
  const drive = query.get("fn") ?? "";
  const document = query.get("i") ?? "";
  const sign = query.get("fp") ?? "";
  const operation = query.get("n") ?? "";
  if (!date || !amount || !/^\d{16}$/.test(drive) || !/^\d{1,10}$/.test(document) ||
      !/^\d{1,10}$/.test(sign) || !/^[1-4]$/.test(operation)) return;
  const minorUnits = toNumber(`${amount[1]}${(amount[2] ?? "").padEnd(2, "0")}`);
  const operationNumber = toNumber(operation);
  if (minorUnits === null || operationNumber === null) return;
  return {
    kind: "receipt",
    fields: {
      receipt_date: date,
      receipt_total: minorUnits / 100,
      receipt_currency: "RUB",
      receipt_operation: operationNumber,
      receipt_drive: drive,
      receipt_document: document,
      receipt_sign: sign,
    },
  };
}

function expandUpce(code: string): string {
  const [system, a, b, c, d, e, end, check] = code;
  if (end === "0" || end === "1" || end === "2") return `${system}${a}${b}${end}0000${c}${d}${e}${check}`;
  if (end === "3") return `${system}${a}${b}${c}00000${d}${e}${check}`;
  if (end === "4") return `${system}${a}${b}${c}${d}00000${e}${check}`;
  return `${system}${a}${b}${c}${d}${e}0000${end}${check}`;
}

function decodeProduct(input: string, upce: boolean): ScannedCode | undefined {
  if (!/^(?:\d{8}|\d{12}|\d{13})$/.test(input)) return;
  if (upce && !/^[01]\d{7}$/.test(input)) return;
  const code = upce ? expandUpce(input) : input;
  const digits = toNumbers(Array.from(code).reverse());
  const total = digits.reduce((sum, digit, index) => sum + digit * (index % 2 ? 3 : 1), 0);
  if (total % 10 !== 0) return;
  return { kind: "product", barcode: code.length === 12 ? "0" + code : code, fields: { product_gtin: code.padStart(14, "0") } };
}

export function parseScannedCode(kind: ScanMode, raw: string, upce = false): ScannedCode | undefined {
  if (raw.length > 256) return;
  const input = raw.trim();
  if (kind === "receipt") return decodeReceipt(input);
  if (kind === "product") return decodeProduct(input, upce);
  return decodeReceipt(input) ?? decodeProduct(input, upce);
}
