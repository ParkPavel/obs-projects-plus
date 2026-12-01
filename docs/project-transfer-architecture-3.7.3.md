# Project installation and management in Projects Plus 3.7.3

[Full Russian specification](project-transfer-architecture-3.7.3-RU.md) · [Previous UX iteration](project-management-ux-3.7.3.md)

Architecture decision from the iPhone test of candidate `249c5b27`. These are implementation requirements.

The exact ZIP in the screenshots contains two project configurations, a manifest, and zero notes or attachments. The mobile dialog reports three prepared entries, shows the internal staging path and hash, and leaves the destination blank behind a placeholder. A read-only run of the production planner against an empty recipient inventory found two missing folder bindings and two source scope decisions. The screenshots do not establish a failed disk write. A separate configuration picker displays hashed paths as names and overflows horizontally.

## Entry points and import flow

Keep Import project and Create project on the persistent empty screen. The Projects menu inside the plugin and the Obsidian settings tab open the same management actions. Project settings and backup history start from the selected project card. Every entry point routes a pending import to the same recovery screen.

Use one window for archive selection, contents and destination, unresolved choices, and final confirmation. The first preview shows the root project, related projects, note and attachment counts, a proposed value for the destination, and a checked Keep original ZIP option. Continue runs the existing preparation and planner. Show only choices that need attention. The final button says Import project. After verified publication, Open project uses the newly assigned root project ID. Keep internal IDs, checksums and staging paths in expandable technical details.

For settings-only archives, say so explicitly. Offer a separate proposed empty source folder for each missing folder binding or let the user choose an existing folder. Represent empty folders in the checked plan and recovery journal. Preserve folder recursion. Restrict the imported root project's tag sources, including native queries over tags, to the import folder. Require a destination without existing notes in that scope. Users can adjust the restriction in the project's source settings afterward. Keep unsupported queries and ambiguous links visible as actionable issues. Changing the archive, destination or choices recomputes the plan and invalidates dependent confirmations. Recheck the archive and destination before writing and preserve recovery on interruption.

## Names and mobile controls

Use readable project names and dates for ZIP archives, readable project names for new configuration files, and project name plus date for backup history. Keep ownership and revision identity in existing documents and indexes. Allocate portable names with collision numbering. Label old files by project using their validated identity. Physical migration of existing paths needs an independently recoverable index update. Show settings changes using the name of the affected view or field. Put raw keys and paths in technical details.

Package settings only, notes from existing project sources, a folder, an exact tag or selected files. Offer linked files separately and preview the resulting contents. The release ZIP records one root project as the owner of its notes and attachments. Related projects contribute their configurations. Record the sender's resolved targets when both files travel in the archive. For other links, offer an explicit recipient binding or keep the link text. Earlier test ZIPs must be exported again from the source vault.

Keep the mobile header and next action above the keyboard with one scrollable body. Use inline selection for folders, bindings and versions. Long names wrap. Search by name and optional secondary path. Preserve draft values, focus and accessible status when reporting errors or navigating back.

Use the Obsidian modal heading, settings rows and theme tokens across project management, transfer, backups and configuration review. Keep one primary action for the current step. Reveal the import destination after verification, and show Save only after reviewing export contents. Move focus to the preview when it is ready. After saving, keep the archive path visible and offer Share when the host supports it. Use expandable details for technical information and utilities.

## Acceptance

Export a ZIP using the release candidate and import it on desktop and a physical iPhone. Open the resulting root project. Cover settings-only archives, packages with notes, tags shared with notes outside the target folder, repeated imports, path collisions, changes after preview, recovery, long names and open keyboards. Verify that earlier test archives prompt the user to export the project again.
