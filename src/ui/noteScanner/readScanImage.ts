import BarcodeFormat from "@zxing/library/cjs/core/BarcodeFormat";
import BinaryBitmap from "@zxing/library/cjs/core/BinaryBitmap";
import DecodeHintType from "@zxing/library/cjs/core/DecodeHintType";
import RGBLuminanceSource from "@zxing/library/cjs/core/RGBLuminanceSource";
import HybridBinarizer from "@zxing/library/cjs/core/common/HybridBinarizer";
import MultiFormatUPCEANReader from "@zxing/library/cjs/core/oned/MultiFormatUPCEANReader";
import QRCodeReader from "@zxing/library/cjs/core/qrcode/QRCodeReader";
import { parseScannedCode, type ScanMode } from "src/lib/noteScanner/scannedCode";

const hints = new Map([[DecodeHintType.TRY_HARDER, true]]);

export function createScanImageReader(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const qr = new QRCodeReader();
  const product = new MultiFormatUPCEANReader();
  return (kind: ScanMode, input: HTMLVideoElement | HTMLImageElement | ImageBitmap, rotate = false) => {
    if (!context) return;
    const isVideo = "videoWidth" in input;
    const width = isVideo ? input.videoWidth : "naturalWidth" in input ? input.naturalWidth : input.width;
    const height = isVideo ? input.videoHeight : "naturalHeight" in input ? input.naturalHeight : input.height;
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
    if (kind !== "product") {
      try {
        const receipt = parseScannedCode("receipt", qr.decode(bitmap, isVideo ? undefined : hints).getText());
        if (receipt) return receipt;
      } catch { /* Continue with the product decoder in automatic mode. */ }
    }
    if (kind !== "receipt") {
      try {
        const decoded = product.decode(bitmap, isVideo ? undefined : hints);
        return parseScannedCode("product", decoded.getText(), decoded.getBarcodeFormat() === BarcodeFormat.UPC_E);
      } catch { /* No supported barcode in this frame. */ }
    }
    return undefined;
  };
}
