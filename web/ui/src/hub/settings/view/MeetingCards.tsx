/** Meeting transcription and the meeting helpers, between the two voice cards. The Host keeps these settings. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../../i18n";
import { HubSettingsCard, HubSettingsRow, HubSettingsRowContent } from "../../components/cards";
import { HubTextArea } from "../../components/fields";
import { HubMenuPicker } from "../../components/menus";
import { HubInlineStatus } from "../../components/states";
import { CONTROL_WIDTH, MENU_WIDTH } from "../../constants";
import { scrollTargetId } from "../../model/settings-targets";
import { useEditor } from "../editor";
import { DEFAULT_MEETING_SETTINGS, leadOptions, normalizedInstructions, transcriberOptions, type MeetingSettings } from "../model/meetings";
import { MenuRow, SwitchRow } from "./parts";

/** Sent on Return and when the focus leaves. A change made elsewhere shows unless the user is writing. */
function Instructions({ saved, onSave }: { saved: string; onSave: (text: string) => void }): JSX.Element {
  const [text, setText] = useState(saved);
  const isWriting = useRef(false);
  useEffect(() => { if (!isWriting.current) setText(saved); }, [saved]);
  const commit = (): void => {
    const next = normalizedInstructions(text);
    setText(next);
    if (next !== saved) onSave(next);
  };
  return (
    <HubSettingsRowContent>
      <div><div class="hb-row-title">{t("settings.meetings.briefingInstructions")}</div><div class="hb-row-detail hb-selectable">{t("settings.meetings.briefingInstructions.detail")}</div></div>
      <HubTextArea label={t("settings.meetings.briefingInstructions")} placeholder={t("settings.meetings.briefingInstructions.placeholder")} lines={[2, 6]} value={text} onInput={setText} onSubmit={commit} onFocusChange={(focused) => { isWriting.current = focused; if (!focused) commit(); }} />
    </HubSettingsRowContent>
  );
}

const Refused = (): JSX.Element => <HubSettingsRowContent><HubInlineStatus tone="error" message={t("settings.meetings.transcriber.failed")} /></HubSettingsRowContent>;

export function MeetingCards(): JSX.Element | null {
  const { data: { meetings }, actions } = useEditor();
  if (!meetings) return null;
  const settings = meetings.settings ?? DEFAULT_MEETING_SETTINGS;
  const isLoaded = meetings.settings !== null;
  const row = (key: "calendarSync" | "briefings" | "briefingAuto" | "detectCalls" | "liveCandidates", titleKey: string, detailKey: string): JSX.Element => (
    <SwitchRow key={key} title={t(titleKey)} detail={t(detailKey)} isOn={settings[key]} onChange={(isOn) => actions.changeMeetings({ [key]: isOn } as Partial<MeetingSettings>)} />
  );
  return (
    <>
      <HubSettingsCard title={t("settings.meetings.card")} id={scrollTargetId("voice", "meetingTranscriber")}>
        <HubSettingsRow title={t("settings.meetings.transcriber")} detail={t("settings.meetings.transcriber.detail")} controlWidth={CONTROL_WIDTH.provider}>
          <span class={isLoaded ? undefined : "hb-dimmed"}><HubMenuPicker label={t("settings.meetings.transcriber")} width={MENU_WIDTH.transcriber} isEnabled={isLoaded} value={settings.transcriber} options={transcriberOptions(settings.transcriber)} onChange={(transcriber) => actions.changeMeetings({ transcriber })} /></span>
        </HubSettingsRow>
        {meetings.changeFailed && <Refused />}
      </HubSettingsCard>
      <HubSettingsCard title={t("settings.meetings.automation.card")} id={scrollTargetId("voice", "meetingHelpers")} isEnabled={isLoaded}>
        {row("calendarSync", "settings.meetings.calendarSync", "settings.meetings.calendarSync.detail")}
        {row("briefings", "settings.meetings.briefings", "settings.meetings.briefings.detail")}
        {settings.briefings && row("briefingAuto", "settings.meetings.briefingAuto", "settings.meetings.briefingAuto.detail")}
        {settings.briefings && <MenuRow title={t("settings.meetings.briefingLead")} detail={t("settings.meetings.briefingLead.detail")} controlWidth={CONTROL_WIDTH.paired} menuWidth={MENU_WIDTH.paired} isEnabled={isLoaded} value={settings.briefingLeadMinutes} options={leadOptions(settings.briefingLeadMinutes)} onChange={(briefingLeadMinutes) => actions.changeMeetings({ briefingLeadMinutes })} />}
        {settings.briefings && <Instructions saved={settings.briefingInstructions} onSave={(briefingInstructions) => actions.changeMeetings({ briefingInstructions })} />}
        {row("detectCalls", "settings.meetings.detectCalls", "settings.meetings.detectCalls.detail")}
        {row("liveCandidates", "settings.meetings.liveCandidates", "settings.meetings.liveCandidates.detail")}
        {meetings.changeFailed && <Refused />}
      </HubSettingsCard>
    </>
  );
}
