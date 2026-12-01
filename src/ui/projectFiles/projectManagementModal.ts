import type { App } from "obsidian";
import { get } from "svelte/store";
import { i18n } from "src/lib/stores/i18n";
import ProjectManagement from "src/ui/settings/ProjectManagement.svelte";
import { createTransferLayout, ProjectTransferModal as Modal } from "./transferModal";
import type { ConfigurationApplyMode } from "./configurationService";

interface ProjectManagementActions {
  onCreate(): void;
  onImport(): Promise<void>;
  onCopies(): void;
  onShare(id: string): Promise<void>;
  onConfiguration(mode: ConfigurationApplyMode, id: string): Promise<void>;
  onOpen(id: string): boolean;
}

export class ProjectManagementModal extends Modal {
  private component: ProjectManagement | undefined;

  constructor(app: App, private readonly actions: ProjectManagementActions) {
    super(app);
    this.containerEl.addClass("ppp-modal");
  }

  onOpen(): void {
    this.setTitle(get(i18n).t("project-manager.title"));
    const { body, actions } = createTransferLayout(this.contentEl);
    actions.hidden = true;
    this.component = new ProjectManagement({ target: body, props: { ...this.actions, showHeading: false } });
  }

  onClose(): void {
    this.component?.$destroy();
    this.component = undefined;
    this.contentEl.empty();
  }
}
