import type { HubPageModule } from "../host";
import type { StatisticsParts } from "../parts";
import { pendingPage } from "../Pending";

export const page: HubPageModule<StatisticsParts> = () => pendingPage("statistics");
