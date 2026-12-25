import "@ui/hub/remote/remote.css";
import "@ui/hub/settings/settings.css";
import { RemotePage } from "@ui/hub/remote/RemotePage";
import type { HubPageModule } from "../host";
import { PendingPage } from "../Pending";
import { remote } from "../shared/remote";

export const page: HubPageModule = (host) => ({
  component: (props) => {
    const { settings, data, actions } = host.shared(remote);
    if (!settings.value) return <PendingPage page="remote" />;
    // The sheet is only open over a page that has both; a Host that went away meanwhile leaves the last ones.
    const known = data.value;
    return <RemotePage {...props} settings={settings.value} {...(known ? { data: known } : {})} current={() => ({ settings: settings.value!, data: data.value ?? known! })} actions={actions} />;
  },
});
