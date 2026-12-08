# Projects Plus 3.7.4 after desktop acceptance

[Русский](iteration-3.7.4-RU.md)

This record describes intermediate builds. See the [3.7.4 release guide](release-3.7.4.md) for the final scanner and reminder workflows.

The Git checkpoint `checkpoint/3.7.4-desktop-tested` preserves `b1762fd0`. Desktop testing of candidate `b2e49215` exercised PNG scanning, YAML, nutrition fields and delivery within Obsidian. It also exposed an Agenda reminder that missed an event whose only mapped date was the end date.

## Reminders

- Set the lead time in a saved calendar view. The rule applies to notes with an explicit time that satisfy the view filter. If multiple views match the same event, the plugin keeps the earliest configured signal and avoids a second signal after refresh. The reminder centre names the source view.
- A note can have a custom reminder or be muted on this device. The reminder dialog can return the note to the view rule. Writing a shared reminder to YAML requires permission to edit the note.
- The alert stays visible in Obsidian until dismissed. On desktop, the system banner test requests a system notification with sound subject to OS settings. The acceptance check covers the visible banner, sound and notification history.
- In the reminder centre, open **System calendar** and export an `.ics` file. Import it into your calendar app, check the imported alert time and configure sound there. The file contains upcoming reminders and uses generic titles by default. It is a snapshot. Reschedule or remove the imported event in your calendar after a change in Projects Plus. [Outlook import](https://support.microsoft.com/en-au/outlook/import-or-subscribe-to-a-calendar-in-outlook-com-or-outlook-on-the-web)

### Decision after the December 7 retest

- On iPhone the candidate shows reminders within Obsidian. System delivery under Obsidian's identity stays open until Obsidian provides a public API to schedule, reschedule and cancel notifications. Android system alerts also remain open.
- The desktop retest reported further notification problems. Delivery to the system notification centre, audible alerts and delivery after Obsidian exits remain separate acceptance checks. Windows accepted queueing under the Obsidian identity. Visible delivery remains unverified.
- A future opt-in integration can sync selected Projects Plus calendars to a user's online calendar. Start with one-way sync, stable event identifiers for updates and cancellation, duplicate prevention and a choice of which fields to send. The connected calendar app handles alerts. [Google Calendar API](https://developers.google.com/workspace/calendar/api/v3/reference/events) · [Microsoft Graph](https://learn.microsoft.com/en-us/graph/api/resources/event?view=graph-rest-1.0)

## Note tools and creation

- The scanner automatically distinguishes a fiscal receipt QR code from a product EAN or UPC. Choosing another camera stops the previous stream. Continuous autofocus is requested when the device advertises support. Explicit modes, image import and manual input remain available. [Camera focus capabilities](https://w3c.github.io/mediacapture-image/) · [Device enumeration](https://www.w3.org/TR/mediacapture-streams/)
- A receipt preview can copy the date, amount, merchant and item text into the user's own YAML properties. The user picks a destination and format. The preview identifies conflicting types and existing values. Remembered mappings are local to the vault on the current device.
- After reading a fiscal QR, **Get items online** uses your API token to request the matching receipt from Proverka Cheka. Projects Plus sends the QR fields and token when you press **Request items**. The photo and note stay on the device. Review the returned items before saving. The token is not saved by the plugin. [Provider access](https://proverkacheka.com/uslugi-a9)
- To read paper receipt items, scan its fiscal QR and open **Paper receipt items**. Select `projects-plus-receipt-ocr-v1.zip` under **Install OCR pack** once in each vault where you need it. The pack contains Russian and English models. With the pack installed, choosing a photo with the QR starts local recognition. You can also choose a photo after scanning the QR with the camera. Review the verified rows before adding them to the note. If the numbers do not match, the recognized text remains available for correction. The photo stays on the device.
- The shared YAML Visualizer menu can rename the note through Obsidian. Test duplicate names, invalid names and link updates, including from an embedded view.
- Calendar drafts include the reminder, address, supported writable project properties and links to existing vault attachments. Calendar, Kanban, Gallery and widget drafts expose suggestions from the origin. Check that omitting an individual suggestion leaves it out, cancelling creates no note, and the keyboard leaves fields and actions accessible on a phone.
