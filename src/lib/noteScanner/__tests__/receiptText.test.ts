import { receiptFromText } from "../receiptText";
import { parseScannedCode } from "../scannedCode";

const reference = parseScannedCode("receipt", "t=20261206T1137&s=174.09&fn=9287440303129485&i=13256&fp=1432481966&n=1")!.fields;
const text = [
  "КАССОВЫЙ ЧЕК",
  "МОЛОКО 2,5%",
  "2 x 59.90 = 119.80",
  "ХЛЕБ РЖАНОЙ 1 х 54,29 = 54,29",
  "ИТОГ = 174.09",
  "ФН: 9287440303129485",
  "ФД: 013256",
  "ФПД: 1432481966",
].join("\n");

it("reuses QR identity and returns matched single-line and split item rows", () => {
  expect(receiptFromText(text, reference)).toEqual({
    origin: "recognized-text",
    fields: reference,
    total: 17409,
    itemTotal: 17409,
    items: [
      { name: "МОЛОКО 2,5%", quantity: 2, price: 5990, total: 11980 },
      { name: "ХЛЕБ РЖАНОЙ", quantity: 1, price: 5429, total: 5429 },
    ],
  });
});

it("rounds half a cent correctly for a weighed product", () => {
  const weighed = [
    "ФН: 9287440303129485", "ФД: 13256", "ФП: 1432481966", "СОЛЬ 1,015 × 1,00 = 1,02", "ИТОГ = 1,02",
  ].join("\n");
  expect(receiptFromText(weighed, { ...reference, receipt_total: 1.02 })?.items).toEqual([
    { name: "СОЛЬ", quantity: 1.015, price: 100, total: 102 },
  ]);
});

it.each([
  ["9287440303129485", "9287440303129486"],
  ["013256", "013257"],
  ["ФПД: 1432481966", ""],
  ["ИТОГ = 174.09", "ИТОГ = 174.00"],
  ["119.80", "119.8O"],
  ["59.90", "59.80"],
  ["МОЛОКО 2,5%", ""],
  ["ХЛЕБ РЖАНОЙ 1 х 54,29 = 54,29", ""],
])("rejects a changed or missing value %s", (before, after) => {
  expect(receiptFromText(text.replace(before, after), reference)).toBeUndefined();
});
