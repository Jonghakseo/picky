/** What the page's parts do beyond the model: dialogs, other pages. */
import type { HubNavigator } from "../../model/navigator";
import type { ModalHost } from "../../model/modal-host";
import type { PluginItem } from "../model/item";
import type { RecommendationNotice } from "../model/recommendation";
import type { PluginsModel } from "../model/store";
import type { PluginResource } from "../model/types";

export interface PageActions {
  model: PluginsModel;
  modals: ModalHost;
  navigator: HubNavigator;
  showPlugin(item: PluginItem): void;
  askRemove(item: PluginItem): void;
  askRemoveReplaced(notice: RecommendationNotice): void;
  showResource(resource: PluginResource): void;
  askRemovePackage(resource: PluginResource): void;
  askTrash(resource: PluginResource): void;
  showRoles(): void;
  showSchedule(): void;
}
