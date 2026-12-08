# Projects Plus 3.7.4

[Русский](release-3.7.4-RU.md) · [Updating and rolling back](upgrade.md) · [Changelog](../CHANGELOG.md)

This version fills notes from scans, adds reminder defaults to calendar views, and lets you rename notes from their properties panel.

## Scan receipts and products

1. Choose **Fill with scanner** from note properties, the available note actions, or the new-note form. Start with automatic detection. Select a camera if you have several. Autofocus depends on the camera. If live capture is difficult, choose a photo or enter the code manually.
2. For a fiscal QR code, check the receipt details. Import an electronic receipt from a JSON file or pasted JSON, read a photo of the paper receipt, or request items online through Proverka Cheka with your own API token. The online request sends the fiscal details and token to that service. The photo and note stay on your device.
3. For an EAN or UPC product code, check for a matching note in your vault or explicitly search Open Food Facts. Ingredients and nutrition depend on the product record. Serving nutrition requires values per 100 g or 100 mL and a matching serving unit.
4. Open **Copy to my properties**, choose destination properties and value formats, then review the preview before writing. You can remember mappings on the current device.

For offline item recognition, download `projects-plus-receipt-ocr-v1.zip` from the [release assets](https://github.com/ParkPavel/obs-projects-plus/releases). After reading the fiscal QR code, open **Paper receipt items** and choose **Install OCR pack**. Install the pack once per vault. Compare the recognized items with the receipt before writing, especially if totals differ.

## Calendar, Agenda, and reminders

Set **Calendar reminder** in the relevant calendar view, for example 15 minutes before an event. It applies to notes with a specific time that belong to the view. For events in several matching views, the earliest reminder applies. Use **Set reminder** to set a custom time, mute this note on the current device, or return to the view rule. A relative reminder follows a rescheduled event.

When creating an event, review the dates, times, reminder, and suggested properties before saving. The source, selected date, and unambiguous conditions can supply suggested values. The compact Agenda opens the source note. To change a note's name, open its properties and choose **Rename note**.

| Channel | How it works |
| --- | --- |
| Inside Obsidian | The alert and history are available in **Reminders** while Obsidian is running. **Sync through the note** can share an individual rule with devices that explicitly follow it and receive the note. |
| Desktop system banner | Open **Delivery settings** in **Reminders** and send a test banner. On Windows, check the permission for Obsidian, sound, and Do Not Disturb. Obsidian must keep running, including when its window is minimized. |
| iPhone and Android | Alerts appear inside Obsidian. This release does not send plugin alerts to the device notification center or deliver them after Obsidian closes. |
| Calendar app | Use **System calendar → Export .ics** to transfer upcoming reminders. Check the import and alert settings in that calendar app. Keep imported events up to date manually after changes in Projects Plus. |

System widgets and automatic sync with online calendars remain on the [roadmap](../ROADMAP.md). [Project transfer and settings backups](development-3.7.3.md) are available in **Settings → Projects Plus → Projects**.
