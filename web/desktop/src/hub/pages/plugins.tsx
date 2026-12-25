import "@ui/hub/plugins/plugins.css";
import { PluginsPage } from "@ui/hub/plugins/PluginsPage";
import type { HubPageModule } from "../host";
import { plugins } from "../shared/plugins";

/** Without the Host the page keeps what it shows; back on the line it reads everything again, as on a new visit. */
export const page: HubPageModule = (host) => ({ component: (props) => <PluginsPage {...props} isActive={props.isActive && host.isConnected.value} model={host.shared(plugins)} /> });
