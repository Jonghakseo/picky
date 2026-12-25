/**
 * Puts a Host that owns the app settings in charge of remote access: the control and everything it reaches outside this folder. Kept out of
 * `host/main.ts` so that the Host's composition stays a few lines.
 */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import type { AppSettingsClient, AppSettingsService } from "../../features/app-settings/app-settings-service.js";
import { APP_SECRET_SERVICE } from "../../features/app-settings/secret-status.js";
import { DaemonNoAnswerError } from "../../gateway/daemon-link.js";
import { mainRequestWithoutApp } from "../../gateway/main-requests.js";
import { createSecretStore, type SecretStore } from "../../platform/keychain.js";
import { computerKind } from "../../platform/computer-kind.js";
import { macAppOwnsSecrets } from "../../platform/mac-app-settings.js";
import { readClipboardText, telegramAppInstalled } from "../../platform/telegram-app.js";
import { remoteDataDir } from "../../remote/host-remote-access.js";
import type { HubRequest } from "../../remote/hub-protocol.js";
import type { HostRemoteAccessService } from "../session-relay-remote-access.js";
import { HostRemoteControl, type RemoteMainInput } from "./control.js";
import { HubClient } from "./hub-client.js";
import { createReachabilityCheck } from "./reachability.js";
import { systemTailscale } from "./tailscale.js";
import type { TokenStore } from "./telegram-channel.js";
import { fileAddressMemory } from "./tunnel-address.js";

export interface HostRemoteControlWiring {
  appSettings: AppSettingsService;
  appSupportDir: string;
  isBackground: boolean;
  appVersion: string;
  /** The primary daemon's core settings, for the main agent's name. */
  readCoreSettings: () => Promise<Record<string, unknown> | undefined>;
  /** Sends one command of the Host's own to the primary and waits for its answer. */
  sendToPrimary: (body: Record<string, unknown>, timeoutMs: number) => Promise<void>;
}

/** What a phone calls this computer: the name the user gave it, which on a Mac's network has a suffix, else what it is. */
export const computerName = (host = hostname(), platform?: NodeJS.Platform): string => host.replace(/\.local$/i, "").slice(0, 200) || computerKind(platform);

const TICK_MS = 10_000;
/** A tick this late means that the computer slept. */
const SLEPT_MS = 30_000;

export async function createHostRemoteControl(wiring: HostRemoteControlWiring): Promise<HostRemoteAccessService> {
  const { appSettings } = wiring;
  await appSettings.ready;
  const directory = remoteDataDir(wiring.appSupportDir);
  let control: HostRemoteControl | undefined;
  const pending = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  const settle = (id: string, error?: Error): void => {
    const waiter = pending.get(id);
    pending.delete(id);
    if (error) waiter?.reject(error);
    else waiter?.resolve();
  };
  let settings: Parameters<HostRemoteControl["settingsChanged"]>[0] | undefined;
  // The Host is one more client of its own settings service, so an edit from a window and one from here take the same way.
  const client: AppSettingsClient = {
    sendAppSettingsSnapshot: (snapshot) => {
      settings = snapshot.settings.remoteAccess;
      control?.settingsChanged(settings);
    },
    ackAppSettingsCommand: (id) => settle(id),
    failAppSettingsCommand: (id, _code, message) => settle(id, new Error(message)),
  };
  appSettings.attach(client);
  if (!settings) throw new Error("The app settings have no remote access section.");
  const tokens = telegramTokenStore();
  control = new HostRemoteControl({
    directory,
    settings,
    isBackground: wiring.isBackground,
    appVersion: wiring.appVersion.slice(0, 100),
    computerName: computerName(),
    mainAgentName: async () => {
      const name = (await wiring.readCoreSettings())?.["mainAgent.displayName"];
      return typeof name === "string" ? name : undefined;
    },
    changeSettings: (changes) => new Promise((resolve, reject) => {
      const id = `host-remote-${randomUUID()}`;
      pending.set(id, { resolve, reject });
      void appSettings.handle(client, { id, type: "changeAppSettings", changes });
    }),
    hub: new HubClient(),
    tailscale: systemTailscale(),
    checkReachability: createReachabilityCheck(),
    addressMemory: fileAddressMemory(join(directory, "quick-tunnel-address.json")),
    tokens: {
      read: tokens.read,
      // The settings say which secrets are set.
      write: async (token) => { await tokens.write(token); void appSettings.refreshSecrets(); },
      delete: async () => { await tokens.delete(); void appSettings.refreshSecrets(); },
    },
    readClipboard: () => readClipboardText(),
    telegramAppInstalled: () => telegramAppInstalled(),
    runRequest: (request, announce) => runHubRequest(wiring.sendToPrimary, request, announce),
  });
  watchTime(control);
  return { control, directory };
}

/**
 * What a phone or a messenger asks of the main agent goes to the primary the way the gateway sends it while the Mac app is closed: with the
 * typed text and nothing from the screen. Dictation and "is somebody using this computer" need the desktop client and fail as they do then.
 */
export function runHubRequest(sendToPrimary: HostRemoteControlWiring["sendToPrimary"], request: HubRequest, announce: (input: RemoteMainInput) => void): Promise<unknown> {
  const link = {
    send: async (command: unknown, timeoutMs = 10_000): Promise<undefined> => {
      try {
        await sendToPrimary(command as Record<string, unknown>, timeoutMs);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // The gateway tells a timeout by its words.
        throw /in time/.test(message) ? new DaemonNoAnswerError("The primary timed out.", "timeout") : error;
      }
      return undefined;
    },
  };
  if (request.type !== "main.send" || request.text.trim() === "") return mainRequestWithoutApp(link, request);
  const contextId = request.contextId ?? `context-${randomUUID()}`;
  // Before the turn starts: a reply that arrives first would be shown and spoken here.
  announce({ contextId, text: request.text.trim(), ...(request.channel ? { channel: request.channel } : {}) });
  return mainRequestWithoutApp(link, { ...request, contextId });
}

/** The account the Mac app uses, in this system's store. On macOS that item is the app's own, and reading it here would ask the user. */
function telegramTokenStore(): TokenStore {
  let store: SecretStore | undefined;
  const open = (): SecretStore => {
    if (macAppOwnsSecrets()) throw new Error("The Mac app keeps this secret.");
    return (store ??= createSecretStore({ service: APP_SECRET_SERVICE, account: "TELEGRAM_BOT_TOKEN" }));
  };
  return { read: async () => open().read(), write: async (token) => open().write(token), delete: async () => open().delete() };
}

/** Notices a sleep, and a new name of the main agent. */
function watchTime(control: HostRemoteControl): void {
  let last = Date.now();
  setInterval(() => {
    const now = Date.now();
    if (now - last > SLEPT_MS) control.noteWake();
    last = now;
    void control.refreshAgentName();
  }, TICK_MS).unref();
}
