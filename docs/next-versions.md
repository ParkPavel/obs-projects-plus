# Projects Plus 3.7.3 and 3.7.4

[Русский](next-versions-RU.md) · [Roadmap](../ROADMAP.md)

The [3.7.3 project transfer guide](development-3.7.3.md) and [3.7.4 scanner and reminders guide](release-3.7.4.md) describe how to use these versions.

## 3.7.3: synchronization, backups and project exchange

**data.json remains the authoritative settings store**, with normal operation using the in-memory model. The plugin can synchronize settings to a visible vault folder for copying, recovery and editing with AI tools. Incoming edits pass validation and conflict checks before application.

Share a ZIP containing configuration and selected notes/attachments. Recipients choose a destination; import verifies/extracts the package, remaps references and registers the project. Tag-based selection is retained with destination-tag collision checks. After success, users can keep the source archive or delete it through available trash.

A mirror exposes current settings, and versioned backups support recovery of earlier settings. Keep a separate vault backup to recover notes and attachments. The saved ZIP is available in the vault and can also be shared from the plugin on devices that support file sharing.

[3.7.3 architecture, stages and acceptance](plan-3.7.3.md).

## 3.7.4 · Project tools on desktop and mobile

Version 3.7.4 adds scanning for receipt and product notes, calendar-view reminder defaults, note overrides, desktop banners while Obsidian is running, and manual calendar export. See the [guide and platform support](release-3.7.4.md).

System widgets, native phone notifications, and automatic calendar sync remain on the [roadmap](../ROADMAP.md).

## Contribute a scenario

Useful input includes projects you want to share, required template dependencies and AI editing workflows. For widgets, specify the element, platform and action; for reminders, specify timing, target devices and offline expectations.

[Suggest a scenario](https://github.com/ParkPavel/obs-projects-plus/issues/new) · [Support development via Tribute](https://web.tribute.tg/d/Sh6).
