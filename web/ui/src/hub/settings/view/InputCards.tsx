/** Shortcuts, sending to a working Pickle, screen capture, cursor and bubbles. */
import type { JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { Mark } from "../../../icon/Mark";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubCaption, HubSettingsCard, HubSettingsDetails, HubSettingsRow, HubSettingsRowContent } from "../../components/cards";
import { px, useHub } from "../../components/environment";
import { HubMenuPicker } from "../../components/menus";
import { HubChoiceCards } from "../../components/toggles";
import { CONTROL_WIDTH, MENU_WIDTH } from "../../constants";
import { scrollTargetId } from "../../model/settings-targets";
import { useEditor } from "../editor";
import { bubbleMetrics, bubbleParagraphs, BUBBLE_SIZES, type BubbleSize } from "../model/bubble-preview";
import type { AppSettings, SettingValue } from "../model/types";
import { keyCaps, SHORTCUT_ROLES, SHORTCUT_SETTING, shortcutRefusal, type Shortcut, type ShortcutRole } from "../model/shortcuts";
import { MenuRow, SavedSection, SwitchRow } from "./parts";

const ROLE_TEXT: Record<ShortcutRole, { titleKey: string; subtitleKey: string }> = {
  pushToTalk: { titleKey: "settings.shortcuts.pushToTalk.title", subtitleKey: "settings.shortcuts.pushToTalk.subtitle" },
  quickInput: { titleKey: "settings.shortcuts.quickInput.title", subtitleKey: "settings.shortcuts.quickInput.subtitle" },
  focusPickle: { titleKey: "settings.shortcuts.focusPickle.title", subtitleKey: "settings.shortcuts.focusPickle.subtitle" },
};

function KeyCaps({ shortcut }: { shortcut: Shortcut }): JSX.Element {
  const caps = keyCaps(shortcut);
  if (caps.length === 0) return <span class="hs-no-shortcut">{t("shortcuts.row.notSet")}</span>;
  return <span class="hs-caps">{caps.map(({ label, icon, spoken }, index) => <kbd key={index} aria-label={spoken ?? label}>{icon && <Icon name={icon} size={12} />}{label}</kbd>)}</span>;
}

/** The shell records the keys; the row shows how far it is and saves the result. */
function ShortcutRow({ role, onSave }: { role: ShortcutRole; onSave: (shortcut: Shortcut) => void }): JSX.Element {
  const { data: { app, capture: current }, actions } = useEditor();
  const capture = current?.role === role ? current : undefined;
  const { titleKey, subtitleKey } = ROLE_TEXT[role];
  const save = (): void => {
    actions.cancelShortcutCapture();
    if (capture?.draft) onSave(capture.draft);
  };
  return (
    <>
      <HubSettingsRow title={t(titleKey)} detail={t(subtitleKey)} controlWidth={CONTROL_WIDTH.wide}>
        <KeyCaps shortcut={capture?.draft ?? app[SHORTCUT_SETTING[role]]} />
        <span class="hs-chips">{capture ? (
          <>
            <HubButton title={t("common.cancel")} role="secondary" onPress={actions.cancelShortcutCapture} />
            <HubButton title={t("common.save")} isEnabled={capture.draft !== undefined} onPress={save} />
          </>
        ) : <HubButton title={t("common.change")} role="secondary" label={`${t("common.change")}, ${t(titleKey)}`} onPress={() => actions.startShortcutCapture(role)} />}</span>
      </HubSettingsRow>
      {capture?.message && <HubSettingsRowContent isJoined><HubCaption text={capture.message} /></HubSettingsRowContent>}
    </>
  );
}

export function ShortcutsCard({ defaults }: { defaults: Readonly<Record<ShortcutRole, Shortcut>> }): JSX.Element {
  const { data: { app }, save, refuse } = useEditor();
  const change = (role: ShortcutRole, shortcut: Shortcut): void => {
    const code = shortcutRefusal(shortcut, role, { pushToTalk: app.pushToTalkShortcut, quickInput: app.quickInputShortcut, focusPickle: app.focusPickleShortcut });
    if (code) refuse({ code });
    else void save({ app: [{ path: [SHORTCUT_SETTING[role]], value: shortcut }] }, "shortcuts");
  };
  return (
    <SavedSection section="shortcuts">
      <HubSettingsCard title={t("settings.section.shortcuts.title")}>
        {SHORTCUT_ROLES.map((role) => <ShortcutRow key={role} role={role} onSave={(shortcut) => change(role, shortcut)} />)}
        <HubSettingsRow title={t("settings.shortcuts.reset.title")}><HubButton title={t("settings.shortcuts.reset.action")} role="secondary" icon="arrow.counterclockwise" onPress={() => void save({ app: SHORTCUT_ROLES.map((role) => ({ path: [SHORTCUT_SETTING[role]], value: defaults[role] })) }, "shortcuts")} /></HubSettingsRow>
      </HubSettingsCard>
    </SavedSection>
  );
}

export function DispatchCard(): JSX.Element {
  const { data: { app }, save } = useEditor();
  return (
    <SavedSection section="dispatch">
      <HubSettingsCard title={t("settings.dispatch.card.title")} summary={t("settings.mainAgent.summary.dispatch")}>
        <HubSettingsRowContent class="hs-dispatch">
          <HubChoiceCards
            label={t("settings.dispatch.card.title")} inset={16} value={app.armedPickleDispatchMode} onChange={(mode) => void save({ app: [{ path: ["armedPickleDispatchMode"], value: mode }] }, "dispatch")}
            options={[{ value: "followUp", title: t("enum.armedPickleDispatchMode.followUp"), detail: t("settings.dispatch.followUp.detail") }, { value: "steer", title: t("enum.armedPickleDispatchMode.steer"), detail: t("settings.dispatch.steer.detail") }]}
          />
        </HubSettingsRowContent>
      </HubSettingsCard>
    </SavedSection>
  );
}

const QUALITIES: { value: AppSettings["screenshotQuality"]; title: string }[] = [{ value: "standard", title: "1\u00d7 (1280 px)" }, { value: "onePointFive", title: "1.5\u00d7 (1920 px)" }, { value: "double", title: "2\u00d7 (2560 px)" }];

export function ScreenCaptureCard(): JSX.Element {
  const { data: { app }, save } = useEditor();
  const set = (key: keyof AppSettings, value: SettingValue): void => void save({ app: [{ path: [key], value }] }, "screenCapture");
  return (
    <SavedSection section="screenCapture">
      <HubSettingsCard title={t("settings.mainAgent.group.context")} summary={t("settings.screenCapture.summary")}>
        <MenuRow title={t("settings.field.screenContext")} detail={t("settings.screenCapture.scope.detail")} value={app.screenContextScope} options={[{ value: "allScreens", title: t("enum.screenScope.allScreens") }, { value: "focusedScreen", title: t("enum.screenScope.focused") }]} onChange={(scope) => set("screenContextScope", scope)} />
        <SwitchRow title={t("settings.screenCapture.inkedOnly")} detail={t("settings.screenCapture.inkedOnly.detail")} isOn={app.attachScreenshotsOnlyWhenInked} onChange={(isOn) => set("attachScreenshotsOnlyWhenInked", isOn)} />
        <MenuRow title={t("settings.field.screenshotQuality")} value={app.screenshotQuality} options={QUALITIES} onChange={(quality) => set("screenshotQuality", quality)} />
        <HubSettingsDetails details={[t("settings.field.attachScreenshotsOnlyWhenInked.note"), t("settings.field.screenshotQuality.note")]} />
      </HubSettingsCard>
    </SavedSection>
  );
}

/** The reply card as it stands beside the cursor, in the Hub's colors (`PickyCursorResponseBubbleView`). */
function BubblePreview({ size }: { size: BubbleSize }): JSX.Element {
  const { mainAgentName } = useHub();
  const metrics = bubbleMetrics(size);
  return (
    <div class="hs-bubble-stage" aria-hidden="true">
      <div class="hs-bubble" style={{ padding: `${metrics.verticalPadding}px ${metrics.horizontalPadding}px`, gap: px(metrics.headerSpacing), fontSize: px(metrics.fontSize), lineHeight: `${metrics.lineHeight}px` }}>
        <div class="hs-bubble-name" style={{ fontSize: px(metrics.headerFontSize), lineHeight: px(Math.ceil(metrics.headerFontSize * 1.1934)) }}><Mark name="PickyCursorNormal" size={metrics.headerFontSize} />{mainAgentName}<Icon name="speaker.wave.2.fill" size={metrics.headerFontSize} /></div>
        <div style={{ maxWidth: px(metrics.maxTextWidth), display: "flex", flexDirection: "column", gap: px(metrics.paragraphSpacing) }}>{bubbleParagraphs(t("settings.cursorBubbles.textSize.preview")).map((paragraph) => <p key={paragraph} style={{ margin: `${-metrics.lineGap / 2}px 0` }}>{paragraph}</p>)}</div>
      </div>
    </div>
  );
}

export function OverlayCards(): JSX.Element {
  const { data: { app: { cursor, overlayBubbles, showOverlayInScreenRecordings } }, save } = useEditor();
  const set = (path: string[], value: SettingValue): void => void save({ app: [{ path, value }] }, "overlay");
  const showsReply = overlayBubbles.showPickyResponseBubble;
  return (
    <SavedSection section="overlay" id={scrollTargetId("overlay", "cursorBubbles")}>
      <HubSettingsCard title={t("settings.overlayAndNotifications.subgroup.cursor")}>
        <SwitchRow title={t("settings.cursorBubbles.toggle.showCursor")} detail={t("settings.cursor.showDetail")} isOn={cursor.showPiCursor} onChange={(isOn) => set(["cursor", "showPiCursor"], isOn)} />
        <SwitchRow title={t("settings.cursorBubbles.toggle.smoothFollow")} isOn={cursor.enableFollowSpringAnimation} isDimmed={!cursor.showPiCursor} onChange={(isOn) => set(["cursor", "enableFollowSpringAnimation"], isOn)} />
        <SwitchRow title={t("settings.cursorBubbles.toggle.idleAnimations")} isOn={cursor.enableIdleAnimations} isDimmed={!cursor.showPiCursor} onChange={(isOn) => set(["cursor", "enableIdleAnimations"], isOn)} />
      </HubSettingsCard>
      <HubSettingsCard title={t("settings.overlayAndNotifications.subgroup.bubbles")}>
        <SwitchRow title={t("settings.cursorBubbles.toggle.userSTT")} isOn={overlayBubbles.showUserSpeechRecognitionBubble} onChange={(isOn) => set(["overlayBubbles", "showUserSpeechRecognitionBubble"], isOn)} />
        <SwitchRow title={t("settings.cursorBubbles.toggle.pickyReply")} isOn={showsReply} onChange={(isOn) => set(["overlayBubbles", "showPickyResponseBubble"], isOn)} />
        <HubSettingsRow title={t("settings.cursorBubbles.textSize")} detail={t("settings.cursorBubbles.textSize.detail")} isEnabled={showsReply}><HubMenuPicker label={t("settings.cursorBubbles.textSize")} width={MENU_WIDTH.standard} isEnabled={showsReply} value={overlayBubbles.responseTextSize} options={BUBBLE_SIZES.map((value) => ({ value, title: bubbleSizeTitle(value) }))} onChange={(size) => set(["overlayBubbles", "responseTextSize"], size)} /></HubSettingsRow>
        <div class={showsReply ? "hs-bubble-row" : "hs-bubble-row hb-dimmed"}><BubblePreview size={overlayBubbles.responseTextSize} /></div>
      </HubSettingsCard>
      <HubSettingsCard title={t("settings.overlayAndNotifications.subgroup.recording")}><SwitchRow title={t("settings.overlay.toggle.showInScreenRecordings")} detail={t("settings.overlay.toggle.showInScreenRecordings.detail")} isOn={showOverlayInScreenRecordings} onChange={(isOn) => set(["showOverlayInScreenRecordings"], isOn)} /></HubSettingsCard>
    </SavedSection>
  );
}

const bubbleSizeTitle = (size: BubbleSize): string => ({ small: t("settings.cursorBubbles.textSize.small"), standard: t("settings.cursorBubbles.textSize.standard"), large: t("settings.cursorBubbles.textSize.large"), extraLarge: t("settings.cursorBubbles.textSize.extraLarge") })[size];
