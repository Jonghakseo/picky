/** Recent activity on the Remote access page. Readable while remote access is off. */
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { t } from "../../i18n";
import { HubButton, Spinner } from "../components/buttons";
import { HubCaption, HubSettingsCard, HubSettingsRowContent } from "../components/cards";
import { HubMenuPicker } from "../components/menus";
import { HubSubsectionTitle } from "../components/states";
import { MENU_WIDTH } from "../constants";
import { activityRows } from "./activity";
import { RowMessage } from "./Entrance";
import { momentText } from "./model";
import type { RemoteActions, RemoteData } from "./types";

export function ActivitySection({ data, actions }: { data: RemoteData; actions: RemoteActions["activity"] }): JSX.Element {
  const { activity: { entries, hasMore, isLoading, deviceFilter }, devices, roomTitles, lock } = data;
  const isLocked = lock?.isLocked ?? false;
  const wasLocked = useRef(isLocked);
  useEffect(() => { if (entries.length === 0 && !isLoading) actions.reload(); }, []);
  // A lock, or its end, is news in the log.
  useEffect(() => {
    if (wasLocked.current !== isLocked) actions.reload();
    wasLocked.current = isLocked;
  }, [isLocked]);
  // The chosen device was revoked: show every device again.
  const isGone = deviceFilter !== undefined && !devices.some(({ id }) => id === deviceFilter);
  useEffect(() => { if (isGone) actions.filter(undefined); }, [isGone]);
  const now = Date.now();
  return (
    <section>
      <div class="hr-activity-head">
        <HubSubsectionTitle title={t("settings.remote.activity")} />
        <HubMenuPicker label={t("settings.remote.activity.filter.label")} width={MENU_WIDTH.standard} value={isGone ? undefined : deviceFilter} options={[{ value: undefined, title: t("settings.remote.activity.filter.all") }, ...devices.map(({ id, name }) => ({ value: id, title: name }))]} onChange={actions.filter} />
        <HubButton title={t("settings.remote.activity.refresh")} role="secondary" icon="arrow.clockwise" isEnabled={!isLoading} onPress={actions.reload} />
      </div>
      <div class="hr-activity-note"><HubCaption text={t("settings.remote.activity.detail")} /></div>
      <HubSettingsCard>
        {entries.length === 0 && (isLoading ? <HubSettingsRowContent><Spinner size={16} label={t("settings.remote.activity")} /></HubSettingsRowContent> : <RowMessage tone="neutral" text={hasMore ? t("settings.remote.activity.emptyRecent") : t("settings.remote.activity.empty")} />)}
        {activityRows(entries, devices, roomTitles).map((row) => (
          <HubSettingsRowContent key={row.id} class="hr-tight">
            <div class="hr-activity">{row.actor && <strong>{row.actor}</strong>}<span class="hb-selectable">{row.sentence}</span><time>{momentText(row.at, now)}</time></div>
            {(row.origin || row.isNewAddress) && <div class="hr-activity-origin">{row.origin && <span class="hb-selectable">{row.origin}</span>}{row.isNewAddress && <em>{t("settings.remote.activity.newAddress.badge")}</em>}</div>}
          </HubSettingsRowContent>
        ))}
        {hasMore && <HubSettingsRowContent><div><HubButton title={t("settings.remote.activity.more")} role="secondary" isBusy={isLoading} onPress={actions.loadMore} /></div></HubSettingsRowContent>}
      </HubSettingsCard>
    </section>
  );
}
