/** The meeting settings of the Settings page: a change shows at once, and goes back when the Host refuses it (`PickyMeetingStore.changeSettings`). */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { MeetingSettings } from "@src/domain/meeting";
import type { HubHost } from "../host";

export interface MeetingSettingsState { settings: MeetingSettings | null; changeFailed: boolean }

export function meetingSettings({ source }: HubHost): { state: ReadonlySignal<MeetingSettingsState>; change(part: Partial<MeetingSettings>): Promise<void> } {
  const state = signal<MeetingSettingsState>({ settings: null, changeFailed: false });
  let fromHost: MeetingSettings | null = null;
  /** Changes on their way, over what the Host has. */
  let waiting: Partial<MeetingSettings>[] = [];
  const show = (changeFailed: boolean): void => { state.value = { settings: fromHost && Object.assign({ ...fromHost }, ...waiting), changeFailed }; };
  source.subscribe("meetings", ({ loaded, settings }) => {
    fromHost = loaded ? settings : null;
    show(state.value.changeFailed && loaded);
  });
  return {
    state,
    async change(part) {
      waiting = [...waiting, part];
      show(false);
      const { ok } = await source.command("meeting.changeSettings", part);
      waiting = waiting.filter((held) => held !== part);
      if (ok && fromHost) fromHost = { ...fromHost, ...part };
      show(!ok);
    },
  };
}
