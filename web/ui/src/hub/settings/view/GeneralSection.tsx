/** Settings > General: language, start-up, look, text sizes, updates (`PickyHubGeneralControls`). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, Spinner } from "../../components/buttons";
import { HubCaption, HubSettingsCard, HubSettingsRow, HubSettingsRowContent, HubStatusText } from "../../components/cards";
import { useHub } from "../../components/environment";
import { confirm } from "../../components/modal";
import { HubSwitch } from "../../components/toggles";
import { CONTROL_WIDTH } from "../../constants";
import { updateButton, updateStatusText, updateTone, updateToneIcon, type UpdateState, type UpdateTone } from "../../model/update-status";
import { useEditor } from "../editor";
import { backgroundHostRow } from "../model/background-host";
import { appScaleOptions, contentScaleOptions } from "../model/tools";
import type { SettingValue } from "../model/types";
import { MenuRow, SwitchRow } from "./parts";

function LoginItemRow(): JSX.Element | null {
  const { data: { loginItem }, actions } = useEditor();
  if (!loginItem) return null;
  const { isOn, needsApproval, error } = loginItem;
  return (
    <>
      <SwitchRow title={t("settings.general.openAtLogin.toggle")} detail={needsApproval ? t("settings.general.openAtLogin.requiresApproval") : t("settings.general.openAtLogin.short")} isOn={isOn} onChange={actions.setLoginItem} />
      {(needsApproval || error !== undefined) && (
        <HubSettingsRowContent isJoined>
          {needsApproval && <HubButton title={t("settings.general.openAtLogin.openLoginItems")} role="secondary" icon="gear" onPress={() => actions.openSystemSettings("loginItems")} />}
          {error !== undefined && <HubCaption text={t("settings.general.openAtLogin.error", error)} tone="danger" />}
        </HubSettingsRowContent>
      )}
    </>
  );
}

function BackgroundHostRows(): JSX.Element | null {
  const { data: { backgroundHost: state }, actions } = useEditor();
  const { modals } = useHub();
  const row = backgroundHostRow(state);
  if (!state || !row) return null;
  const change = (isOn: boolean): void => {
    if (isOn || !row.confirmsTurnOff) return actions.setBackgroundHost(isOn);
    confirm(modals, { title: t("settings.general.backgroundHost.turnOffConfirm.title"), message: t("settings.general.backgroundHost.turnOffConfirm.body"), confirmTitle: t("settings.general.backgroundHost.turnOff"), onConfirm: () => actions.setBackgroundHost(false) });
  };
  const restart = (): void => void confirm(modals, { title: t("settings.general.backgroundHost.restartConfirm.title"), message: t("settings.general.backgroundHost.restartConfirm.body"), confirmTitle: t("settings.general.backgroundHost.restart"), confirmRole: "primary", onConfirm: actions.restartBackgroundHost });
  return (
    <>
      <SwitchRow title={t("settings.general.backgroundHost.toggle")} detail={t("settings.general.backgroundHost.note")} isOn={state.isOn} isEnabled={!state.isBusy} onChange={change} />
      {row.hasFollowUp && (
        <HubSettingsRowContent isJoined>
          {row.statusKey && <HubCaption text={t(row.statusKey)} />}
          {row.showsOpenLoginItems && <div><HubButton title={t("settings.general.openAtLogin.openLoginItems")} role="secondary" icon="gear" onPress={() => actions.openSystemSettings("loginItems")} /></div>}
          {row.showsRestart && <div class="hs-action-note"><HubButton title={t("settings.general.backgroundHost.restart")} role="secondary" icon="arrow.clockwise" isBusy={state.isBusy} onPress={restart} /><HubCaption text={t("settings.general.backgroundHost.restartNote")} /></div>}
          {state.stopFailed && <HubCaption text={t("hub.menu.stopBackgroundFailed.title")} tone="danger" />}
          {state.error !== undefined && <HubCaption text={t("settings.general.backgroundHost.error", state.error)} tone="danger" />}
        </HubSettingsRowContent>
      )}
    </>
  );
}

/** Only while a theme is applied, whoever applied it. It goes with the theme. */
function ThemeRow(): JSX.Element | null {
  const { data: { app: { uiTheme } }, actions } = useEditor();
  const { modals } = useHub();
  const [failed, setFailed] = useState(false);
  if (!uiTheme) return null;
  const reset = (): void => {
    setFailed(false);
    void actions.resetTheme().then((ok) => setFailed(!ok), () => setFailed(true));
  };
  return (
    <HubSettingsRow title={t("hub.settings.theme")} controlWidth={CONTROL_WIDTH.wide}>
      <span class="hs-wide-gap">
        {failed ? <HubStatusText text={t("hub.settings.theme.reset.failed")} tone="danger" /> : <HubStatusText text={uiTheme.name ?? t("hub.settings.theme.unnamed")} isCut />}
        <HubButton title={t("hub.settings.theme.reset")} role="secondary" onPress={() => void confirm(modals, { title: t("hub.settings.theme.reset.dialog.title"), message: t("hub.settings.theme.reset.dialog.message"), confirmTitle: t("hub.settings.theme.reset.dialog.confirm"), onConfirm: reset })} />
      </span>
    </HubSettingsRow>
  );
}

const TONE_CLASS: Record<UpdateTone, string> = { neutral: "tertiary", progress: "secondary", success: "success", danger: "danger", action: "action" };

function UpdateControl({ update, onRun }: { update: UpdateState; onRun: () => void }): JSX.Element {
  const button = updateButton(update);
  const { status } = update;
  const tone = status && updateTone(status);
  const icon = tone && updateToneIcon(tone);
  return (
    <span class="hs-update">
      {status && tone && (
        <span class={`hs-update-status hb-tone-${TONE_CLASS[tone]}`} data-quiet={tone === "neutral" || undefined} role="status">
          {tone === "progress" ? <Spinner size={12} /> : icon && <Icon name={icon} size={13} />}
          {updateStatusText(status, update.currentVersion, Date.now())}
        </span>
      )}
      <HubButton title={t(button.titleKey)} role={button.isPrimary ? "primary" : "secondary"} isEnabled={button.isEnabled} onPress={onRun} />
    </span>
  );
}

export function GeneralSection(): JSX.Element {
  const { data: { app, update }, actions, save } = useEditor();
  const set = (path: string[], value: SettingValue): void => void save({ app: [{ path, value }] });
  return (
    <>
      <HubSettingsCard>
        <MenuRow title={t("settings.general.language.label")} detail={t("settings.general.language.note")} value={app.appLanguage} options={[{ value: "system", title: t("settings.language.system") }, { value: "en", title: t("settings.language.en") }, { value: "ko", title: t("settings.language.ko") }]} onChange={(language) => set(["appLanguage"], language)} />
        <LoginItemRow />
        <BackgroundHostRows />
        <MenuRow title={t("hub.settings.appearance")} value={app.appearance} options={[{ value: "dark", title: t("hub.settings.appearance.dark") }, { value: "light", title: t("hub.settings.appearance.light") }]} onChange={(appearance) => set(["appearance"], appearance)} />
        <ThemeRow />
        <MenuRow title={t("hub.settings.fontScale")} detail={t("hub.settings.fontScale.detail")} value={app.fontScales.app} options={appScaleOptions} onChange={(scale) => set(["fontScales", "app"], scale)} />
        <MenuRow title={t("hub.settings.reportFontScale")} detail={t("hub.settings.reportFontScale.detail")} value={app.fontScales.markdownReport} options={contentScaleOptions} onChange={(scale) => set(["fontScales", "markdownReport"], scale)} />
        <MenuRow title={t("hub.settings.terminalFontScale")} detail={t("hub.settings.terminalFontScale.detail")} value={app.fontScales.terminal} options={contentScaleOptions} onChange={(scale) => set(["fontScales", "terminal"], scale)} />
      </HubSettingsCard>
      <HubSettingsCard title={t("hub.settings.updates.title")}>
        <SwitchRow title={t("hub.settings.autoUpdates")} isOn={app.updatesAutomaticChecksEnabled} onChange={(isOn) => set(["updatesAutomaticChecksEnabled"], isOn)} />
        <HubSettingsRow title={t("hub.settings.checkUpdates")} detail={t("hub.settings.checkUpdates.detail")} controlWidth={CONTROL_WIDTH.wide}><UpdateControl update={update ?? { currentVersion: "" }} onRun={actions.runUpdate} /></HubSettingsRow>
      </HubSettingsCard>
    </>
  );
}

/** The same login switch in a first-run list, smaller (`PickyLoginItemSettingRow` with `hubChecklist`). */
export function LoginItemChecklistRow({ state, onChange, onOpenSettings }: { state: { isOn: boolean; needsApproval: boolean; error?: string }; onChange: (isOn: boolean) => void; onOpenSettings: () => void }): JSX.Element {
  return (
    <div class="hs-login-checklist">
      <div><span>{t("settings.general.openAtLogin.toggle")}</span><HubSwitch label={t("settings.general.openAtLogin.toggle")} size="small" isOn={state.isOn} onChange={onChange} /></div>
      <HubCaption text={state.needsApproval ? t("settings.general.openAtLogin.requiresApproval") : t("settings.general.openAtLogin.note")} />
      {state.needsApproval && <button type="button" class="hs-inline-link hb-focus" onClick={onOpenSettings}>{t("settings.general.openAtLogin.openLoginItems")}</button>}
      {state.error !== undefined && <HubCaption text={t("settings.general.openAtLogin.error", state.error)} tone="danger" />}
    </div>
  );
}
