# Projects Plus 3.7.4 architecture · Note tools, widgets and reminders

[Русский](architecture-3.7.4-RU.md) · [3.7.4 plan](plan-3.7.4.md) · [Scanner data sources](plan-3.7.4-scanner.md)

This is the original architecture specification. The entry-point map comes from the 3.7.3 source. See the [3.7.4 release guide](release-3.7.4.md) for the implemented workflows and platform support.

## Entry points and user flow

The scanner is a shared note tool. **Fill with scanner** belongs in the upper-right of the Properties header, next to the overflow menu, and beside the existing edit or properties action in a specific record's menu. The same flow accepts a receipt or product, then camera, image or typed input. It previews the target, detected values, sources, missing fields and conflicts before writing.

| Surface | Existing route and planned action |
| --- | --- |
| Open note and record card | Both mount `NotePropertiesBlock` and render `NotePropertiesSession.svelte`. Add the header action there and keep it reachable in the fallback `EditNote.svelte`. |
| Table and database call | Add the action beside record properties in `tableRowOps.ts`. Carry the source project and existing write authority. |
| Board and gallery | Use the selected card's actions and shared properties. Preserve checkbox, drag and link gestures. |
| Calendar, Timeline and Agenda | Use the chosen event's actions and shared properties through `activateRecord`. Agenda list menus edit lists and retain that role. |
| Dashboard and embedded views | Reuse the embedded record's actions. Block settings and aggregate widgets operate at a different scope. The scanner adds no Dashboard widget type. |
| Obsidian note and file explorer | Add an entry to the public file/editor menus alongside note commands. This works when the Projects Plus properties block is hidden. |
| New note and empty project | Add scanning to the existing draft form. A project action opens a new-note flow with an explicit destination. The command palette mirrors the current-note and new-note routes. |

All entry points use one scanner request with the vault, mode (`existing`, `draft` or `new`), optional project, explicit target and focus return point. Carry the existing read-only decision, including external records in `peekResolution.ts`, through to the write check. Changing tabs must never retarget a scan. The draft flow fills the form and leaves saving to the existing Create action. New notes use `DataApi.createNote` with a checked destination and template.

For an existing note, fill compatible empty fields by default. Let users select replacements and keep computed, relationship and reserved fields protected. Read the affected properties again before applying a typed patch with the existing frontmatter writer. Show changed fields and retain the preview on conflicts. Receipt items can be added to the body as a separately previewed action with its own result. Test repeat scans, write failures and cancellation for accidental duplicates.

Reuse the shared visible-viewport and safe-area behavior. Use one vertical scroll area in the dialog and return focus to the originating control on desktop. Bind camera and viewport to the originating window and release capture on close or backgrounding.

## Settings ownership

| Level | Settings |
| --- | --- |
| Plugin | Scanner availability, optional online catalogue, supported receipt source, default purchase and product destinations. Notification channels, test notification, permissions, device and privacy options. |
| Project | New-note destinations and templates, property mappings by record type, default reminder rules and calendar date source. Settings inherit plugin defaults. Preview how a mapping will fill a note. |
| Current operation | Scan type, destination, selected fields, conflict choices, source. Reminder time or offset, device choices and cancellation. A widget instance stores project, element, size and appearance. |
| Device | System permission, access credentials, delivery state, system widget installation and device identifiers. Keep this data outside project exports. |

Validate portable mappings and destinations under the 3.7.3 ZIP binding workflow. A project import does not schedule reminders automatically. Existing notes and shared project configuration go through the current write paths.

New-note destination precedence is explicit choice, project default, plugin default, then a picker. An existing note always uses the target from launch. Device network settings limit project preferences. Reminder settings inherit event, project and plugin values in that order. System permission and channel availability determine which deliveries can run.

## Reminders on desktop and mobile

Bind an Agenda reminder to the selected date property and calendar time zone. A date-only value needs an explicit time. To share a reminder, the user saves a versioned `pp_reminder` property to the event note. The rule holds a stable ID, revision, change token and either a fixed time or the event field mapping and lead time. The device subscribes from the note and keeps delivery history and subscription state locally. Copying or importing a note does not subscribe any device.

Rescheduling or cancelling saves a new revision. Before delivering, the device re-reads the note. A missing rule, older revision or different change token at the same revision pauses delivery. If a synced note is deleted, the device retains the paused subscription and resumes it when the same rule returns at the original path. Cancellation is stored as a revision so devices can observe it when the file syncs. A disconnected device can still act on its last synced version. Missed reminders appear in the in-app centre. Delivery while Obsidian is closed requires a native integration.

| Channel | Feasibility check |
| --- | --- |
| Within Obsidian | Centre and event links on desktop and mobile. Reconcile after sleep, resume and synchronization. |
| Desktop system banner with Obsidian running | Test Web Notifications in the host on Windows and macOS, with Linux as a separate compatibility target. Electron's main-process API is distinct. [Electron](https://www.electronjs.org/docs/latest/api/notification) |
| Obsidian closed | Evaluate native scheduling or a companion on each platform. Verify Windows/macOS sleep and app exit, Apple local delivery and Android permission/exact alarms. [Apple](https://developer.apple.com/documentation/usernotifications/scheduling-a-notification-locally-from-your-app) · [Android](https://developer.android.com/about/versions/14/changes/schedule-exact-alarms) |
| Multiple devices | Compare per-device scheduling from synchronized rules with a push transport. Test duplicate prevention, delayed cancellations and offline reconciliation. |

Expose actual capability, permission and synchronization statuses for each device. Default lock-screen content is minimal.

## Widgets on desktop and mobile

Prototype one compact panel inside Obsidian on desktop and mobile. The system widget matrix covers Windows Widgets Board, macOS and iOS WidgetKit, and Android app widgets. Use a bounded, versioned projection with stable IDs, timestamp, expiry and permitted actions. Deep links resolve the live record after opening Obsidian. Test data isolation, stale display and return to the project with the app closed. [Windows Widgets](https://learn.microsoft.com/en-us/windows/apps/develop/widgets/widget-providers) · [WidgetKit](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date/) · [Android Widgets](https://developer.android.com/develop/ui/views/appwidgets/overview)

Catalogue outcomes include a day view or next event for calendars, selected rows or fields for tables and properties, counts or previews for boards, checklists, galleries and canvases, and a current value for charts and totals. Layout-only elements belong to composed cards. The scanner can be a shortcut. Camera access starts inside Obsidian after user interaction.

The in-app compact Agenda uses an in-memory snapshot containing a schema version, project ID, selected day and refresh time. Up to four entries carry bounded title, time and date labels. Events active on the selected day, including multi-day events, precede future events. Past completed events remain available in the full list. Actions are checked against the current snapshot and reach the existing calendar handlers. An external widget will require expiry and disclosure rules for titles, paths and other data.

## Acceptance order

1. Walk every scanner route. Cover collapsed or hidden properties, embedded and read-only records, target changes, conflicting edits, and creating a purchase without entering a command.
2. Test camera/input and actual writes on Windows, physical iPhone and Android. Include permission denial, mobile keyboard, offline states, repeat scans and note-write failures.
3. Verify one reminder path on Windows and mobile. Check macOS and other supported hosts separately for permission, sleep, foreground, background, exit, delayed sync and changed events.
4. Verify one compact card on desktop and mobile and one system-widget candidate per supported OS. Record working behavior and limits for each host.

Open decisions are receipt format and OCR quality, stable event identity and storage, closed-app scheduling by platform, and whether a native companion is viable.
