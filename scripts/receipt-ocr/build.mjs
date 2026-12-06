import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { zipSync } from "fflate";

const require = createRequire(import.meta.url);
const read = name => readFileSync(require.resolve(name));
const worker = Buffer.concat([
  read("tesseract.js-core/tesseract-core-lstm.wasm.js"),
  Buffer.from("\n;\nif (typeof self.TesseractCore !== 'function') throw Error('Missing local OCR core');\n"),
  read("tesseract.js/dist/worker.min.js"),
]);
const files = {
  "worker.js": worker,
  "rus.traineddata.gz": read("@tesseract.js-data/rus/4.0.0_best_int/rus.traineddata.gz"),
  "eng.traineddata.gz": read("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"),
  "LICENSE-Tesseract.txt": read("tesseract.js-core/LICENSE"),
  "LICENSE-Tesseract.js.txt": read("tesseract.js/LICENSE.md"),
  "SOURCES.txt": Buffer.from(
    "Tesseract.js 7.0.0: https://github.com/naptha/tesseract.js/tree/v7.0.0\n" +
    "Tesseract.js-core 7.0.0: https://github.com/naptha/tesseract.js-core/tree/v7.0.0\n" +
    "Russian and English integer LSTM models 4.0.0, repackaged by @tesseract.js-data version 1.0.0:\n" +
    "https://github.com/naptha/tessdata\n" +
    "Embedded WebAssembly dependencies: https://github.com/naptha/tesseract.js-core/tree/master/third_party\n",
  ),
};
if (!process.argv[2]) throw Error("Usage: node scripts/receipt-ocr/build.mjs <output.zip>");
const pack = zipSync(files, { level: 0, mtime: new Date(2026, 0, 1) });
const sha256 = createHash("sha256").update(pack).digest("hex");
const expected = JSON.parse(readFileSync(new URL("../../src/ui/noteScanner/receiptOcrPack.json", import.meta.url), "utf8"));
if (pack.byteLength !== expected.bytes || sha256 !== expected.sha256) {
  throw Error(`Unexpected OCR pack: ${JSON.stringify({ bytes: pack.byteLength, sha256 })}`);
}
writeFileSync(process.argv[2], pack, { flag: "wx" });
console.log(JSON.stringify({ bytes: pack.byteLength, sha256 }));
