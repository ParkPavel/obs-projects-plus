# 3.7.4 plan · Scanner, widgets and reminders

[Русский](plan-3.7.4-RU.md) · [Roadmap](../ROADMAP.md) · [3.7.3 foundation](plan-3.7.3.md)

[Architecture, entry points, settings and platforms](architecture-3.7.4.md)

Status: **research plan following the 3.7.3 release**. Platform support depends on the prototype results.

## Goal and scope

Make today's overview, the next appointment, tasks, metrics and project views available on desktop and mobile, with configurable event reminders on selected devices. Catalogue each element by platform, including available content, actions and access to the full view.

Separate compact blocks **inside Obsidian** from **system widgets**. Apple requires a [WidgetKit application extension](https://developer.apple.com/documentation/widgetkit/creating-a-widget-extension); Android has [its own app-widget system](https://developer.android.com/develop/ui/views/appwidgets/overview). A JavaScript plugin alone cannot add an extension target to the host application. First investigate public Obsidian capabilities, a supported native bridge, a companion application or an explicitly limited alternative. Access to Obsidian source code/private APIs or approval to ship a companion is not assumed.

## Data and actions

Build on 3.7.3 definitions with a limited read projection: project/element ID, schema version, revision, updated-at time, small payload, stale status and permitted actions. The widget is not another configuration owner. Actions check current revisions; a stale card cannot overwrite newer state.

Create a desktop and mobile platform matrix for every element covering size, content, actions, updates, privacy and operation when Obsidian is closed. Initial candidates include the next appointment, daily Agenda, a metric and a project shortcut.

A companion does not automatically gain access to Obsidian's sandbox or iCloud files. Verify permissions, the exchange channel, offline behaviour and absence of default network disclosure. Snapshot displays must show when their data became stale.

## Reminder delivery

Define stable event/reminder identity, schedule/rule, time zone, recurrence, selected devices, event revision and cancellation. Distinguish all-day dates from instants and specify DST/time-zone changes.

Keep three modes separate: in-app reminders, locally scheduled system notifications and remote push. A JS timer or Obsidian Notice is not delivery after app closure. [Apple's local-notification API](https://developer.apple.com/documentation/usernotifications/scheduling-a-notification-locally-from-your-app) needs a native integration; [Android 13+ notification permission](https://developer.android.com/develop/ui/compose/notifications/notification-permission) is a separate platform constraint. Neither capability automatically becomes available to a community plugin.

Track created/scheduled/updated/cancelled/rejected/unknown states. OS acceptance is not proof that a person saw an alert. Test permissions, Focus, battery/background limits, restart and reboot. Moving/deleting events cancels outdated schedules; resync is idempotent. Explicitly choose “all selected devices” or “one primary”; do not promise global exactly-once delivery without coordination.

If remote push needs a service, separately decide consent, cost, device-address retention and data minimization. Real tokens stay out of shared notes/templates. Public wording remains “investigating delivery on selected devices” until a platform prototype supports stronger claims.

## Receipt and product scanner

Version 3.7.4 includes a shared **Fill with scanner** note tool. It opens from Properties, record actions and the new-note form. [Scanner specification and acceptance criteria](plan-3.7.4-scanner.md)

## Milestones

| Stage | Observable exit condition |
| --- | --- |
| W0: platform feasibility | Public API/constraint matrix and a viable bridge/companion route, or documented absence of one, for each OS. |
| W1: projection | Small versioned snapshots and deep links independent of UI components. |
| W2: one OS widget | Trials on desktop and mobile target platforms with closed app, stale state, lock screen and return to the correct project. |
| N0: event model | Time zones, recurrence, move/delete, identity and conflicting schedules verified independently of transport. |
| N1: one notification channel | Real-device permission/refusal, schedule/cancel, restart and changed-event trials with recorded limits. |
| N2: multiple devices | Device selection, offline/resync, duplicates, missed events and primary-device changes. |
| W3: catalogue expansion | Every element has a support level and acceptance scenario, not a misleading empty widget. |

Decide on system widgets and reminders after W0/N1. Decide the scanner scope separately after S0–S3. A native companion requires its own decision.

The Windows prototype uses the standard Obsidian Start menu entry. Its queue check launches each operation in a separate process and inspects the OS queue after that process exits. Rescheduling adds the new time before removing the old entry and retains one entry for the same ID on retry. The OS receives a schedule ID, delivery time and generic notification text. On Windows 10 build 19045 the queue checks passed, while a probe with its popup suppressed did not appear in notification history. WinRT also documents a restriction on scheduling from standard desktop apps. The next delivery prototype needs its own supported app registration, history and visible banner checks after Obsidian exits, and cancellation on rule updates. [Prototype](../scripts/experimental/windows-reminder.ps1) · [Queue check](../scripts/experimental/test-windows-reminder.ps1) · [WinRT restrictions](https://learn.microsoft.com/en-us/uwp/api/windows.ui.notifications.toastnotificationmanager) · [Scheduling with Windows App SDK](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-scheduled)
