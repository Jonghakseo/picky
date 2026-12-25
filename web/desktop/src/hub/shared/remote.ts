/** Remote access on client-core, for `host.shared`: the pairing sheet outlives the drawing that opened it and reads the same signals. */
import { computed, type ReadonlySignal } from "@preact/signals";
import { remoteData } from "@ui/hub/remote/host-data";
import type { RemoteActions, RemoteData, RemoteSettings } from "@ui/hub/remote/types";
import type { CommandArgs, CommandName } from "../../../../client-core/src/page/protocol";
import type { HubHost } from "../host";
import { topicSignal } from "../../page/source";
import { saveSettings } from "../settings-data";
import { archivedTitles } from "./archived-titles";
import { tell } from "./result";

export interface RemoteModel {
  /** Undefined until the Host sent its settings. */
  settings: ReadonlySignal<RemoteSettings | undefined>;
  /** Undefined where the Host does not run remote access, and while there is none. */
  data: ReadonlySignal<RemoteData | undefined>;
  actions: RemoteActions;
}

type RemoteCommand = Extract<CommandName, `remote.${string}`>;

export function remote(host: HubHost): RemoteModel {
  const { source } = host;
  const { value: access } = topicSignal(source, "remote");
  const { value: activity } = topicSignal(source, "remoteActivity");
  const { value: dock } = topicSignal(source, "dock");
  const archived = archivedTitles(source, dock, computed(() => (activity.value?.activity?.entries ?? []).flatMap(({ fields: { sessionId } }) => (typeof sessionId === "string" ? [sessionId] : []))));
  const roomTitles = computed(() => ({ ...archived.value, ...Object.fromEntries(Object.values(dock.value?.rows ?? {}).map(({ id, title }) => [id, title])) }));
  const run = <N extends RemoteCommand>(name: N, args: CommandArgs<N>): void => void tell(host, name, args);
  const plain = (name: RemoteCommand) => (): void => run(name, {} as never);
  return {
    settings: computed(() => host.settings.value?.app?.values.remoteAccess as RemoteSettings | undefined),
    data: computed(() => remoteData(access.value?.access ?? null, activity.value?.activity ?? null, roomTitles.value)),
    actions: {
      async change(changes) {
        const result = await saveSettings(source, changes.map(({ path, value }) => ({ path: ["remoteAccess", ...path], value })));
        return result.ok ? undefined : result.failure.detail;
      },
      restartGateway: plain("remote.restartGateway"),
      openInBrowser: plain("remote.openInBrowser"),
      // The rows of phone dictation are not drawn: no Host asks for the system's leave.
      requestSpeech: () => {}, openSpeechSettings: () => {},
      // The page asks by itself, so nothing is said.
      recheckTools: () => void source.command("remote.recheckTools", {}),
      tailscale: { recheck: plain("remote.tailscale.recheck"), openApp: plain("remote.tailscale.openApp"), openDownload: plain("remote.tailscale.openDownload"), serve: (enabled) => run("remote.tailscale.serve", { enabled }) },
      quickTunnel: { restart: plain("remote.quickTunnel.restart"), recheck: plain("remote.quickTunnel.recheck"), dismissChange: plain("remote.quickTunnel.dismissChange") },
      releaseLock: plain("remote.releaseLock"),
      revokeDevice: (deviceId) => run("remote.revokeDevice", { deviceId }),
      pairing: { start: plain("remote.pairing.start"), decide: (requestId, approve) => run("remote.pairing.decide", { requestId, approve }), close: plain("remote.pairing.close") },
      telegram: {
        async saveToken(token) {
          const outcome = await source.command("remote.telegram.saveToken", { token });
          return outcome.ok ? "saved" : outcome.error.code === "remoteAccessTokenInvalid" ? "invalid" : "notSaved";
        },
        removeToken: plain("remote.telegram.removeToken"), requestLink: plain("remote.telegram.requestLink"), openLink: plain("remote.telegram.openLink"),
        approve: async (code) => (await source.command("remote.telegram.approve", { code })).ok,
        dismissApproval: plain("remote.telegram.dismissApproval"), disconnectOwner: plain("remote.telegram.disconnectOwner"),
        answerConfirmation: (confirmationId, isConfirmed) => run("remote.telegram.answerConfirmation", { confirmationId, isConfirmed }),
      },
      activity: {
        reload: () => void source.command("remote.activity.reload", {}), loadMore: plain("remote.activity.loadMore"),
        filter: (deviceId) => run("remote.activity.filter", deviceId === undefined ? {} : { deviceId }),
      },
    },
  };
}
