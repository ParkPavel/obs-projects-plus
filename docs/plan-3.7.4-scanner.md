# Receipt and product scanning in Projects Plus 3.7.4

[Русский](plan-3.7.4-scanner-RU.md) · [3.7.4 plan](plan-3.7.4.md) · [Architecture and entry points](architecture-3.7.4.md)

Draft specification. The scanner is a shared Projects Plus note tool. A home-screen shortcut is part of the native widget investigation.

## User flow

**Fill with scanner** opens the tool from Properties, record menus and the new-note form. New notes use a default destination or prompt for one on launch. **Receipt** and **Product** both support camera, image and typed input. The target note or folder is visible before saving.

| Action | Prefilled fields | Before saving |
| --- | --- | --- |
| Scan a fiscal receipt QR | Date and time as printed, total, transaction type and fiscal identifiers. Merchant and items come from an electronic receipt or text recognition. | Review items and total. Save an incomplete purchase and fill it in later if items are missing. |
| Scan a product barcode | Name, brand, ingredients and nutrition when available in the vault or an enabled catalogue. | Compare values with the label, save the product, or enter an amount to calculate serving nutrition. |

The preview shows sources and missing fields. Saving takes one action once the preview is ready. A duplicate scan offers to open or update the existing note, with a preview of updates. A product note stores reference data. A serving and an actual consumption record are separate from both the product reference and the purchase.

## Data sources

- **Russian fiscal QR.** Start with the FNS format using `t`, `s`, `fn`, `i`, `fp` and `n`. Parse it on-device. An electronic receipt, image recognition or manual entry supplies the merchant and line items. Payment QRs, QR links and retailer-specific barcodes are separate formats. The scanner never opens links automatically. [FNS receipt verification](https://www.nalog.gov.ru/rn32/news/seminar/16630385/)
- **Receipt items.** Start by prototyping import of a supported user-supplied electronic receipt file. Choose a format after inspecting redacted samples. Compare on-device OCR on real hardware using faded receipts, Cyrillic, discounts and weighted goods. Automated item retrieval by QR needs a documented provider with verified access, permitted use, coverage and costs. Published FNS API terms require registration and restrict use. They do not establish a universal route for purchase tracking. [FNS terms](https://www.nalog.gov.ru/files/kkt/pdf/%D0%A3%D1%81%D0%BB%D0%BE%D0%B2%D0%B8%D1%8F%20%D0%B8%D1%81%D0%BF%D0%BE%D0%BB%D1%8C%D0%B7%D0%BE%D0%B2%D0%B0%D0%BD%D0%B8%D1%8F.pdf)
- **Product barcodes.** Start with EAN-13, EAN-8, UPC-A and UPC-E. Validate check digits, retain leading zeros and normalize equivalent UPC/EAN values to one key. The number usually identifies the product. Nutrition comes from a catalogue. Check confirmed vault notes first. Open Food Facts is the first optional online candidate, subject to coverage, licensing, attribution, limits and a public Obsidian request path that supports the required User-Agent. Allow manual label entry for missing products or fields. Consider label OCR separately. [GS1](https://www2.gs1.org/standards/get-barcodes) · [Open Food Facts API](https://openfoodfacts.github.io/documentation/docs/Product-Opener/api/)

## Data model and integration

- **Purchase.** One note per receipt. Expose date, merchant, total, currency, transaction type and completion status as properties. Write a readable table with item name, quantity, unit, price and line total. Keep RUB amounts internally in kopecks and quantities separate. Store fiscal identifiers as strings. Preserve receipt wall time without automatically assigning the current phone's time zone. Use `fn` + `i` + `fp` as the fiscal duplicate key. Reflect refunds, discounts and rounding in the transaction. Show reconciliation differences before saving. Item-level reporting can be added later without creating one note for each line.
- **Product.** One note per product code with filterable and calculable properties. Keep name, brand, ingredients, source and retrieval date. Normalize nutrition to 100 g or 100 mL and retain the source basis. A serving calculation requires compatible units. Converting mL to g requires known density. Treat missing values as empty and preserve verified zeroes. Keep user edits when refreshing from a provider.
- **Plugin.** Reuse note properties and note creation. Separate image capture, decoding, source lookups and vault writes. Validate project destination and mapping bindings in ZIP. Notes enter the ZIP according to the selected package scope.
- **Storage.** Keep destination settings and notes within Projects Plus. Process camera frames in memory. Saving a photo is a separate action. Catalogue requests send the product code and service headers. A full receipt lookup sends fiscal identifiers only when explicitly requested through an enabled provider. Keep provider credentials outside project settings and ZIP exports. Keep frames, codes and transaction contents out of diagnostic logs.

## Mobile prototype and acceptance

| Stage | Exit check |
| --- | --- |
| S0 · Camera | Test the rear camera via `getUserMedia` in Obsidian on a physical iPhone and Android device. Cover permission grant and refusal, orientation, background and resume, and release of the camera on close. Verify the same screen supports image selection and typed input. WebKit documents host app requirements. [WebKit](https://webkit.org/blog/11353/mediarecorder-api/) |
| S1 · Decode and save | Decode a receipt QR and EAN/UPC locally from a camera or photo. Compare platform format support and local decoders by license, bundle size and speed. Include poor lighting, multiple codes, damaged QR, duplicates, path collisions and failed writes. Cancelling before saving never creates an unintended note. |
| S2 · Product and serving | Test known, unknown and incomplete products, offline use, rescanning and serving calculations in grams and millilitres. Include local brands. Measure product match rate separately from nutrition completeness. |
| S3 · Full receipt | Compare imported items, quantities and totals with redacted originals. Compare electronic import with on-device OCR. Verify the automated provider's terms and coverage across retailers before shipping that integration. Keep an explicit **Items missing** state until the items are available. |

Target an in-Obsidian tool for filling and creating notes, a product note and a purchase note with a visible completeness status. Decide on automatic item retrieval by QR and OS-widget launch after the prototypes.

The scanner accepts electronic receipts from a file or pasted JSON. This includes a successful Proverka Cheka response with the receipt in `data.json`. When a QR code was read first, the scanner checks the fiscal details, operation and total before showing the preview. Import runs inside Obsidian. Direct lookup still needs verification with a user's API token, including error handling and the provider's rules for storing receipts sent through the API. [Provider response example](https://proverkacheka.com/example/check.html.php) · [API access](https://proverkacheka.com/uslugi-a9)
