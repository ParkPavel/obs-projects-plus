import { parseScannedCode } from "../scannedCode";
import { readReceiptProviderReply, receiptProviderForm } from "../receiptProvider";

const qr = "t=20261130T1355&s=174.09&fn=0000000000000001&i=0023&fp=0000004819&n=2";
const reference = parseScannedCode("receipt", qr)!.fields;

function reply(drive = "0000000000000001") {
  return JSON.stringify({ code: 1, data: { json: { fiscalDriveNumber: drive, fiscalDocumentNumber: 23,
    fiscalSign: 4819, operationType: 2, totalSum: 17409, dateTime: 1796046900,
    items: [{ name: "Bread", quantity: 1, price: 17409, sum: 17409 }] } } });
}

test("sends only the canonical fiscal QR and an explicitly supplied token", () => {
  const form = receiptProviderForm({ ...reference, unrelated: "Private note contents" }, "  test+=&  ");
  expect(Object.fromEntries(form!)).toEqual({ qrraw: qr, token: "test+=&" });
  expect(receiptProviderForm(reference, " ")).toBeUndefined();
  expect(receiptProviderForm({ ...reference, receipt_drive: "bad" }, "token")).toBeUndefined();
});

test("accepts only a matching receipt and reports failures without echoing a response", () => {
  expect(readReceiptProviderReply(200, reply(), reference)).toMatchObject({
    status: "ok", receipt: { items: [{ name: "Bread" }] },
  });
  expect(readReceiptProviderReply(200, reply("0000000000000002"), reference)).toEqual({ status: "receipt-qr-mismatch" });
  expect(readReceiptProviderReply(200, "unexpected", reference)).toEqual({ status: "receipt-provider-no-result" });
  expect(readReceiptProviderReply(429, reply(), reference)).toEqual({ status: "receipt-provider-denied" });
  expect(readReceiptProviderReply(500, reply(), reference)).toEqual({ status: "receipt-provider-failed" });
});
