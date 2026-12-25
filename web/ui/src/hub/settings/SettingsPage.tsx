/**
 * The Settings page (`PickyHubSettingsPage`): seven groups on one long page, their badges pinned above them, and the way a link
 * finds its group or a single control. It scrolls by itself because the badges follow what is being read.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { t } from "../../i18n";
import { HubInlineStatus, HubPageHeader } from "../components/states";
import { activeGroup, GROUP_SUBTITLE_KEY, GROUP_TITLE_KEY, leafDisclosure, scrollTargetId, SETTINGS_GROUPS, type SettingsGroup } from "../model/settings-targets";
import { takeRequest, type HubPageProps } from "../shell/registry";
import { SettingsEditorProvider, useSettingsEditor } from "./editor";
import type { Shortcut, ShortcutRole } from "./model/shortcuts";
import type { SettingsActions, SettingsData } from "./model/types";
import { AccountsCard } from "./view/AccountsCard";
import { AdvancedCards, type ToolsFold } from "./view/AdvancedCards";
import { AgentCards } from "./view/AgentCards";
import { GeneralSection } from "./view/GeneralSection";
import { DispatchCard, OverlayCards, ScreenCaptureCard, ShortcutsCard } from "./view/InputCards";
import { PrivacyCards } from "./view/PrivacyCards";
import { VoiceCards } from "./view/VoiceCards";
import { WorkspaceCards } from "./view/WorkspaceCards";

export interface SettingsPageProps extends HubPageProps {
  data: SettingsData;
  actions: SettingsActions;
  /** What "Restore all defaults" sets. The system decides, so the page does not know them. */
  shortcutDefaults: Readonly<Record<ShortcutRole, Shortcut>>;
}

const FIELD_GAP = hubTokens.space.field;

function Badges({ active, onPick }: { active: SettingsGroup; onPick: (group: SettingsGroup) => void }): JSX.Element {
  const badge = (group: SettingsGroup): JSX.Element => <button key={group} type="button" class="hb-group-badge hb-focus" aria-current={group === active ? "true" : undefined} onClick={() => onPick(group)}>{t(GROUP_TITLE_KEY[group])}</button>;
  const { maximumBadgesPerRow: most } = hubTokens.settingsLayout;
  // At most four stand in a row, so seven read as 4 + 3 and not 6 + 1.
  return <nav class="hs-badges" aria-label={t("hub.settings.groupLinks")}><div>{SETTINGS_GROUPS.slice(0, most).map(badge)}</div><div>{SETTINGS_GROUPS.slice(most).map(badge)}</div></nav>;
}

export function SettingsPage({ navigator, data, actions, shortcutDefaults }: SettingsPageProps): JSX.Element {
  const editor = useSettingsEditor(data, actions);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<SettingsGroup>("general");
  const [isToolsOpen, setToolsOpen] = useState(false);
  const awaitingFold = useRef(false);
  const { requests: { settings: request }, scrollReset } = navigator.state.value;

  const clearance = (): number => (pinned.current?.offsetHeight ?? 0) + FIELD_GAP;
  const topOf = (id: string): number | undefined => {
    const [target, box] = [document.getElementById(id), scroller.current];
    return target && box ? target.getBoundingClientRect().top - box.getBoundingClientRect().top : undefined;
  };
  const scrollTo = (id: string): void => {
    const top = topOf(id);
    if (top !== undefined) scroller.current!.scrollTop += top - clearance();
  };
  const follow = (): void => {
    // A scroll that was under way when the page left is told to it a frame later, when nothing of it is there.
    if (!scroller.current) return;
    const offsets = Object.fromEntries(SETTINGS_GROUPS.map((group) => [group, topOf(scrollTargetId(group))]));
    // Half a point of tolerance: scrolling lands on whole pixels.
    const next = activeGroup(offsets, clearance() + 0.5);
    if (next) setActive(next);
  };

  useLayoutEffect(() => { if (scrollReset?.page === "settings") scroller.current!.scrollTop = 0; }, [scrollReset]);
  useEffect(() => {
    if (!request) return;
    const { group, leaf } = takeRequest(navigator, "settings")!;
    if (leafDisclosure(leaf) && !isToolsOpen) {
      // The control is not on the page before its fold opens.
      awaitingFold.current = true;
      setToolsOpen(true);
    } else scrollTo(scrollTargetId(group, leaf));
  }, [request]);

  const tools: ToolsFold = {
    isOpen: isToolsOpen, onToggle: setToolsOpen,
    onShown: () => {
      if (!awaitingFold.current) return;
      awaitingFold.current = false;
      scrollTo(scrollTargetId("advanced", "builtinTools"));
    },
  };
  const content: Record<SettingsGroup, () => JSX.Element> = {
    general: () => <GeneralSection />,
    agents: () => <><AccountsCard /><AgentCards /></>,
    voice: () => <><VoiceCards /><ShortcutsCard defaults={shortcutDefaults} /><DispatchCard /></>,
    overlay: () => <><ScreenCaptureCard /><OverlayCards /></>,
    workspace: () => <WorkspaceCards />,
    privacy: () => <PrivacyCards />,
    advanced: () => <AdvancedCards tools={tools} />,
  };
  return (
    <SettingsEditorProvider value={editor}>
      <div class="hs-page" ref={scroller} onScroll={follow}>
        <div class="hb-column">
          <HubPageHeader title={t("hub.nav.settings")} subtitle={t("hub.page.settings.subtitle")} />
          <div class="hs-pinned" ref={pinned}><Badges active={active} onPick={(group) => scrollTo(scrollTargetId(group))} /></div>
          {editor.data.requiresRestart && <div class="hs-restart"><HubInlineStatus tone="warning" message={t("hub.settings.restart.message")} action={{ title: t("hub.settings.restart.action"), onPress: actions.restartApp }} /></div>}
          {SETTINGS_GROUPS.map((group) => (
            <section key={group} class="hs-group" id={scrollTargetId(group)}>
              <header><h2>{t(GROUP_TITLE_KEY[group])}</h2><p class="hb-selectable">{t(GROUP_SUBTITLE_KEY[group])}</p></header>
              {content[group]()}
            </section>
          ))}
        </div>
      </div>
    </SettingsEditorProvider>
  );
}
