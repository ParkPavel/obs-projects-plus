import QRCodeWriter from "@zxing/library/cjs/core/qrcode/QRCodeWriter";
import BarcodeFormat from "@zxing/library/cjs/core/BarcodeFormat";
import { createScanImageReader } from "../readScanImage";

const code = "t=20261130T1355&s=174.09&fn=0000000000000001&i=0023&fp=0000004819&n=2";

/** The browser supplies these RGBA bytes after drawing the selected image. */
function makeReader(rgba: Uint8ClampedArray) {
  const canvas = {
    getContext: () => ({
      drawImage: jest.fn(),
      fillRect: jest.fn(),
      getImageData: () => ({ data: rgba }),
    }),
  };
  return createScanImageReader(canvas as unknown as HTMLCanvasElement);
}

function readSymbol(bits: { getWidth(): number; getHeight(): number; get(x: number, y: number): boolean }) {
  const width = bits.getWidth();
  const height = bits.getHeight();
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      rgba.fill(bits.get(x, y) ? 0 : 255, offset, offset + 3);
      rgba[offset + 3] = 255;
    }
  }
  const image = { naturalWidth: width, naturalHeight: height } as HTMLImageElement;
  const read = makeReader(rgba);
  return (kind: "receipt" | "product") => read(kind, image);
}

it("decodes receipt QR pixels locally and validates their fiscal data", () => {
  const scan = readSymbol(new QRCodeWriter().encode(code, BarcodeFormat.QR_CODE, 240, 240, new Map()));
  expect(scan("receipt")?.fields["receipt_total"]).toBe(174.09);
  expect(scan("product")).toBeUndefined();
});

it("decodes an EAN-13 image and preserves its leading zeroes", () => {
  const bars = "0000000000101000110101111010101111000110100011010001101010101101100111010011001101011100100111011011001010000000000";
  const scan = readSymbol({
    getWidth: () => bars.length * 4,
    getHeight: () => 120,
    get: x => bars[Math.floor(x / 4)] === "1",
  });
  expect(scan("product")?.fields["product_gtin"]).toBe("00036000291452");
});
