/** Pages and parts with fixtures of their own. A package that adds a Hub page adds its scenes here. */
import type { JSX } from "preact";
import "../../src/hub/settings/settings.css";
import "../../src/hub/remote/remote.css";
import { HubDisclosureRow } from "../../src/hub/components/cards";
import type { HubPageProps, HubPageRegistry } from "../../src/hub/shell/registry";
import { SettingsEditorProvider, useSettingsEditor } from "../../src/hub/settings/editor";
import { SettingsPage } from "../../src/hub/settings/SettingsPage";
import { LoginItemChecklistRow } from "../../src/hub/settings/view/GeneralSection";
import { NameEditor } from "../../src/hub/settings/view/NameEditor";
import { KeyFields, Vocabulary } from "../../src/hub/settings/view/VoiceCards";
import { RemotePage } from "../../src/hub/remote/RemotePage";
import { t } from "../../src/i18n";
import { changeRemote, entries, remote, remoteActions } from "./remote-fixture";
import { answers, change, settings, settingsActions, shortcutDefaults } from "./settings-fixture";
import { statsVaultPages } from "./scenes-hub-stats-vault";
import { meetingsScenes } from "./scenes-hub-meetings";
import { hubPluginsPages } from "./scenes-hub-plugins";
import { expose } from "./expose";
import { homePageScenes, homePartScenes } from "./scenes-hub-home";
import { popoverScenes } from "./scenes-popovers";
import { readingScenes } from "./scenes-reading";
import { textBoxScenes } from "./scenes-text-box";

expose({ settings, change, answers, remote, changeRemote, entries });

const Settings = (props: HubPageProps): JSX.Element => <SettingsPage {...props} data={settings.value} actions={settingsActions} shortcutDefaults={shortcutDefaults} />;
const Remote = (props: HubPageProps): JSX.Element => <RemotePage {...props} settings={settings.value.app.remoteAccess} {...(remote.value ? { data: remote.value } : {})} current={() => ({ data: remote.value!, settings: settings.value.app.remoteAccess })} actions={remoteActions} />;
// One spread per line, so branches that add pages merge with a trivial conflict at most.
export const pageScenes: HubPageRegistry = {
  settings: { component: Settings, ownsScrolling: true },
  remote: { component: Remote },
  ...statsVaultPages,
  ...meetingsScenes,
  ...hubPluginsPages,
  ...homePageScenes,
};

const query = new URLSearchParams(location.search);
const NAMES: Record<string, { name?: string; text?: string }> = {
  default: {}, edited: { text: "\ub8e8\ubbf8" }, "custom-name": { name: "\ub8e8\ubbf8" }, "long-name": { text: "\uac00".repeat(24) }, "empty-error": { text: "" }, "too-long-error": { text: "\uac00".repeat(25) },
  "narrow-edited": { text: "\ub8e8\ubbf8" }, "narrow-custom-name": { name: "\ub8e8\ubbf8" }, onboarding: {},
};

/** The name editor alone, in the states of the Mac's gallery (`renderMainAgentNameScenes`). */
function NameScene(): JSX.Element {
  const state = query.get("state") ?? "default";
  const { name = "Picky", text } = NAMES[state]!;
  const isOnboarding = state === "onboarding";
  if (settings.peek().identity.name === "Picky" && name !== "Picky") change({ identity: { ...settings.peek().identity, name } });
  return <div class="part" style={{ width: "100vw", height: "100vh" }}><NameEditor identity={{ ...settings.value.identity, needsSetup: isOnboarding }} actions={settingsActions.identity} style={isOnboarding ? "onboarding" : "settings"} {...(text === undefined ? {} : { initialText: text })} /></div>;
}

/** The key and the word list, which the gallery's Apple Speech hides (`renderSettingsFieldScenes`). */
function FieldsScene(): JSX.Element {
  if (settings.peek().app.sttProvider !== "openai") change({ app: { ...settings.peek().app, sttProvider: "openai", sttVocabulary: "Picky, Pickle, SwiftUI\nXcode, Vercel" }, secrets: { OPENAI_STT_API_KEY: "set" } });
  const editor = useSettingsEditor(settings.value, settingsActions);
  return <SettingsEditorProvider value={editor}><div class="part" style={{ width: "100vw", height: "100vh", display: "flex", flexDirection: "column", gap: "16px" }}><KeyFields provider="openai" /><Vocabulary /></div></SettingsEditorProvider>;
}

export const partScenes: Record<string, () => JSX.Element> = {
  name: () => <NameScene />,
  fields: () => <FieldsScene />,
  disclosure: () => <div class="part" style={{ width: "100vw", height: "100vh" }}><div style={{ margin: "0 -16px" }}><HubDisclosureRow title={t("settings.mainAgent.details")} isExpanded onToggle={() => undefined}><p class="hb-caption">{t("settings.field.piModel.helpText")}</p></HubDisclosureRow></div></div>,
  login: () => <div class="part"><LoginItemChecklistRow state={{ isOn: true, needsApproval: true, error: "denied" }} onChange={() => undefined} onOpenSettings={() => undefined} /></div>,
  ...homePartScenes,
  ...readingScenes,
  ...popoverScenes,
  ...textBoxScenes,
};
