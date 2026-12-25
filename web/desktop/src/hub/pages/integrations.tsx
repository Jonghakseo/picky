import "@ui/hub/integrations/integrations.css";
import { IntegrationsPage } from "@ui/hub/integrations/IntegrationsPage";
import type { ClientFile } from "@ui/hub/integrations/model/gmail-setup";
import type { HubPageModule } from "../host";
import { integrations } from "../shared/integrations";

/** The browser's own file dialog, which a desktop shell shows as the system's. */
function chooseClientFile(): Promise<ClientFile | undefined> {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: ".json,application/json" });
  return new Promise((resolve) => {
    input.addEventListener("change", () => resolve(input.files?.[0]));
    input.addEventListener("cancel", () => resolve(undefined));
    input.click();
  });
}

export const page: HubPageModule = (host) => ({
  component: (props) => <IntegrationsPage {...props} isActive={props.isActive && host.isConnected.value} {...host.shared(integrations)} onUseExample={host.fillConversation} onChooseClientFile={chooseClientFile} />,
});
