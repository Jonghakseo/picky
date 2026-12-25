/** Settings > Advanced and diagnostics: the Pi runtime, built-in tools, app control. */
import type { JSX } from "preact";
import { useEffect } from "preact/hooks";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubCardNote, HubDisclosureRow, HubSettingsCard, HubSettingsDetails, HubSettingsRow } from "../../components/cards";
import { useHub } from "../../components/environment";
import { confirm } from "../../components/modal";
import { HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { CONTROL_WIDTH } from "../../constants";
import { scrollTargetId } from "../../model/settings-targets";
import { useEditor } from "../editor";
import { actionSpeedOptions, awayDelayOptions, BUILTIN_TOOLS, chromeAnswerOptions, enabledToolCount, showsDeviceControl, withTool } from "../model/tools";
import type { AppSettings, SettingValue } from "../model/types";
import { draftValue } from "../model/draft";
import { MenuRow, PathRow, SavedSection, SwitchRow } from "./parts";

export interface ToolsFold {
  isOpen: boolean;
  onToggle: (isOpen: boolean) => void;
  /** The fold's content is on the page: a link that waited for it can scroll now. */
  onShown: () => void;
}

function BuiltinTools({ onShown }: { onShown: () => void }): JSX.Element {
  const { data: { core }, save } = useEditor();
  const { mainAgentName } = useHub();
  useEffect(() => onShown(), []);
  const disabled = core["mainAgent.disabledBuiltinTools"];
  return (
    <SavedSection section="builtinTools" id={scrollTargetId("advanced", "builtinTools")}>
      <div>
        <HubCardNote text={t("settings.section.builtinTools.note", mainAgentName)} />
        {BUILTIN_TOOLS.map(({ name, titleKey, detailKey }) => <HubSettingsRow key={name} title={<>{t(titleKey)}<code>{name}</code></>} detail={t(detailKey)}><HubSwitch label={t(titleKey)} isOn={!disabled.includes(name)} onChange={(isOn) => void save({ core: { "mainAgent.disabledBuiltinTools": withTool(disabled, name, isOn) } }, "builtinTools")} /></HubSettingsRow>)}
      </div>
    </SavedSection>
  );
}

function RuntimeCard({ tools }: { tools: ToolsFold }): JSX.Element {
  const { data: { app, core }, draft } = useEditor();
  return (
    <SavedSection section="piRuntime">
      <HubSettingsCard title={t("hub.settings.runtime.title")} summary={t("settings.mainAgent.summary.runtime")}>
        <PathRow section="piRuntime" field="piBinaryPath" kind="piProgram" title={t("settings.field.piBinaryPath")} placeholder={t("settings.field.piBinaryPath.placeholder")} saved={app.piBinaryPath} startsAt={draftValue(draft("piRuntime"), "piCodingAgentDir", app.piCodingAgentDir)} />
        <PathRow section="piRuntime" field="piCodingAgentDir" kind="piFolder" title="PI_CODING_AGENT_DIR" placeholder={t("settings.field.piCodingAgentDir.placeholder")} saved={app.piCodingAgentDir} />
        <HubDisclosureRow title={t("hub.settings.builtinTools.disclosure", enabledToolCount(core["mainAgent.disabledBuiltinTools"]), BUILTIN_TOOLS.length)} isExpanded={tools.isOpen} onToggle={tools.onToggle}><BuiltinTools onShown={tools.onShown} /></HubDisclosureRow>
        <HubSettingsDetails details={[t("settings.field.piBinaryPath.note"), t("settings.field.piCodingAgentDir.note")]} />
      </HubSettingsCard>
    </SavedSection>
  );
}

function DeviceControlCard(): JSX.Element | null {
  const { data: { app, core }, save } = useEditor();
  if (!showsDeviceControl(core["mainAgent.disabledBuiltinTools"])) return null;
  const set = (key: keyof AppSettings) => (value: SettingValue): void => void save({ app: [{ path: [key], value }] });
  const slot = { controlWidth: CONTROL_WIDTH.menu };
  return (
    <HubSettingsCard title={t("settings.deviceControl.title")}>
      <MenuRow {...slot} title={t("settings.deviceControl.actionSpeed.title")} detail={t("settings.deviceControl.actionSpeed.detail")} value={app.deviceControlActionSpeed} options={actionSpeedOptions()} onChange={set("deviceControlActionSpeed")} />
      <MenuRow {...slot} title={t("settings.deviceControl.chromeAutoAllow.title")} detail={t("settings.deviceControl.chromeAutoAllow.detail")} value={app.chromeAutoAllow} options={chromeAnswerOptions()} onChange={set("chromeAutoAllow")} />
      <MenuRow {...slot} title={t("settings.deviceControl.awayDelay.title")} detail={t("settings.deviceControl.awayDelay.detail")} value={app.deviceControlAwayDelay} options={awayDelayOptions()} onChange={set("deviceControlAwayDelay")} />
      <SwitchRow {...slot} title={t("settings.deviceControl.ignoreKeepAwake.title")} detail={t("settings.deviceControl.ignoreKeepAwake.detail")} isOn={app.deviceControlIgnoresKeepAwakeTools} onChange={set("deviceControlIgnoresKeepAwakeTools")} />
    </HubSettingsCard>
  );
}

function DiagnosticsCard(): JSX.Element {
  const { data: { classificationReset: reset }, actions } = useEditor();
  const { modals } = useHub();
  const ask = (): void => void confirm(modals, { title: t("hub.settings.statisticsReset.dialog.title"), message: t("hub.settings.statisticsReset.dialog.message"), confirmTitle: t("hub.settings.statisticsReset.dialog.confirm"), onConfirm: actions.resetClassification });
  return (
    <>
      <HubSettingsCard title={t("hub.settings.diagnostics.title")}>
        <HubSettingsRow title={t("hub.settings.shellCommand")} detail={t("hub.settings.shellCommand.detail")}><HubButton id="hub-shell-command" title={t("hub.settings.shellCommand.action")} role="secondary" icon="terminal" onPress={actions.manageCommand} /></HubSettingsRow>
        <HubSettingsRow title={t("hub.settings.statisticsReset")} detail={t("hub.settings.statisticsReset.detail")}><HubButton id="hub-statistics-reset" title={t("hub.settings.statisticsReset.action")} role="danger" isBusy={reset.kind === "pending"} onPress={ask} /></HubSettingsRow>
      </HubSettingsCard>
      {reset.kind === "pending" && <HubInlineStatus tone="neutral" message={t("hub.settings.statisticsReset.pending")} />}
      {reset.kind === "success" && <HubInlineStatus tone="success" message={t("hub.settings.statisticsReset.success")} />}
      {reset.kind === "failed" && <HubInlineStatus tone="error" message={reset.message} />}
    </>
  );
}

export const AdvancedCards = ({ tools }: { tools: ToolsFold }): JSX.Element => <><RuntimeCard tools={tools} /><DeviceControlCard /><DiagnosticsCard /></>;
