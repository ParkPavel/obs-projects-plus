import { appendReceiptTable, decodeElectronicReceipt, MAX_RECEIPT_JSON_BYTES, parseElectronicReceiptJson, receiptIdentityConflicts, receiptTable, sameFiscalReceipt, updateScannedDraft } from "../electronicReceipt";
import { parseScannedCode } from "../scannedCode";

const source = {
  fiscalDriveNumber: "0000000000000001",
  fiscalDocumentNumber: 23,
  fiscalSign: 4819,
  totalSum: 17409,
  dateTime: 1796046900,
  operationType: 2,
  user: "Sample store",
  items: [{ name: "Soup | <script>\n[[image]]", quantity: 1.25, price: 14000, sum: 17400 }],
};

it("parses OFD JSON without rounding the source values or altering the reported total", () => {
  const receipt = decodeElectronicReceipt({ document: { receipt: source } });
  expect(receipt?.fields["receipt_merchant"]).toBe("Sample store");
  expect(receipt?.fields["receipt_total"]).toBe(174.09);
  expect(receipt?.items[0]?.quantity).toBe(1.25);
  expect(receipt?.itemTotal).toBe(17400);
  expect(decodeElectronicReceipt({ receipt: source })).toEqual(receipt);
});

it("imports the documented response envelope, rejecting errors and incompatible shapes", () => {
  const wrapped = { code: 1, data: { json: source, externalMetadata: "ignored" } };
  const receipt = parseElectronicReceiptJson(`\uFEFF${JSON.stringify(wrapped)}`)!;
  expect(receipt).toEqual(decodeElectronicReceipt(source));
  expect(decodeElectronicReceipt({ ...source, ...wrapped, code: 401 })).toBeUndefined();
  expect(decodeElectronicReceipt({ data: wrapped.data })).toBeUndefined();
  expect(decodeElectronicReceipt({ code: 1, data: { json: [] } })).toBeUndefined();
  expect(decodeElectronicReceipt({ code: 1, data: { json: { ...source, items: [] } } })).toBeUndefined();
  const different = decodeElectronicReceipt({ code: 1, data: { json: { ...source, fiscalSign: 999 } } })!;
  expect(sameFiscalReceipt(receipt.fields, different.fields)).toBe(false);
});

it("bounds pasted JSON by UTF-8 size and handles malformed input", () => {
  expect(parseElectronicReceiptJson("{broken")).toBeUndefined();
  expect(parseElectronicReceiptJson(JSON.stringify({ ...source, ignored: "я".repeat(MAX_RECEIPT_JSON_BYTES / 2) }))).toBeUndefined();
  expect(parseElectronicReceiptJson(JSON.stringify(source))?.items).toHaveLength(1);
});

it("rejects malformed rows and reconciles padded QR identifiers without replacing wall time", () => {
  expect(decodeElectronicReceipt({ ...source, items: [{ ...source.items[0], sum: 3.5 }] })).toBeUndefined();
  const receipt = decodeElectronicReceipt(source)!;
  const qr = parseScannedCode("receipt", "t=20261130T1355&s=174.09&fn=0000000000000001&i=0023&fp=0000004819&n=2")!;
  expect(sameFiscalReceipt(qr.fields, receipt.fields)).toBe(true);
  expect(sameFiscalReceipt({ ...qr.fields, receipt_total: 10 }, receipt.fields)).toBe(false);
  expect(sameFiscalReceipt({ ...qr.fields, receipt_sign: "999" }, receipt.fields)).toBe(false);
});

it("escapes table content and appends a receipt no more than once", () => {
  const table = receiptTable(decodeElectronicReceipt(source)!, ["Item", "Quantity", "Price", "Total"]);
  const body = "Existing user content\n";
  const inserted = appendReceiptTable(body, table);
  expect(inserted.startsWith(body)).toBe(true);
  expect(inserted).toContain("Soup &#124; &#60;script&#62; &#91;&#91;image&#93;&#93;");
  expect(inserted).toContain("1.25 | 140.00 | 174.00");
  expect(appendReceiptTable(inserted, table)).toBe(inserted);
});

it("accepts an empty or compatible partial note but rejects an existing fiscal identity from another receipt", () => {
  const receipt = decodeElectronicReceipt(source)!;
  expect(receiptIdentityConflicts({ receipt_document: "0023" }, receipt.fields)).toBe(false);
  expect(receiptIdentityConflicts({ receipt_drive: "", receipt_sign: null, receipt_total: 99 }, receipt.fields)).toBe(false);
  expect(receiptIdentityConflicts({ ...receipt.fields, receipt_sign: "4820" }, receipt.fields)).toBe(true);
  expect(receiptIdentityConflicts({ receipt_drive: "0000000000000002" }, receipt.fields)).toBe(true);
  expect(receiptIdentityConflicts({ receipt_document: ["23", "24"] }, receipt.fields)).toBe(true);
});

it("adds or removes receipt items when the draft's fiscal fields already match", () => {
  const receipt = decodeElectronicReceipt(source)!;
  const section = { fields: receipt.fields, markdown: receiptTable(receipt, ["Item", "Quantity", "Price", "Total"]) };
  const draft = { fields: { ...receipt.fields, product_gtin: "4006381333931" } };
  const updated = updateScannedDraft(draft, {}, section)!;
  expect(updated).toEqual({ ...draft, section });
  expect(updateScannedDraft(updated, {}, null)).toEqual(draft);
  expect(updateScannedDraft(updated, { product_brand: "Brand" })?.section).toEqual(section);
  expect(updateScannedDraft(updated, { receipt_sign: "8" })?.section).toBeUndefined();
  expect(updateScannedDraft(draft, { receipt_sign: "8" }, section)).toBeUndefined();
});
