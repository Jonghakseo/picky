/** What a check of the Hub is given: the browser page, and the Hub in it on recorded topics (`hub.html?recording`). */
import type { Topic } from "../../client-core/src/page/protocol";
import { same, type Page } from "./checks";

export { ok, same } from "./checks";

export interface HubPageDriver {
  /** A new Hub that knows nothing yet. */
  open(size?: { width: number; height: number }): Promise<void>;
  /** Gives a topic its state, one client-core does not have yet as well. */
  set(topic: Topic | (string & {}), state: unknown): Promise<void>;
  /** The settings of a fresh install, with `app` changed and the API keys that are set. */
  settings(app?: Record<string, unknown>, core?: Record<string, unknown>, secrets?: Record<string, string>): Promise<void>;
}
export type HubCheck = readonly [name: string, run: (page: Page, hub: HubPageDriver) => Promise<void>];

const APP = {
  appearance: "dark", appLanguage: "en", uiTheme: null, fontScales: { app: 1, markdownReport: 1, terminal: 1 }, hudDockVisible: true, hudDockVisibilityByDisplayID: {},
  mainAgentCwd: "/work", piBinaryPath: "", piCodingAgentDir: "", sttProvider: "local", ttsProvider: "local", ttsEnabled: false, ttsSkipWhileMuted: false, edgeTTSVoice: "ko-KR-SunHiNeural",
  groqSTTModel: "", groqSTTLanguage: "", sttVocabulary: "Picky, Pickle", sttIncludesContextTerms: true, chromeAutoAllow: "after5s", deviceControlActionSpeed: "balanced", deviceControlAwayDelay: 5, deviceControlIgnoresKeepAwakeTools: false,
  notifications: { notifyOnFailed: true, notifyOnWaitingForInput: true }, cursor: { showPiCursor: true, enableFollowSpringAnimation: true, enableIdleAnimations: true },
  overlayBubbles: { showUserSpeechRecognitionBubble: true, showPickyResponseBubble: true, responseTextSize: "standard" }, showOverlayInScreenRecordings: false, screenContextScope: "focusedScreen",
  armedPickleDispatchMode: "followUp", screenshotQuality: "onePointFive", attachScreenshotsOnlyWhenInked: false, useConversationCard: true,
  pushToTalkShortcut: { kind: "modifierCombo", modifiers: 786_432 }, quickInputShortcut: { kind: "doubleTapModifier", modifiers: 262_144 }, focusPickleShortcut: { kind: "physicalModifierChord", physicalKeys: ["leftCommand", "rightCommand"] },
  updatesAutomaticChecksEnabled: true, archivedPickleAutoDeleteEnabled: true, inbox: { arrivalNotices: true }, virtualMeeting: { mode: "pushToTalk" }, mainAgentNameSetupCompleted: true,
};
const CORE = {
  "mainAgent.model": "", "mainAgent.thinkingLevel": "off", "mainAgent.fastMode": false, "pickleAgent.model": "", "pickleAgent.thinkingLevel": "automatic", "notifications.newPicklesNotifyMainOnCompletion": false,
  "notifications.newPicklesNotifyMacOSOnCompletion": false, "mainAgent.displayName": "Picky", "mainAgent.disabledBuiltinTools": [], "mainAgent.taskModelPresets": {}, "pickleAgent.defaultCwd": "/work",
  "memory.cleanupModel": "", "meetingNotes.model": "", "pickleAgent.autoName": true, "pickleAgent.autoNameModel": "", "pickleAgent.autoRoute": false, "pickleAgent.autoRouteModel": "", "virtualMeeting.model": "",
};

export function hubDriver(page: Page, origin: string): HubPageDriver {
  const set: HubPageDriver["set"] = (topic, state) => page.evaluate(`__hub.source.set(${JSON.stringify(topic)}, ${JSON.stringify(state)})`);
  return {
    set,
    async open({ width, height } = { width: 1020, height: 760 }) {
      await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
      await page.size(width, height);
      // The same address twice would only move to its `#`.
      await page.send("Page.navigate", { url: "about:blank" });
      await page.open(`${origin}/hub.html?recording`);
    },
    settings: (app = {}, core = {}, secrets = {}) => {
      const [apps, cores] = [{ ...APP, ...app }, { ...CORE, ...core }];
      return set("settings", { core: { revision: 1, values: cores, unsetKeys: [] }, app: { revision: 1, file: "saved", values: apps, secrets }, values: { ...apps, ...cores } });
    },
  };
}

/** No page of the Hub may break on the way, whatever a check looked at. */
export async function withoutErrors(page: Page, run: () => Promise<void>): Promise<void> {
  await run();
  same(await page.evaluate("globalThis.__hub?.errors ?? []"), []);
}
