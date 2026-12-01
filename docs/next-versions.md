# Projects Plus 3.7.3 and 3.7.4

[Русский](next-versions-RU.md) · [Roadmap](../ROADMAP.md)

Version 3.7.3 is available. The [project transfer guide](development-3.7.3.md) explains how to use it. Version 3.7.4 is planned.

## 3.7.3: synchronization, backups and project exchange

**data.json remains the authoritative settings store**, with normal operation using the in-memory model. The plugin can synchronize settings to a visible vault folder for copying, recovery and editing with AI tools. Incoming edits pass validation and conflict checks before application.

Share a ZIP containing configuration and selected notes/attachments. Recipients choose a destination; import verifies/extracts the package, remaps references and registers the project. Tag-based selection is retained with destination-tag collision checks. After success, users can keep the source archive or delete it through available trash.

A mirror exposes current settings, and versioned backups support recovery of earlier settings. Keep a separate vault backup to recover notes and attachments. The saved ZIP is available in the vault and can also be shared from the plugin on devices that support file sharing.

[3.7.3 architecture, stages and acceptance](plan-3.7.3.md).

## 3.7.4: bring the project closer on mobile

Explore compact project elements, system mobile widgets and event reminders on selected devices. First establish feasible iOS/Android integration, background behaviour, permissions and data refresh. In-Obsidian widgets and OS home-screen widgets are different tasks; a JavaScript timer cannot guarantee notification delivery after app closure.

[3.7.4 research plan](plan-3.7.4.md).

The proposed [receipt and product scanner](plan-3.7.4-scanner.md) will use available receipt data to fill purchase notes and barcode lookups to fill ingredient and nutrition records.

## Contribute a scenario

Useful input includes projects you want to share, required template dependencies and AI editing workflows. For widgets, specify the element, platform and action; for reminders, specify timing, target devices and offline expectations.

[Suggest a scenario](https://github.com/ParkPavel/obs-projects-plus/issues/new) · [Support development via Tribute](https://web.tribute.tg/d/Sh6).
