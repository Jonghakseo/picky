/**
 * What the Settings page is given and what it asks for. Values come from the Host's two catalogs (app settings, core settings)
 * and from the shell; the page keeps only what the user is typing.
 */
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { CoreSettingsPatch, CoreSettingsValues } from "@src/features/core-settings/schema";
import type { AppSettingsCommand, AppSettingsProtocolErrorCode, AppSettingsSnapshotEvent } from "@src/host/app-settings-protocol";
import type { UpdateState } from "../../model/update-status";
import type { AccountsState, LoginMethod, LoginProvider } from "./accounts";
import type { BackgroundHostState } from "./background-host";
import type { EdgeVoices } from "./edge-voices";
import type { MeetingSettings } from "./meetings";
import type { AutomaticTaskModels, ModelOption } from "./models";
import type { IdentityState } from "./name-editor";
import type { PermissionRow, PermissionTarget } from "./permissions";
import type { Shortcut, ShortcutRole } from "./shortcuts";
import type { ConnectionResult, KeyProvider } from "./voice";

export type { AppSettings, CoreSettingsPatch, CoreSettingsValues };
/** One narrow edit, as the Host's `changeAppSettings` takes it, except that the page never removes an entry. */
export type AppSettingChange = { path: string[]; value: Extract<Extract<AppSettingsCommand, { type: "changeAppSettings" }>["changes"][number], { value: unknown }>["value"] };
export type SettingValue = AppSettingChange["value"];
export type SecretAccount = keyof AppSettingsSnapshotEvent["secrets"];
export type SecretStatus = AppSettingsSnapshotEvent["secrets"][SecretAccount];

/** Why a save was refused. The codes are the Host's; `detail` is shown as it is when a code has no sentence of its own. */
export interface SettingsFailure {
  code: AppSettingsProtocolErrorCode | "coreSettingsInvalidFolder" | "shortcutInvalid" | "shortcutConflict" | "unavailable";
  /** The refused path. */
  path?: string;
  detail?: string;
}
export type SaveResult = { ok: true } | { ok: false; failure: SettingsFailure };

export interface ArchivedPickle {
  id: string;
  title?: string;
  /** Already shortened for display (`~/work/shop`). */
  folder?: string;
}

/** A login switch that shows the system's real state (`PickyLoginItemController`). Absent where the shell has none. */
export interface LoginItemState {
  isOn: boolean;
  needsApproval: boolean;
  error?: string;
}

export interface ClassificationState {
  /** Undefined until the statistics have loaded once. */
  isOn?: boolean;
  isUpdating: boolean;
  isResetting: boolean;
  loadError?: string;
  updateError?: string;
}
export type ClassificationReset = { kind: "idle" } | { kind: "pending" } | { kind: "success" } | { kind: "failed"; message: string };

export interface ShortcutCapture {
  role: ShortcutRole;
  /** What has been pressed so far. */
  draft?: Shortcut;
  /** What to press, or what was wrong with the last key. */
  message?: string;
}

export interface SettingsData {
  app: AppSettings;
  core: CoreSettingsValues;
  secrets: Readonly<Partial<Record<SecretAccount, SecretStatus>>>;
  identity: IdentityState;
  models: { options: readonly ModelOption[]; isLoading: boolean; automatic?: AutomaticTaskModels };
  accounts: AccountsState;
  /** A setting waits for the next start (`PickyRestartRequirement`). */
  requiresRestart: boolean;
  loginItem?: LoginItemState;
  /** Absent where a Host cannot outlive the app. */
  backgroundHost?: BackgroundHostState;
  /** Absent in a build without an updater. */
  update?: UpdateState;
  /** What this system asks for and whether it was given; no card without any. */
  permissions?: readonly PermissionRow[];
  /** Null until the Host has sent them; absent without a Host connection. */
  meetings?: { settings: MeetingSettings | null; changeFailed: boolean };
  edgeVoices: EdgeVoices;
  /** System speech recognition looks switched off. */
  isSystemDictationOff?: boolean;
  folders: { pinned: readonly string[]; recent: readonly string[] };
  archived: readonly ArchivedPickle[];
  archiveError?: string;
  classification: ClassificationState;
  classificationReset: ClassificationReset;
  capture?: ShortcutCapture;
}

export type PathKind = "mainAgentFolder" | "pickleFolder" | "piFolder" | "piProgram";

export interface SettingsActions {
  /** Resolves once the Host has answered, after the snapshot that carries the change. */
  changeApp(changes: AppSettingChange[]): Promise<SaveResult>;
  changeCore(patch: CoreSettingsPatch): Promise<SaveResult>;
  /** An empty key removes the stored one. False when the system's key store refused. */
  saveSecret(account: SecretAccount, key: string): Promise<boolean>;
  /** The system's file or folder dialog, starting at `from`. Undefined when it was cancelled. */
  choosePath(kind: PathKind, from: string): Promise<string | undefined>;
  openUrl(url: string): void;
  openAgentsFile(): void;
  openSystemSettings(place: "speechVoices" | "dictation" | "loginItems"): void;
  restartApp(): void;
  reloadModels(): void;
  identity: { save(name: string): Promise<{ ok: true } | { ok: false; detail?: string }>; retrySync(): void; reload(): void };
  accounts: {
    refresh(): void;
    signIn(provider: LoginProvider, options: { method?: LoginMethod; accountId?: string }): void;
    cancelSignIn(provider: LoginProvider): void;
    signOut(provider: LoginProvider, accountId?: string): void;
    use(provider: LoginProvider, accountId: string): void;
    rename(provider: LoginProvider, accountId: string, name: string): void;
    copyCode(code: string): void;
  };
  setLoginItem(isOn: boolean): void;
  setBackgroundHost(isOn: boolean): void;
  restartBackgroundHost(): void;
  resetTheme(): Promise<boolean>;
  runUpdate(): void;
  requestPermission(target: PermissionTarget): void;
  changeMeetings(change: Partial<MeetingSettings>): void;
  loadEdgeVoices(): void;
  /** Sends one short request with the stored key. Runs outside the page. */
  checkKey(provider: KeyProvider, request: { model: string; baseUrl: string }): Promise<ConnectionResult>;
  /** The shell listens to the keyboard, because the page does not get every key. `capture` in the data follows it. */
  startShortcutCapture(role: ShortcutRole): void;
  cancelShortcutCapture(): void;
  unpinFolder(path: string): void;
  removeRecentFolder(path: string): void;
  restorePickle(id: string): void;
  deletePickle(id: string): void;
  setClassification(isOn: boolean): void;
  reloadClassification(): void;
  resetClassification(): void;
  /** Asks what to do with the `picky` command of the user's terminals. */
  manageCommand(): void;
}
