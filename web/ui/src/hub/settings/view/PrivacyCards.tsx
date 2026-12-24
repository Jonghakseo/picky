/** Settings > Notifications, permissions, and privacy. */
import type { JSX } from "preact";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubCardNote, HubSettingsCard, HubSettingsDetails, HubSettingsRow, HubSettingsRowContent, HubStatusText } from "../../components/cards";
import { HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { CONTROL_WIDTH } from "../../constants";
import { scrollTargetId } from "../../model/settings-targets";
import { useEditor } from "../editor";
import { PERMISSION_TEXT, permissionView, type PermissionRow } from "../model/permissions";
import { SwitchRow } from "./parts";

function NotificationCard(): JSX.Element {
  const { data: { app, core }, save } = useEditor();
  const setApp = (key: "notifyOnFailed" | "notifyOnWaitingForInput") => (isOn: boolean): void => void save({ app: [{ path: ["notifications", key], value: isOn }] });
  const setCore = (key: "notifications.newPicklesNotifyMainOnCompletion" | "notifications.newPicklesNotifyMacOSOnCompletion") => (isOn: boolean): void => void save({ core: { [key]: isOn } });
  return (
    <HubSettingsCard title={t("settings.overlayAndNotifications.subgroup.alerts")} id={scrollTargetId("privacy", "notifications")}>
      <SwitchRow title={t("hub.settings.notification.main")} detail={t("hub.settings.notification.main.detail")} isOn={core["notifications.newPicklesNotifyMainOnCompletion"]} onChange={setCore("notifications.newPicklesNotifyMainOnCompletion")} />
      <SwitchRow title={t("hub.settings.notification.completion")} detail={t("hub.settings.notification.completion.detail")} isOn={core["notifications.newPicklesNotifyMacOSOnCompletion"]} onChange={setCore("notifications.newPicklesNotifyMacOSOnCompletion")} />
      <SwitchRow title={t("hub.settings.notification.failure")} detail={t("hub.settings.notification.failure.detail")} isOn={app.notifications.notifyOnFailed} onChange={setApp("notifyOnFailed")} />
      <SwitchRow title={t("hub.settings.notification.input")} detail={t("hub.settings.notification.input.detail")} isOn={app.notifications.notifyOnWaitingForInput} onChange={setApp("notifyOnWaitingForInput")} />
    </HubSettingsCard>
  );
}

function Permission({ row }: { row: PermissionRow }): JSX.Element {
  const { actions } = useEditor();
  const { stateKey, tone, button } = permissionView(row);
  const { titleKey, purposeKey } = PERMISSION_TEXT[row.target];
  return (
    <HubSettingsRow title={t(titleKey)} detail={t(purposeKey)} controlWidth={CONTROL_WIDTH.paired}>
      <HubStatusText text={t(stateKey)} tone={tone} />
      {button && <HubButton title={t(button.titleKey)} role="secondary" icon={button.icon} isBusy={row.isBusy ?? false} label={`${t(button.titleKey)}, ${t(titleKey)}`} onPress={() => actions.requestPermission(row.target)} />}
    </HubSettingsRow>
  );
}

function DataCard(): JSX.Element {
  const { data: { classification: state }, actions } = useEditor();
  return (
    <HubSettingsCard title={t("hub.settings.data.title")}>
      <HubSettingsRow title={t("hub.settings.classification.title")} detail={t("hub.settings.classification.summary")}>
        {state.isOn === undefined ? <HubStatusText text={t("hub.settings.classification.unknown")} /> : <HubSwitch label={t("hub.settings.classification.title")} hint={t("hub.settings.classification.accessibilityHint")} isOn={state.isOn} isEnabled={!state.isUpdating && !state.isResetting} onChange={actions.setClassification} />}
      </HubSettingsRow>
      {(state.isUpdating || state.loadError !== undefined || state.updateError !== undefined) && (
        <HubSettingsRowContent isJoined>
          {state.isUpdating && <HubInlineStatus tone="neutral" message={t("hub.settings.classification.saving")} />}
          {state.loadError !== undefined ? <HubInlineStatus tone="error" message={state.loadError} action={{ title: t("hub.common.retry"), onPress: actions.reloadClassification }} /> : state.updateError !== undefined && <HubInlineStatus tone="error" message={state.updateError} />}
        </HubSettingsRowContent>
      )}
      <HubSettingsDetails isJoined title={t("hub.settings.classification.disclosureTitle")} details={[t("hub.settings.classification.disclosure")]} />
      <HubCardNote text={t("hub.settings.privacy.notice")} />
    </HubSettingsCard>
  );
}

export function PrivacyCards(): JSX.Element {
  const { data: { permissions } } = useEditor();
  return (
    <>
      <NotificationCard />
      {permissions && permissions.length > 0 && <HubSettingsCard title={t("hub.settings.permissions.title")} summary={t("hub.settings.permissions.summary")}>{permissions.map((row) => <Permission key={row.target} row={row} />)}</HubSettingsCard>}
      <DataCard />
    </>
  );
}
