import type { HubPageModule } from "../host";
import { pendingPage } from "../Pending";

export const page: HubPageModule = () => pendingPage("conversation");
