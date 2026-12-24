/** Settings > Accounts and agents: the main agent and the models (`PickyMainAgentSettingsContent`). */
import type { JSX } from "preact";
import { useEffect } from "preact/hooks";
import { t } from "../../../i18n";
import { HubButton, Spinner } from "../../components/buttons";
import { HubSettingsCard, HubSettingsDetails, HubSettingsRow, HubSettingsSubheading } from "../../components/cards";
import { px, useHub } from "../../components/environment";
import { HubMenuPicker, type MenuOption } from "../../components/menus";
import { HubSwitch } from "../../components/toggles";
import { CONTROL_WIDTH, MENU_WIDTH } from "../../constants";
import { stacksRows } from "../../model/layout";
import { scrollTargetId } from "../../model/settings-targets";
import { useEditor } from "../editor";
import {
  automaticTitles, bundleDetail, bundleOptions, bundlePatch, currentBundle, followTitle, lacksFastMode, modelOptions, thinkingTitle, THINKING_LEVELS, tierModel, TIERS, withTier,
  type BackgroundModel, type PickleThinkingLevel, type ThinkingLevel, type Tier,
} from "../model/models";
import { NameEditor } from "./NameEditor";
import { PathRow, SavedSection, SwitchRow } from "./parts";

function AgentCard(): JSX.Element {
  const { data: { app, identity }, actions } = useEditor();
  return (
    <HubSettingsCard title={t("settings.mainAgent.card.title")}>
      <HubSettingsRow title={t("mainAgent.name.field")} detail={t("settings.mainAgent.summary.name")} controlWidth={CONTROL_WIDTH.nameEditor} hasField><NameEditor identity={identity} actions={actions.identity} /></HubSettingsRow>
      <PathRow section="mainAgent" field="mainAgentCwd" kind="mainAgentFolder" title={t("settings.field.pickyCwd")} detail={t("settings.mainAgent.workspace.detail")} placeholder="~/" saved={app.mainAgentCwd} />
      <HubSettingsRow title={t("settings.field.agentsFile")} detail={t("settings.mainAgent.summary.instructions")}><HubButton title={t("settings.action.openAgentsFile")} role="secondary" icon="doc.text" onPress={() => app.mainAgentCwd !== "" && actions.openAgentsFile()} /></HubSettingsRow>
    </HubSettingsCard>
  );
}

/** Column names above the menus; not needed when each menu stands under its own title. */
function ModelColumns(): JSX.Element | null {
  const { contentWidth, fontScale } = useHub();
  if (stacksRows(contentWidth, fontScale)) return null;
  return <div class="hs-columns" aria-hidden="true"><span style={{ width: px(MENU_WIDTH.model) }}>{t("settings.taskModels.model")}</span><span style={{ width: px(MENU_WIDTH.reasoning) }}>{t("settings.field.reasoningLevel")}</span></div>;
}

/** `""` stands for "not chosen" in a reasoning menu. */
function ModelPair<Level extends string>({ title, model, level, isLoading = false }: { title: string; model: { value: string; options: MenuOption<string>[]; onChange: (value: string) => void }; level: { value: Level; options: MenuOption<Level>[]; onChange: (value: Level) => void }; isLoading?: boolean }): JSX.Element {
  return (
    <span class="hs-pair" role="group" aria-label={title}>
      {isLoading && <Spinner size={12} label={t("hud.composer.runtime.picker.loading")} />}
      <HubMenuPicker label={t("settings.taskModels.model")} width={MENU_WIDTH.model} {...model} />
      <HubMenuPicker label={t("settings.field.reasoningLevel")} width={MENU_WIDTH.reasoning} {...level} />
    </span>
  );
}

const TIER_TEXT: Record<Tier, { titleKey: string; noteKey: string }> = {
  fast: { titleKey: "hub.tasks.tier.fast", noteKey: "settings.taskModels.tier.fast.note" },
  balanced: { titleKey: "hub.tasks.tier.balanced", noteKey: "settings.taskModels.tier.balanced.note" },
  powerful: { titleKey: "hub.tasks.tier.powerful", noteKey: "settings.taskModels.tier.powerful.note" },
};

const BACKGROUND: readonly { setting: BackgroundModel; titleKey: string; detailKey: string }[] = [
  { setting: "memory.cleanupModel", titleKey: "settings.models.memoryCleanup", detailKey: "settings.models.memoryCleanup.detail" },
  { setting: "meetingNotes.model", titleKey: "settings.models.meetingNotes", detailKey: "settings.models.meetingNotes.detail" },
  { setting: "virtualMeeting.model", titleKey: "settings.models.virtualMeeting", detailKey: "settings.models.virtualMeeting.detail" },
  { setting: "pickleAgent.autoNameModel", titleKey: "settings.models.pickleNames", detailKey: "settings.models.pickleNames.detail" },
  { setting: "pickleAgent.autoRouteModel", titleKey: "settings.models.autoDelivery", detailKey: "settings.models.autoDelivery.detail" },
];

function ModelCard(): JSX.Element {
  const { data: { core, models }, actions, save } = useEditor();
  useEffect(() => actions.reloadModels(), []);
  const set = (patch: Parameters<typeof save>[0]["core"]): void => void save({ core: patch! }, "mainAgent");
  const presets = core["mainAgent.taskModelPresets"];
  const bundle = currentBundle(core);
  const levels = THINKING_LEVELS.map((level) => ({ value: level, title: thinkingTitle(level) }));
  const choices = (saved: string, automatic: string): MenuOption<string>[] => modelOptions(models.options, saved, automatic);
  const noFastMode = lacksFastMode(models.options, core["mainAgent.model"]);
  return (
    <HubSettingsCard title={t("settings.models.card.title")} summary={t("settings.modelBundle.note")}>
      <HubSettingsRow title={t("settings.taskModels.bundle")} detail={bundleDetail(bundle)}><HubMenuPicker label={t("settings.taskModels.bundle")} width={MENU_WIDTH.standard} value={bundle} options={bundleOptions(bundle)} onChange={(next) => { const patch = bundlePatch(next); if (patch) set(patch); }} /></HubSettingsRow>
      <HubSettingsSubheading title={t("settings.models.section.conversation")}><ModelColumns /></HubSettingsSubheading>
      <HubSettingsRow title={t("settings.models.mainAgent")} detail={t("settings.models.mainAgent.detail")} controlWidth={CONTROL_WIDTH.paired}>
        <ModelPair<ThinkingLevel> title={t("settings.models.mainAgent")} isLoading={models.isLoading} model={{ value: core["mainAgent.model"], options: choices(core["mainAgent.model"], t("settings.field.modelOption.automatic")), onChange: (model) => set({ "mainAgent.model": model }) }} level={{ value: core["mainAgent.thinkingLevel"], options: levels, onChange: (level) => set({ "mainAgent.thinkingLevel": level }) }} />
      </HubSettingsRow>
      <SwitchRow title={t("settings.field.mainAgentFastMode")} detail={noFastMode ? t("settings.field.mainAgentFastMode.unsupported") : t("settings.field.mainAgentFastMode.note")} isOn={core["mainAgent.fastMode"]} isEnabled={!noFastMode} onChange={(isOn) => set({ "mainAgent.fastMode": isOn })} />
      <HubSettingsRow title={t("settings.models.newPickle")} controlWidth={CONTROL_WIDTH.paired}>
        <ModelPair<PickleThinkingLevel> title={t("settings.models.newPickle")} model={{ value: core["pickleAgent.model"], options: choices(core["pickleAgent.model"], t("settings.field.modelOption.automatic")), onChange: (model) => set({ "pickleAgent.model": model }) }} level={{ value: core["pickleAgent.thinkingLevel"], options: [{ value: "automatic", title: thinkingTitle("automatic") }, ...levels], onChange: (level) => set({ "pickleAgent.thinkingLevel": level }) }} />
      </HubSettingsRow>
      <HubSettingsSubheading id={scrollTargetId("agents", "taskModels")} title={t("settings.taskModels.title")} summary={t("settings.taskModels.summary")}><ModelColumns /></HubSettingsSubheading>
      {TIERS.map((tier) => {
        const automatic = automaticTitles(models.automatic, tier);
        const title = t(TIER_TEXT[tier].titleKey);
        const change = (part: Parameters<typeof withTier>[2]): void => set({ "mainAgent.taskModelPresets": withTier(presets, tier, part) });
        return (
          <HubSettingsRow key={tier} title={title} detail={t(TIER_TEXT[tier].noteKey)} controlWidth={CONTROL_WIDTH.paired}>
            <ModelPair<ThinkingLevel | ""> title={title} model={{ value: tierModel(presets, tier), options: choices(tierModel(presets, tier), automatic.model), onChange: (model) => change({ model }) }} level={{ value: presets[tier]?.thinking ?? "", options: [{ value: "", title: automatic.thinking }, ...levels], onChange: (level) => change({ thinking: level === "" ? undefined : level }) }} />
          </HubSettingsRow>
        );
      })}
      <HubSettingsSubheading title={t("settings.models.section.background")} isJoined />
      {BACKGROUND.map(({ setting, titleKey, detailKey }) => {
        const namesPickles = setting === "pickleAgent.autoNameModel";
        return (
          <HubSettingsRow key={setting} title={t(titleKey)} detail={t(detailKey)} controlWidth={CONTROL_WIDTH.paired}>
            <span class="hs-switch-menu">
              {namesPickles && <HubSwitch label={t("settings.models.pickleNames.toggle")} isOn={core["pickleAgent.autoName"]} onChange={(isOn) => set({ "pickleAgent.autoName": isOn })} />}
              <HubMenuPicker label={t(titleKey)} width={MENU_WIDTH.model} value={core[setting]} options={choices(core[setting], followTitle(setting, presets, models.automatic))} isEnabled={!namesPickles || core["pickleAgent.autoName"]} onChange={(model) => set({ [setting]: model })} />
            </span>
          </HubSettingsRow>
        );
      })}
      <HubSettingsDetails details={[t("settings.taskModels.details.level"), t("settings.taskModels.details.subagents"), t("settings.taskModels.details.automatic"), t("settings.taskModels.details.apply"), t("settings.field.pickleModel.helpText")]} />
    </HubSettingsCard>
  );
}

export const AgentCards = (): JSX.Element => <SavedSection section="mainAgent" id={scrollTargetId("agents", "mainAgentName")}><AgentCard /><ModelCard /></SavedSection>;
