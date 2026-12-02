import BarcodeFormat from "@zxing/library/cjs/core/BarcodeFormat";
import BinaryBitmap from "@zxing/library/cjs/core/BinaryBitmap";
import DecodeHintType from "@zxing/library/cjs/core/DecodeHintType";
import RGBLuminanceSource from "@zxing/library/cjs/core/RGBLuminanceSource";
import HybridBinarizer from "@zxing/library/cjs/core/common/HybridBinarizer";
import MultiFormatUPCEANReader from "@zxing/library/cjs/core/oned/MultiFormatUPCEANReader";
import QRCodeReader from "@zxing/library/cjs/core/qrcode/QRCodeReader";
import { parseScannedCode, type ScanKind } from "src/lib/noteScanner/scannedCode";

const hints = new Map([[DecodeHintType.TRY_HARDER, true]]);

export function createScanImageReader(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const qr = new QRCodeReader();
  const product = new MultiFormatUPCEANReader();
  return (kind: ScanKind, input: HTMLVideoElement | HTMLImageElement, rotate = false) => {
    if (!context) return;
    const isVideo = "videoWidth" in input;
    const width = isVideo ? input.videoWidth : input.naturalWidth;
    const height = isVideo ? input.videoHeight : input.naturalHeight;
    if (!width || !height) return;
    const scale = Math.min(1, (isVideo ? 1000 : 1800) / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    canvas.width = rotate ? h : w;
    canvas.height = rotate ? w : h;
    if (rotate) context.setTransform(0, 1, -1, 0, h, 0);
    context.fillStyle = "white";
    context.fillRect(0, 0, w, h);
    context.drawImage(input, 0, 0, w, h);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const gray = new Uint8ClampedArray(canvas.width * canvas.height);
    for (let i = 0; i < gray.length; i++) {
      const offset = i * 4;
      gray[i] = ((pixels[offset] ?? 0) + 2 * (pixels[offset + 1] ?? 0) + (pixels[offset + 2] ?? 0)) >> 2;
    }
    const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(gray, canvas.width, canvas.height)));
    let decoded;
    try {
      decoded = (kind === "receipt" ? qr : product).decode(bitmap, isVideo ? undefined : hints);
    } catch {
      return;
    }
    return parseScannedCode(kind, decoded.getText(), decoded.getBarcodeFormat() === BarcodeFormat.UPC_E);
  };
}
