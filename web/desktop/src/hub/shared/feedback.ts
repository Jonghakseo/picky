/** The feedback dialog, for everything that opens it: the sidebar, "Report a problem" on the service's card, and client-core (`dialog: "feedback"`). */
import { t } from "@ui/i18n";
import type { HubHost } from "../host";

/** The form is not there yet. */
export const openFeedback = (host: HubHost): void => host.say(t("desktop.hub.actionPending"));
