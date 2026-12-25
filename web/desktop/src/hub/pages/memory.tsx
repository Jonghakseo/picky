import "@ui/hub/memory/memory.css";
import { MemoryPage } from "@ui/hub/memory/MemoryPage";
import type { HubPageModule } from "../host";
import { memory } from "../shared/memory";

/** Without the Host the page keeps what it shows; back on the line it reads the list again, as on a new visit. */
export const page: HubPageModule = (host) => ({ component: (props) => <MemoryPage {...props} isActive={props.isActive && host.isConnected.value} model={host.shared(memory)} /> });
