import { parseScannedCode } from "../scannedCode";
import { planScanChanges, scanChangesStillApply, scanPreviewChoices } from "../scanPatch";
import { mapReceiptFields } from "../receiptMapping";

const qr = "t=20261130T1355&s=174.09&fn=0000000000000001&i=0023&fp=0000004819&n=2";

it("keeps explicit choices for unchanged fields and requires approval for new or remapped fields", () => {
  const total = { key: "receipt_total", before: undefined, after: 174.09 };
  const same = { key: "receipt_currency", before: undefined, after: "RUB" };
  const custom = { key: "amount", before: undefined, after: 174.09 };
  const previous = scanPreviewChoices([total, same, custom], new Map([["amount", "receipt_total"]]));
  previous.get(total.key)!.included = false;
  expect([...scanPreviewChoices([total, same, custom, { ...custom, key: "amount2" }],
    new Map([["amount", "receipt_merchant"], ["amount2", "receipt_total"]]), previous,
  ).values()].map(row => row.included)).toEqual([false, true, false, false]);
});

it("detects fiscal QR and retail barcodes in one mode", () => {
  expect(parseScannedCode("auto", qr)?.kind).toBe("receipt");
  expect(parseScannedCode("auto", "036000291452")?.kind).toBe("product");
  expect(parseScannedCode("auto", "https://example.test/")).toBeUndefined();
});

it("maps receipt fields into typed properties without changing fiscal identifiers", () => {
  const code = parseScannedCode("receipt", qr)!;
  const result = mapReceiptFields(code.fields, undefined, [
    { source: "receipt_date", destination: "Дата покупки", format: "date" },
    { source: "receipt_total", destination: "Сумма", format: "text" },
  ]);
  expect(result).toEqual({ mapped: { "Дата покупки": "2026-11-30", "Сумма": "174.09" }, types: { "Дата покупки": "date" } });
  const schema = [{ "Дата покупки": { type: "date" as const } }];
  const { changes, blocked } = planScanChanges(result!.mapped, {}, schema, result!.types);
  expect(blocked).toEqual([]);
  expect(scanChangesStillApply(changes, {}, schema)).toBe(true);
  expect(scanChangesStillApply(changes, {}, [{ "Дата покупки": { type: "number" } }])).toBe(false);
  expect(mapReceiptFields(code.fields, undefined, [
    { source: "receipt_total", destination: "receipt_document", format: "text" },
  ])).toBeUndefined();
});

it("keeps fiscal numbers as strings and the receipt timestamp as local wall time", () => {
  expect(parseScannedCode("receipt", qr)).toEqual({
    kind: "receipt",
    fields: {
      receipt_date: "2026-11-30T13:55:00",
      receipt_currency: "RUB",
      receipt_total: 174.09,
      receipt_operation: 2,
      receipt_drive: "0000000000000001",
      receipt_document: "0023",
      receipt_sign: "0000004819",
    },
  });
});

it.each([
  qr.replace("20261130", "20260230"),
  qr.replace("T1355", "T2455"),
  qr + "&s=0",
  qr + "&source=other",
  "https://example.org/?" + qr,
  qr.replace("174.09", "-174.09"),
])("rejects invalid or non-receipt data (%s)", code => {
  expect(parseScannedCode("receipt", code)).toBeUndefined();
});

it("normalizes UPC-A, its leading-zero EAN representation and UPC-E", () => {
  expect(parseScannedCode("product", "036000291452"))
    .toEqual(parseScannedCode("product", "0036000291452"));
  expect(parseScannedCode("product", "04252614", true))
    .toEqual(parseScannedCode("product", "042100005264"));
  expect(parseScannedCode("product", "96385074")?.fields["product_gtin"]).toBe("00000096385074");
  expect(parseScannedCode("product", "96385075")).toBeUndefined();
});

it("blocks derived or mismatched fields and detects concurrent edits to selected fields only", () => {
  const fields = { receipt_total: 174.09, receipt_currency: "RUB", receipt_document: "0023" };
  const current = { receipt_total: 10, receipt_currency: "", receipt_document: 23 };
  const schemas = [{ receipt_currency: { type: "formula" as const } }];
  const { changes, blocked } = planScanChanges(fields, current, schemas);
  expect(blocked).toEqual(["receipt_currency", "receipt_document"]);
  expect(changes).toEqual([{ key: "receipt_total", before: 10, after: 174.09 }]);
  expect(scanChangesStillApply(changes, { ...current, unrelated: true }, schemas)).toBe(true);
  expect(scanChangesStillApply(changes, { ...current, receipt_total: 12 }, schemas)).toBe(false);
  expect(scanChangesStillApply(changes, { ...current, receipt_total: 174.09 }, schemas)).toBe(true);
  expect(scanChangesStillApply(changes, { ...current, receipt_total: 174.09 },
    [{ receipt_total: { type: "formula" } }])).toBe(false);
});
