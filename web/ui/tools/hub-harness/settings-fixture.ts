/** The Settings page's Host and shell, on fixture data: the values of the Mac's render gallery, and answers after a moment. */
import { signal } from "@preact/signals";
import { withChanges } from "../../src/hub/settings/model/changes";
import type { AppSettings, CoreSettingsValues, SaveResult, SettingsActions, SettingsData } from "../../src/hub/settings/model/types";
import { DEFAULT_MEETING_SETTINGS } from "../../src/hub/settings/model/meetings";
import type { Shortcut, ShortcutRole } from "../../src/hub/settings/model/shortcuts";
import { NO_PROVIDER_STATE, type LoginProvider, type ProviderState } from "../../src/hub/settings/model/accounts";
import { recorded, sidebar } from "./fixture";

const FOLDER = "/var/folders/ry/gz7vndzn6134_89dls_qffg80000gn/T/PickyHubRenderGallery/Workspace";

export const shortcutDefaults: Record<ShortcutRole, Shortcut> = {
  pushToTalk: { kind: "modifierCombo", modifiers: 262_144 + 524_288 },
  quickInput: { kind: "doubleTapModifier", modifiers: 262_144 },
  focusPickle: { kind: "physicalModifierChord", physicalKeys: ["leftCommand", "rightCommand"] },
};

const query = new URLSearchParams(location.search);
const app: AppSettings = {
  mainAgentCwd: FOLDER, piBinaryPath: "", piCodingAgentDir: "",
  sttProvider: "local", ttsProvider: "local", ttsEnabled: true, ttsSkipWhileMuted: false, edgeTTSVoice: "ko-KR-SunHiNeural",
  chromeAutoAllow: "after5s", deviceControlActionSpeed: "balanced", deviceControlAwayDelay: 5, deviceControlIgnoresKeepAwakeTools: false,
  azureOpenAIEndpoint: "", azureOpenAITTSEndpoint: "", azureOpenAITTSVoice: "", azureSTTPreferredLanguage: "",
  openAITTSVoice: "", openAITTSModel: "", openAISTTModel: "", openAISTTPreferredLanguage: "", openAITTSBaseURL: "", openAISTTBaseURL: "",
  elevenLabsTTSVoiceID: "", elevenLabsTTSModel: "", elevenLabsTTSOutputFormat: "", elevenLabsTTSBaseURL: "", elevenLabsSTTModel: "", elevenLabsSTTLanguage: "",
  groqSTTModel: "", groqSTTLanguage: "", sttVocabulary: "Picky, Pickle", sttIncludesContextTerms: true,
  appearance: query.get("theme") === "dark" ? "dark" : "light",
  notifications: { notifyOnFailed: true, notifyOnWaitingForInput: true },
  cursor: { showPiCursor: true, enableFollowSpringAnimation: true, enableIdleAnimations: true },
  overlayBubbles: { showUserSpeechRecognitionBubble: true, showPickyResponseBubble: true, responseTextSize: "standard" },
  showOverlayInScreenRecordings: false,
  fontScales: { markdownReport: 1, terminal: 1, app: Number(query.get("scale") ?? 1) },
  uiTheme: null, screenContextScope: "focusedScreen", armedPickleDispatchMode: query.has("steer") ? "steer" : "followUp", screenshotQuality: "onePointFive", attachScreenshotsOnlyWhenInked: false,
  useConversationCard: true, pushToTalkShortcut: shortcutDefaults.pushToTalk, quickInputShortcut: shortcutDefaults.quickInput, focusPickleShortcut: shortcutDefaults.focusPickle,
  hudDockPositions: {}, hudDockVisible: true, hudDockVisibilityByDisplayID: {}, hudDockSizePreset: "m", hudDockSizePresetsByDisplayID: {}, hudDockGroupCollapseByDisplayID: {}, hudDockExpansionPinnedByDisplayID: {}, hudCardSizes: {},
  updatesAutomaticChecksEnabled: true, archivedPickleAutoDeleteEnabled: true, appLanguage: "system", detachedPanelFrames: {}, reportViewerOutlinePresented: false,
  reviewDiffLayout: "unified", reviewSidebarWidth: null, reviewTimelineHeight: null, reviewWrapsLines: false,
  remoteAccess: {
    enabled: true, entrance: "cloudflare", cloudflareMode: "custom", cloudflareURL: "https://picky.example.com", port: 17_640, keepAwake: true,
    telegram: { enabled: false, notifyPickles: true, notifyWhileMacInUse: false }, notificationChannel: "both", trustedNetworkPairing: false, webVaultAlwaysAllow: false,
  },
  inbox: { arrivalNotices: true }, virtualMeeting: { mode: "pushToTalk" }, backgroundHost: {}, mainAgentNameSetupCompleted: true, onboardingProgress: { practiceStarted: false, completion: "legacy" },
};
const core: CoreSettingsValues = {
  "mainAgent.model": "", "mainAgent.thinkingLevel": "off", "mainAgent.fastMode": false, "pickleAgent.model": "", "pickleAgent.thinkingLevel": "automatic",
  "notifications.newPicklesNotifyMainOnCompletion": false, "notifications.newPicklesNotifyMacOSOnCompletion": false, "mainAgent.displayName": "Picky", "mainAgent.disabledBuiltinTools": [], "mainAgent.taskModelPresets": {},
  "pickleAgent.defaultCwd": FOLDER, "memory.cleanupModel": "", "meetingNotes.model": "", "pickleAgent.autoName": true, "pickleAgent.autoNameModel": "", "pickleAgent.autoRoute": false, "pickleAgent.autoRouteModel": "", "virtualMeeting.model": "",
};
const checking: ProviderState = { status: { kind: "checking" }, accounts: [] };

export const settings = signal<SettingsData>({
  app, core, secrets: {}, identity: { name: "Picky", canEdit: true, needsSetup: false, loadFailed: false, sync: "synchronized" },
  models: { options: [], isLoading: true },
  accounts: { providers: { "openai-codex": checking, anthropic: checking, "google-ai-ultra": checking }, limitsShow: "remaining" },
  requiresRestart: false,
  permissions: (["screenRecording", "microphone", "accessibility", "browserContent"] as const).map((target) => ({ target, isGranted: false })),
  meetings: { settings: null, changeFailed: false }, edgeVoices: { kind: "idle" }, folders: { pinned: [], recent: [] }, archived: [],
  classification: { isOn: false, isUpdating: false, isResetting: false }, classificationReset: { kind: "idle" },
});
export const change = (part: Partial<SettingsData>): void => { settings.value = { ...settings.value, ...part }; };

/** What the harness makes the Host and the shell answer; the checks change it. */
export const answers = {
  /** Refuses every save with this. */
  failure: undefined as Extract<SaveResult, { ok: false }>["failure"] | undefined,
  refusedSecrets: [] as string[],
  chosenPath: undefined as string | undefined,
  connection: { kind: "connected", ms: 812 } as Awaited<ReturnType<SettingsActions["checkKey"]>>,
  nameFailure: undefined as string | undefined,
  themeReset: true,
  /** Milliseconds until an answer. */
  delay: 30,
};
const later = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, answers.delay));

function provider(id: LoginProvider, next: (state: ProviderState) => ProviderState): void {
  const { accounts } = settings.value;
  change({ accounts: { ...accounts, providers: { ...accounts.providers, [id]: next(accounts.providers[id] ?? NO_PROVIDER_STATE) } } });
}

export const settingsActions = recorded<SettingsActions>({
  async changeApp(changes) {
    await later();
    if (answers.failure) return { ok: false, failure: answers.failure };
    const next = withChanges(settings.value.app, changes);
    change({ app: next });
    sidebar.value = { ...sidebar.value, appearance: next.appearance };
    document.documentElement.dataset.theme = next.appearance;
    return { ok: true };
  },
  async changeCore(patch) {
    await later();
    if (answers.failure) return { ok: false, failure: answers.failure };
    change({ core: { ...settings.value.core, ...patch } });
    return { ok: true };
  },
  async saveSecret(account, key) {
    await later();
    if (answers.refusedSecrets.includes(account)) return false;
    change({ secrets: { ...settings.value.secrets, [account]: key === "" ? "notSet" : "set" } });
    return true;
  },
  choosePath: async () => answers.chosenPath,
  openUrl: () => undefined, openAgentsFile: () => undefined, openSystemSettings: () => undefined, restartApp: () => undefined, reloadModels: () => undefined,
  identity: {
    async save(name) {
      await later();
      if (answers.nameFailure !== undefined) return { ok: false, detail: answers.nameFailure };
      change({ identity: { ...settings.value.identity, name } });
      return { ok: true };
    },
    retrySync: () => undefined, reload: () => undefined,
  },
  accounts: {
    refresh: () => undefined,
    signIn: (id, { method = "browser" }) => provider(id, (state) => ({ ...state, status: { kind: "signingIn", method } })),
    cancelSignIn: (id) => provider(id, (state) => ({ ...state, status: { kind: state.accounts.length > 0 ? "configured" : "notConfigured" } as ProviderState["status"] })),
    signOut: (id, account) => provider(id, (state) => ({ ...state, accounts: state.accounts.filter((item) => item.id !== account) })),
    use: (id, account) => provider(id, (state) => ({ ...state, accounts: state.accounts.map((item) => ({ ...item, isActive: item.id === account })) })),
    rename: (id, account, name) => provider(id, (state) => ({ ...state, accounts: state.accounts.map((item) => (item.id === account ? { ...item, name } : item)) })),
    copyCode: () => undefined,
  },
  setLoginItem: (isOn) => change({ loginItem: { needsApproval: false, isOn } }),
  setBackgroundHost: (isOn) => { const { backgroundHost } = settings.value; if (backgroundHost) change({ backgroundHost: { ...backgroundHost, isOn } }); },
  restartBackgroundHost: () => undefined,
  async resetTheme() {
    await later();
    if (answers.themeReset) change({ app: { ...settings.value.app, uiTheme: null } });
    return answers.themeReset;
  },
  runUpdate: () => undefined, requestPermission: () => undefined,
  changeMeetings: (part) => { const { meetings } = settings.value; change({ meetings: { changeFailed: false, settings: { ...(meetings?.settings ?? DEFAULT_MEETING_SETTINGS), ...part } } }); },
  loadEdgeVoices: () => undefined,
  async checkKey() {
    await later();
    return answers.connection;
  },
  startShortcutCapture: (role) => change({ capture: { role, message: "Press a shortcut" } }),
  cancelShortcutCapture: () => { const { capture: _, ...rest } = settings.value; settings.value = rest; },
  unpinFolder: (path) => change({ folders: { ...settings.value.folders, pinned: settings.value.folders.pinned.filter((item) => item !== path) } }),
  removeRecentFolder: (path) => change({ folders: { ...settings.value.folders, recent: settings.value.folders.recent.filter((item) => item !== path) } }),
  restorePickle: (id) => change({ archived: settings.value.archived.filter((item) => item.id !== id) }),
  deletePickle: (id) => change({ archived: settings.value.archived.filter((item) => item.id !== id) }),
  setClassification: (isOn) => change({ classification: { ...settings.value.classification, isOn } }),
  reloadClassification: () => undefined, resetClassification: () => undefined, manageCommand: () => undefined,
});
