import "@ui/hub/settings/settings.css";
import type { JSX } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import type { HubPageProps } from "@ui/hub/shell/registry";
import type { SettingsActions } from "@ui/hub/settings/model/types";
import { SettingsPage } from "@ui/hub/settings/SettingsPage";
import type { CommandArgs, CommandName } from "../../../../client-core/src/page/protocol";
import type { HubHost, HubPageModule } from "../host";
import { PendingPage } from "../Pending";
import { connectionResult, coreChanges, readArchive, saveFailure, saveSettings, settingsData, SHORTCUT_DEFAULTS, type Archive } from "../settings-data";
import { meetingSettings } from "../shared/meeting-settings";
import { models } from "../shared/models";
import { permissionRows } from "../onboarding";
import { accountActions, accountProviders } from "../shared/accounts";
import { limits } from "../shared/limits";
import { manageShellCommand } from "../shared/shell-command";
import { statistics } from "../shared/statistics";
import { useTopic } from "../topics";

function settingsActions(host: HubHost): SettingsActions {
  const { source, shell, say } = host;
  const pending = (): void => say(t("desktop.hub.actionPending"));
  const run = async <N extends CommandName>(name: N, args: CommandArgs<N>): Promise<void> => {
    const outcome = await source.command(name, args);
    if (!outcome.ok) say(saveFailure(outcome.error).detail!);
  };
  return {
    changeApp: (changes) => saveSettings(source, changes),
    changeCore: (patch) => saveSettings(source, coreChanges(patch)),
    async saveSecret(account, key) {
      if (account === "TELEGRAM_BOT_TOKEN") throw new Error("Remote access keeps this one.");
      const outcome = await source.command("settings.storeKey", { account, key });
      if (!outcome.ok) say(saveFailure(outcome.error).detail!);
      return outcome.ok;
    },
    async choosePath(kind, from) {
      const piFolder = (host.settings.peek()?.values.piCodingAgentDir ?? "") as string;
      const startIn = from || (kind === "piProgram" ? piFolder : "");
      const outcome = await source.command(kind === "piProgram" ? "shell.chooseProgram" : "shell.chooseFolder", startIn === "" ? {} : { startIn });
      if (outcome.ok) return outcome.value.path ?? undefined;
      say(outcome.error.code === "noShell" ? t("desktop.hub.needsApp") : saveFailure(outcome.error).detail!);
      return undefined;
    },
    openUrl: host.openLink,
    openAgentsFile: pending, openSystemSettings: pending,
    restartApp: () => (shell.quit ? shell.quit("restart") : say(t("desktop.hub.needsApp"))),
    identity: {
      async save(name) {
        const result = await saveSettings(source, [...coreChanges({ "mainAgent.displayName": name }), { path: ["mainAgentNameSetupCompleted"], value: true }]);
        return result.ok ? result : { ok: false, ...(result.failure.detail === undefined ? {} : { detail: result.failure.detail }) };
      },
      retrySync: () => {}, reload: () => {},
    },
    accounts: accountActions(host),
    setLoginItem: pending, setBackgroundHost: pending, restartBackgroundHost: pending,
    resetTheme: async () => (await saveSettings(source, [{ path: ["uiTheme"], value: null }])).ok,
    runUpdate: pending, requestPermission: (id) => void run("permissions.request", { id }),
    changeMeetings: (part) => void host.shared(meetingSettings).change(part),
    // Cards ask for these by themselves when they appear, so nothing is said.
    loadEdgeVoices: () => {}, reloadModels: () => host.shared(models).refresh(),
    async checkKey(provider, request) {
      const outcome = await source.command("voice.checkKey", { provider, ...request });
      return outcome.ok ? connectionResult(outcome.value) : { kind: "failed" };
    },
    startShortcutCapture: pending, cancelShortcutCapture: () => {},
    unpinFolder: (cwd) => void run("folders.unpin", { cwd }),
    removeRecentFolder: (cwd) => void run("folders.removeRecent", { cwd }),
    restorePickle: (sessionId) => void run("session.restore", { sessionId }),
    deletePickle: (sessionId) => void run("session.delete", { sessionId }),
    setClassification: (isOn) => void host.shared(statistics).setClassification(isOn),
    reloadClassification: () => void host.shared(statistics).refresh(),
    resetClassification: () => void host.shared(statistics).resetClassifications(),
    manageCommand: () => void manageShellCommand(host),
  };
}

const NO_ARCHIVE: Archive = { rows: [] };

function Settings({ host, ...props }: HubPageProps & { host: HubHost }): JSX.Element {
  const dock = useTopic(host, "dock", props.isActive);
  const actions = useMemo(() => settingsActions(host), []);
  const [archive, setArchive] = useState(NO_ARCHIVE);
  const isConnected = host.isConnected.value;
  const version = dock?.archived.version;
  useEffect(() => {
    if (!props.isActive || !isConnected || version === undefined) return;
    const reading = new AbortController();
    void readArchive(host.source, reading.signal).then((read) => { if (read) setArchive(read); });
    return () => reading.abort();
  }, [props.isActive, isConnected, version]);
  useEffect(() => { if (props.isActive && isConnected) host.shared(statistics).refreshIfNeeded(); }, [props.isActive, isConnected]);
  const checks = host.shared(limits);
  useEffect(() => (props.isActive && isConnected ? checks.follow() : undefined), [props.isActive, isConnected]);
  const { snapshot, mode } = checks.state.value;
  const accounts = useTopic(host, "accounts", props.isActive);
  const permissions = useTopic(host, "permissions", props.isActive);
  const data = settingsData(host.settings.value, dock?.folders, archive, host.shared(models).state.value, host.shared(statistics).state.value, { accounts: { providers: accountProviders(accounts, snapshot), limitsShow: mode }, permissions: permissionRows(permissions) });
  if (!data) return <PendingPage page="settings" />;
  return <SettingsPage {...props} data={{ ...data, meetings: host.shared(meetingSettings).state.value }} actions={actions} shortcutDefaults={SHORTCUT_DEFAULTS} />;
}

export const page: HubPageModule = (host) => ({ ownsScrolling: true, component: (props) => <Settings {...props} host={host} /> });
