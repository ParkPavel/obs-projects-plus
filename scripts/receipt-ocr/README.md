# Offline receipt OCR

Run from the repository root after installing the main project's dependencies.

```sh
npm ci --prefix scripts/receipt-ocr --ignore-scripts
node scripts/receipt-ocr/build.mjs projects-plus-receipt-ocr-v1.zip
```

Distribute this ZIP as a separate release asset alongside the plugin files. After reading a fiscal QR code, open **Paper receipt items** and choose **Install OCR pack**. Install it once per vault. The scanner displays the product rows before writing them. A mismatch leaves the recognized text editable.

The release build and the scanner check the package size and SHA-256 declared in `src/ui/noteScanner/receiptOcrPack.json`. The build reports the generated size and hash when the pinned resources change. Update both values together and retest recognition and cancellation. The ZIP contains the upstream licensing and source notices. The worker runs when the user selects a receipt photo.
