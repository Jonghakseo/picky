import path from "node:path";
import { AppSettingsSchema, LITERAL_DEFAULTS, type AppSettingKey, type AppSettings } from "./catalog.generated.js";
import * as shapes from "./shapes.js";
import { PickyHUDDockSide } from "./swift-enums.generated.js";

/** What some defaults depend on. */
export interface AppSettingsContext {
  appSupportDir: string;
  /** The system's preferred languages, most preferred first. */
  systemLanguages: () => readonly string[];
}

export type RawSettings = Record<string, unknown>;

export interface ReadAppSettings {
  settings: AppSettings;
  /** Keys the file holds a value for that this build cannot read; they read as the default. */
  unreadable: AppSettingKey[];
}

export const APP_SETTING_KEYS = Object.keys(AppSettingsSchema.shape) as AppSettingKey[];

/** Keys older builds used. Reading folds them into the current key, and the next save drops them. */
export const LEGACY_KEYS: Readonly<Partial<Record<AppSettingKey, readonly string[]>>> = {
  inbox: ["reminders"],
  hudDockPositions: ["hudDockTopAnchorPercent", "hudDockSide", "hudDockXOffset"],
};

const READERS: { [Key in AppSettingKey]?: (raw: unknown) => AppSettings[Key] | undefined } = {
  // `"automatic"` and a provider this build does not know are the system's own (`PickyVoiceProviderSelection.init(from:)`).
  sttProvider: readVoiceProvider,
  ttsProvider: readVoiceProvider,
  notifications: shapes.readNotifications,
  cursor: shapes.readCursor,
  overlayBubbles: shapes.readOverlayBubbles,
  uiTheme: shapes.readTheme,
  pushToTalkShortcut: shapes.readShortcut,
  quickInputShortcut: shapes.readShortcut,
  focusPickleShortcut: shapes.readShortcut,
  hudDockPositions: shapes.readDockPositions,
  remoteAccess: shapes.readRemoteAccess,
  inbox: shapes.readInbox,
  virtualMeeting: shapes.readVirtualMeeting,
  backgroundHost: shapes.readBackgroundHost,
  onboardingProgress: shapes.readOnboardingProgress,
};

function readVoiceProvider(raw: unknown): AppSettings["sttProvider"] | undefined {
  if (typeof raw !== "string") return undefined;
  const parsed = AppSettingsSchema.shape.sttProvider.safeParse(raw);
  return parsed.success ? parsed.data : "local";
}

/** Whether `stored` can be read as `key`. A missing or null value is not unreadable. */
function readKey(key: AppSettingKey, stored: unknown): unknown {
  const read = READERS[key] as ((raw: unknown) => unknown) | undefined;
  if (read) return read(stored);
  const parsed = AppSettingsSchema.shape[key].safeParse(stored);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The settings a file holds, or a fresh install's when there is no file (`raw` undefined).
 *
 * Swift gives up on the whole file when one of its strict fields has a value it does not know (parity row P20-095), and then the user
 * sees every setting at its default. Here each key falls back on its own.
 */
export function readAppSettings(raw: RawSettings | undefined, context: AppSettingsContext): ReadAppSettings {
  const settings = raw === undefined ? freshSettings(context) : fallbackSettings(raw, context);
  const unreadable: AppSettingKey[] = [];
  for (const key of APP_SETTING_KEYS) {
    const stored = raw?.[key];
    if (stored === undefined || stored === null) continue;
    const value = readKey(key, stored);
    if (value === undefined) unreadable.push(key);
    else Object.assign(settings, { [key]: value });
  }
  // A file that still holds the old untouched default follows the current one, so a Korean interface gets its spellings.
  if (settings.sttVocabulary === LEGACY_DEFAULT_VOCABULARY) settings.sttVocabulary = defaultVocabulary(settings.appLanguage, context);
  return { settings, unreadable };
}

const LEGACY_DEFAULT_VOCABULARY = "Picky, Pickle";

function defaultVocabulary(language: AppSettings["appLanguage"], context: AppSettingsContext): string {
  const korean = language === "ko" || (language === "system" && systemLanguage(context) === "ko");
  return korean ? "Picky, Pickle, 피키, 피클" : LEGACY_DEFAULT_VOCABULARY;
}

/** The first preferred language Picky speaks, else English. */
function systemLanguage(context: AppSettingsContext): "ko" | "en" {
  for (const language of context.systemLanguages()) {
    const code = language.toLowerCase().split(/[-_]/)[0];
    if (code === "ko" || code === "en") return code;
  }
  return "en";
}

/** `PickySettings.defaults`: a Mac or PC Picky has never saved a setting on. */
function freshSettings(context: AppSettingsContext): AppSettings {
  return {
    ...structuredClone(LITERAL_DEFAULTS),
    mainAgentCwd: path.join(context.appSupportDir, "Workspace"),
    sttVocabulary: LEGACY_DEFAULT_VOCABULARY,
    notifications: { ...shapes.DEFAULT_NOTIFICATIONS },
    cursor: { ...shapes.DEFAULT_CURSOR },
    overlayBubbles: { ...shapes.DEFAULT_OVERLAY_BUBBLES },
    fontScales: { ...shapes.DEFAULT_FONT_SCALES },
    pushToTalkShortcut: structuredClone(shapes.DEFAULT_SHORTCUTS.pushToTalk),
    quickInputShortcut: structuredClone(shapes.DEFAULT_SHORTCUTS.quickInput),
    focusPickleShortcut: structuredClone(shapes.DEFAULT_SHORTCUTS.focusPickle),
    remoteAccess: shapes.defaultRemoteAccess(),
    inbox: { ...shapes.DEFAULT_INBOX },
    virtualMeeting: { ...shapes.DEFAULT_VIRTUAL_MEETING },
    backgroundHost: {},
    onboardingProgress: { practiceStarted: false },
  } as AppSettings;
}

/**
 * What a key an existing file lacks reads as. Mostly a fresh install's default; the exceptions keep a user who updated from being sent
 * through first-run setup, or losing what an older key says.
 */
function fallbackSettings(raw: RawSettings, context: AppSettingsContext): AppSettings {
  const fresh = freshSettings(context);
  return {
    ...fresh,
    mainAgentCwd: typeof raw.defaultCwd === "string" ? raw.defaultCwd : fresh.mainAgentCwd,
    mainAgentNameSetupCompleted: true,
    onboardingProgress: { practiceStarted: false, completion: "legacy" },
    inbox: shapes.readInbox(raw.reminders) ?? fresh.inbox,
    hudDockPositions: { default: legacyDockPosition(raw) },
  };
}

/** The one position of a build before each display had its own. */
function legacyDockPosition(raw: RawSettings): AppSettings["hudDockPositions"][string] {
  const { hudDockTopAnchorPercent: anchor, hudDockSide: side, hudDockXOffset: xOffset } = raw;
  return {
    side: PickyHUDDockSide.find((known) => known === side) ?? "right",
    anchorPercent: typeof anchor === "number" ? Math.min(Math.max(anchor, 1), 98) : shapes.DEFAULT_DOCK_ANCHOR_PERCENT,
    xOffset: typeof xOffset === "number" ? xOffset : 0,
    yOffset: 0,
  };
}
