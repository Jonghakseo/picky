/** The Settings page's data and saves (web/ui/src/hub/settings/) from what client-core has. The rest reads as not available. */
import { t } from "@ui/i18n";
import type { LoaderState } from "@ui/hub/statistics/loader";
import { LOGIN_PROVIDERS, type ProviderState } from "@ui/hub/settings/model/accounts";
import { DEFAULT_NAME } from "@ui/hub/settings/model/name-editor";
import type { AppSettings, ArchivedPickle, CoreSettingsPatch, CoreSettingsValues, SaveResult, SettingsData, SettingsFailure } from "@ui/hub/settings/model/types";
import type { ConnectionResult } from "@ui/hub/settings/model/voice";
import type { Shortcut, ShortcutRole } from "@ui/hub/settings/model/shortcuts";
import type { ArchivedRow, CommandFailure, CommandOutcome, KeyCheck, PickleFolders, SettingChange, SettingsState } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";

/** `DEFAULT_SHORTCUTS` in agentd/src/features/app-settings/shapes.ts: what the Host gives a fresh install. */
export const SHORTCUT_DEFAULTS: Readonly<Record<ShortcutRole, Shortcut>> = {
  pushToTalk: { kind: "modifierCombo", modifiers: 262_144 + 524_288 },
  quickInput: { kind: "doubleTapModifier", modifiers: 262_144 },
  focusPickle: { kind: "physicalModifierChord", physicalKeys: ["leftCommand", "rightCommand"] },
};

export interface Archive {
  rows: readonly ArchivedPickle[];
  error?: string;
}

export const archivedPickle = ({ id, title, cwd }: ArchivedRow): ArchivedPickle => ({ id, title, ...(cwd === undefined ? {} : { folder: cwd }) });

/** Undefined until the Host sent both halves of the settings. */
export function settingsData(settings: SettingsState | undefined, folders: PickleFolders | undefined, archive: Archive, { load, running, consentError }: LoaderState): SettingsData | undefined {
  if (!settings?.app || !settings.core) return undefined;
  const app = settings.app.values as AppSettings;
  const core = settings.core.values as CoreSettingsValues;
  const unavailable = t("desktop.hub.actionPending");
  const signIn: ProviderState = { status: { kind: "failed", message: unavailable }, accounts: [] };
  return {
    app, core, secrets: settings.app.secrets,
    identity: { name: core["mainAgent.displayName"] || DEFAULT_NAME, canEdit: settings.app.file !== "unreadable", needsSetup: !app.mainAgentNameSetupCompleted, loadFailed: settings.app.file === "unreadable", sync: "synchronized" },
    models: { options: [], isLoading: false },
    accounts: { providers: Object.fromEntries(LOGIN_PROVIDERS.map((id) => [id, signIn])), limitsShow: "remaining" },
    requiresRestart: false,
    edgeVoices: { kind: "failed", message: unavailable },
    folders: { pinned: folders?.pinned ?? [], recent: folders?.recent ?? [] },
    archived: archive.rows, ...(archive.error === undefined ? {} : { archiveError: archive.error }),
    classification: {
      ...(load.kind === "loaded" && consentError === undefined ? { isOn: load.snapshot.classificationEnabled } : {}), isUpdating: running === "consent", isResetting: running === "reset",
      ...(load.kind === "failed" ? { loadError: load.message } : {}), ...(consentError === undefined ? {} : { updateError: consentError }),
    },
    classificationReset: { kind: running === "reset" ? "pending" : "idle" },
  };
}

/** In the page's words where client-core has its own; a refusal of the Host keeps its code, which the page may have a sentence for. */
export function saveFailure({ code, message, uncertain }: CommandFailure): SettingsFailure {
  if (uncertain) return { code: "unavailable", detail: t("desktop.action.uncertain") };
  if (code === "notConnected") return { code: "unavailable", detail: t("desktop.hub.saveOffline") };
  return { code: code as SettingsFailure["code"], detail: t("desktop.action.failed", message) };
}

export async function saveSettings(source: PageSource, changes: SettingChange[]): Promise<SaveResult> {
  const outcome = await source.command("settings.change", { changes });
  return outcome.ok ? { ok: true } : { ok: false, failure: saveFailure(outcome.error) };
}

export function connectionResult(check: KeyCheck): ConnectionResult {
  switch (check.result) {
    case "connected": return { kind: "connected", ms: check.milliseconds };
    case "failed": return { kind: "failed", ...(check.status === undefined ? {} : { status: check.status }) };
    default: return { kind: check.result };
  }
}

export const coreChanges = (patch: CoreSettingsPatch): SettingChange[] => Object.entries(patch).map(([key, value]) => ({ path: [key], value }));

/** All of them, page after page: the list on the settings page has no "more". */
export async function readArchive(source: PageSource, signal: AbortSignal): Promise<Archive | undefined> {
  const rows: ArchivedPickle[] = [];
  let after: string | null = null;
  do {
    const outcome: CommandOutcome<"archive.list"> = await source.command("archive.list", after === null ? {} : { after }, signal);
    if (signal.aborted) return undefined;
    if (!outcome.ok) return { rows, error: outcome.error.message };
    rows.push(...outcome.value.rows.map(archivedPickle));
    after = outcome.value.next;
  } while (after !== null);
  return { rows };
}
