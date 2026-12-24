import type { DashboardParts } from "@ui/hub/dashboard/DashboardPage";
import type { HubPageModule } from "../host";
import { pendingPage } from "../Pending";

export const page: HubPageModule<DashboardParts> = () => pendingPage("dashboard");
