/** The Remote access page's gateway, on fixture data: the values of the Mac's render gallery. */
import { signal } from "@preact/signals";
import { isPlausibleBotToken } from "@src/host/remote-access/telegram-text";
import type { ActivityEntry, RemoteActions, RemoteData } from "../../src/hub/remote/types";
import { recorded } from "./fixture";
import { answers, change, settings } from "./settings-fixture";

export const remote = signal<RemoteData | undefined>({
  gateway: { kind: "running" }, isHubConnected: true, isRunByBackgroundHost: true, publicUrl: "https://picky.example.com", localUrl: "http://127.0.0.1:17640", isOpeningBrowser: false, isRequestingSpeech: false,
  tailscale: { setup: "notInstalled", isServing: false, isBusy: false, canOpenApp: false }, quickTunnel: { state: { kind: "stopped" }, isRechecking: false, addressChanged: false },
  devices: [{ id: "device-1", name: "iPhone", isLocal: false, isOnline: true, pushEnabled: true }, { id: "device-2", name: "iPad", isLocal: false, isOnline: false, pushEnabled: false }],
  releaseUnsaved: false, isReleasing: false, pairing: { kind: "idle" }, telegram: { hasToken: false, isRequestingLink: false, isApproving: false }, activity: { entries: [], hasMore: false, isLoading: true }, roomTitles: { s1: "Release notes" },
});
export const changeRemote = (part: Partial<RemoteData>): void => { remote.value = { ...remote.value!, ...part }; };
const telegram = (part: Partial<RemoteData["telegram"]>): void => changeRemote({ telegram: { ...remote.value!.telegram, ...part } });

export const entries = (from: number, count: number): ActivityEntry[] => Array.from({ length: count }, (_, index) => ({ id: String(from + index), at: Date.now() - (from + index) * 60_000, action: "command", fields: { type: "session.send", sessionId: "s1", deviceId: "device-1", ip: "100.1.2.3", ingress: "tailscale" } }));

export const remoteActions = recorded<RemoteActions>({
  async change(changes) {
    if (answers.failure) return answers.failure.detail ?? "refused";
    let next: Record<string, any> = settings.value.app.remoteAccess;
    for (const { path: [first, second], value } of changes) next = { ...next, [first!]: second ? { ...next[first!], [second]: value } : value };
    change({ app: { ...settings.value.app, remoteAccess: next as (typeof settings.value.app)["remoteAccess"] } });
    return undefined;
  },
  restartGateway: () => undefined, openInBrowser: () => undefined, requestSpeech: () => undefined, openSpeechSettings: () => undefined, recheckTools: () => undefined,
  tailscale: { recheck: () => undefined, openApp: () => undefined, openDownload: () => undefined, serve: () => undefined },
  quickTunnel: { restart: () => undefined, recheck: () => undefined, dismissChange: () => changeRemote({ quickTunnel: { ...remote.value!.quickTunnel, addressChanged: false } }) },
  releaseLock: () => changeRemote({ isReleasing: true }),
  revokeDevice: (id) => changeRemote({ devices: remote.value!.devices.filter((device) => device.id !== id) }),
  pairing: { start: () => changeRemote({ pairing: { kind: "waiting", session: { code: "ABCD2345", expiresAt: Date.now() + 300_000 } } }), decide: (_requestId, connects) => changeRemote({ pairing: connects ? { kind: "connecting" } : { kind: "idle" } }), close: () => changeRemote({ pairing: { kind: "idle" } }) },
  telegram: {
    saveToken: async (token) => {
      if (!isPlausibleBotToken(token)) return "invalid";
      if (answers.refusedSecrets.includes("TELEGRAM_BOT_TOKEN")) return "notSaved";
      telegram({ hasToken: true });
      return "saved";
    },
    removeToken: () => telegram({ hasToken: false }), requestLink: () => telegram({ ownerLink: { url: "https://t.me/picky_bot?start=abc", expiresAt: Date.now() + 600_000 } }), openLink: () => undefined,
    approve: async () => true, dismissApproval: () => undefined, disconnectOwner: () => undefined,
    answerConfirmation: () => { const { confirmation: _, ...rest } = remote.value!.telegram; changeRemote({ telegram: rest }); },
  },
  activity: { reload: () => undefined, loadMore: () => undefined, filter: (deviceFilter) => { const { deviceFilter: _, ...activity } = remote.value!.activity; changeRemote({ activity: { ...activity, ...(deviceFilter === undefined ? {} : { deviceFilter }) } }); } },
});
