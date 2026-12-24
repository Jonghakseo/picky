/** A page whose data client-core does not have yet: its title, and that it is not connected. */
import type { JSX } from "preact";
import { t } from "@ui/i18n";
import { HubColumn, HubInlineStatus, HubPageHeader } from "@ui/hub/components/states";
import { PAGE_TITLE_KEY, type HubPageId } from "@ui/hub/model/pages";
import type { HubPageEntry } from "@ui/hub/shell/registry";

export const PendingPage = ({ page }: { page: HubPageId }): JSX.Element => (
  <HubColumn>
    <HubPageHeader title={t(PAGE_TITLE_KEY[page])} subtitle="" />
    <HubInlineStatus tone="neutral" message={t("desktop.hub.pagePending")} />
  </HubColumn>
);

export const pendingPage = (page: HubPageId): HubPageEntry => ({ component: () => <PendingPage page={page} /> });
