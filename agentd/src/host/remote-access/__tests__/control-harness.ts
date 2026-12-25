/** A `HostRemoteControl` with everything around it replaced: the gateway's messages, the processes, Tailscale and the secret store are the test's. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultRemoteAccess } from "../../../features/app-settings/shapes.js";
import type { HostRemoteAccessState } from "../../../remote/host-remote-access.js";
import { HUB_PROTOCOL_VERSION, HubToGatewayMessageSchema, type GatewayToHubMessage, type HubRequest, type HubToGatewayMessage } from "../../../remote/hub-protocol.js";
import { RemoteAccessCommandSchema, RemoteAccessStateSchema, type RemoteAccessState, type RemoteDictationRequest } from "../../remote-access-protocol.js";
import { HostRemoteControl, type RemoteAccessClient, type RemoteAttention, type RemoteMainInput, type RemoteOpen, type RemoteSettings } from "../control.js";
import type { HubTransport } from "../hub-client.js";
import type { ReachabilityCheck } from "../reachability.js";
import { TailscaleError, type TailscaleRunner } from "../tailscale.js";
import type { TelegramTimeouts } from "../telegram-channel.js";

export const TOKEN = "123456789:AAH-example_token_not_real_000000";
export const OTHER_TOKEN = "987654321:AAH-other_token_not_real_0000000000";

export class FakeHub implements HubTransport {
  onMessage: (message: GatewayToHubMessage) => void = () => undefined;
  onConnectedChange: (connected: boolean) => void = () => undefined;
  readonly connections: { url: string; token: string }[] = [];
  disconnects = 0;
  readonly sent: HubToGatewayMessage[] = [];
  isConnected = false;

  connect(url: string, token: string): void { this.connections.push({ url, token }); }
  disconnect(): void {
    this.disconnects += 1;
    this.setConnected(false);
  }
  send(message: HubToGatewayMessage): void {
    // The gateway drops a message that its schema refuses without a word.
    if (this.isConnected) this.sent.push(HubToGatewayMessageSchema.parse(message));
  }
  setConnected(connected: boolean): void {
    if (this.isConnected === connected) return;
    this.isConnected = connected;
    this.onConnectedChange(connected);
  }
  types(): string[] { return this.sent.map(({ type }) => type); }
  last<Type extends HubToGatewayMessage["type"]>(type: Type): Extract<HubToGatewayMessage, { type: Type }> | undefined {
    return this.sent.filter((message): message is Extract<HubToGatewayMessage, { type: Type }> => message.type === type).at(-1);
  }
}

export class FakeWindow implements RemoteAccessClient {
  readonly states: RemoteAccessState[] = [];
  readonly answers: string[] = [];
  readonly opened: RemoteOpen[] = [];
  readonly attention: RemoteAttention[] = [];
  readonly inputs: RemoteMainInput[] = [];
  readonly recordings: RemoteDictationRequest[] = [];
  pagesShown = 0;

  // Parsed as a client would: a state the protocol does not allow fails here.
  sendRemoteAccessSnapshot(state: RemoteAccessState, _revision: number, commandId?: string): void {
    this.states.push(RemoteAccessStateSchema.strict().parse(structuredClone(state)));
    if (commandId !== undefined) this.answers.push(commandId);
  }
  sendRemoteAccessOpen(open: RemoteOpen): void { this.opened.push(open); }
  sendRemoteAccessAttention(attention: RemoteAttention): void { this.attention.push(attention); }
  sendRemoteAccessPageRequested(): void { this.pagesShown += 1; }
  sendRemoteMainInput(input: RemoteMainInput): void { this.inputs.push(input); }
  sendRemoteDictation(request: RemoteDictationRequest): void { this.recordings.push(request); }
}

/** `tailscale` with a Serve configuration that its own commands change. */
export class FakeTailscale implements TailscaleRunner {
  installed = false;
  app = false;
  appsOpened = 0;
  readonly calls: string[] = [];
  status = '{"BackendState":"Running","Self":{"DNSName":"mac.tailnet-1234.ts.net."}}';
  serve = "{}";
  /** Calls that fail, by their first words. */
  failing: string[] = [];
  failure = new TailscaleError({ code: "noOutput" });

  isInstalled(): boolean { return this.installed; }
  canOpenApp(): boolean { return this.app; }
  openApp(): void { this.appsOpened += 1; }
  async run(args: string[]): Promise<{ stdout: string; stderr: string }> {
    const call = args.join(" ");
    this.calls.push(call);
    if (args[1] === "--bg") this.serve = servedAt(Number(call.split(":").at(-1)));
    if (args[2] === "off") this.serve = "{}";
    if (this.failing.some((prefix) => call.startsWith(prefix))) throw this.failure;
    return { stdout: call === "status --json" ? this.status : call === "serve status --json" ? this.serve : "", stderr: "" };
  }
  get stops(): number { return this.calls.filter((call) => call.endsWith(" off")).length; }
}
export const servedAt = (port: number): string => JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { "mac.tailnet-1234.ts.net:443": { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } } });

export type SettingsPart = Partial<Omit<RemoteSettings, "telegram">> & { telegram?: Partial<RemoteSettings["telegram"]> };
export const settingsWith = ({ telegram, ...part }: SettingsPart, base = defaultRemoteAccess()): RemoteSettings => ({ ...base, ...part, telegram: { ...base.telegram, ...telegram } });

export interface HarnessOptions {
  checkReachability?: ReachabilityCheck;
  timeouts?: Partial<TelegramTimeouts>;
  directory?: string;
  tailscale?: FakeTailscale;
  token?: string;
  rememberedAddress?: string;
}

export class ControlHarness {
  readonly directory: string;
  readonly hub = new FakeHub();
  readonly window = new FakeWindow();
  readonly tailscale: FakeTailscale;
  readonly control: HostRemoteControl;
  settings: RemoteSettings;
  token: string | undefined;
  refusesSecrets = false;
  clipboard: string | undefined;
  hasTelegramApp = true;
  address: string | undefined;
  agentName: string | undefined = "Nori";
  polls = 0;
  gatewayRestarts = 0;
  tunnelRestarts = 0;
  readonly requests: HubRequest[] = [];
  private processes: HostRemoteAccessState = { version: 1, hostPid: 1, updatedAt: "", gateway: { state: "stopped" }, quickTunnel: { state: "stopped" } };
  private commands = 0;

  constructor(settings: SettingsPart = {}, options: HarnessOptions = {}) {
    this.directory = options.directory ?? mkdtempSync(join(tmpdir(), "picky-remote-control-"));
    this.settings = settingsWith(settings);
    this.tailscale = options.tailscale ?? new FakeTailscale();
    this.token = options.token;
    this.address = options.rememberedAddress;
    this.control = new HostRemoteControl({
      directory: this.directory,
      settings: this.settings,
      isBackground: true,
      appVersion: "1.2.3",
      computerName: "Test PC",
      mainAgentName: async () => this.agentName,
      changeSettings: async (changes) => {
        for (const { path, value } of changes) this.apply(path[1] === "telegram" ? { telegram: { [path[2]!]: value } } : { [path[1]!]: value });
      },
      hub: this.hub,
      tailscale: this.tailscale,
      checkReachability: options.checkReachability ?? (async () => ({ kind: "reachable" })),
      addressMemory: { load: () => this.address, save: (url) => { this.address = url; } },
      tokens: {
        read: async () => this.token,
        write: async (token) => {
          if (this.refusesSecrets) throw new Error("refused");
          this.token = token;
        },
        delete: async () => {
          if (this.refusesSecrets) throw new Error("refused");
          this.token = undefined;
        },
      },
      readClipboard: async () => this.clipboard,
      telegramAppInstalled: async () => this.hasTelegramApp,
      runRequest: async (request, announce) => {
        this.requests.push(request);
        if (request.type === "main.send") announce({ contextId: "context-1", text: request.text });
        if (request.type === "main.abort") throw Object.assign(new Error("Nothing to stop."), { code: "macOffline" });
        return undefined;
      },
      telegramTimeouts: { confirmation: 2_000, channel: 2_000, answer: 2_000, settings: 2_000, ...options.timeouts },
      openBrowserTimeoutMs: 50,
    });
    this.control.attach(this.window);
    this.control.start({ hubToken: "hub-token", state: () => this.processes, poll: () => { this.polls += 1; }, restartGateway: () => { this.gatewayRestarts += 1; }, restartTunnel: () => { this.tunnelRestarts += 1; } });
  }

  get state(): RemoteAccessState { return this.control.state(); }

  apply(part: SettingsPart): void {
    this.settings = settingsWith(part, this.settings);
    this.control.settingsChanged(this.settings);
  }
  gateway(gateway: HostRemoteAccessState["gateway"]): void { this.report({ gateway }); }
  tunnel(quickTunnel: HostRemoteAccessState["quickTunnel"]): void { this.report({ quickTunnel }); }
  private report(part: Partial<HostRemoteAccessState>): void {
    this.processes = { ...this.processes, ...part };
    this.control.processesChanged(this.processes);
  }
  /** The gateway runs and has spoken. */
  async connect(): Promise<void> {
    this.gateway({ state: "running", port: this.settings.port });
    this.hub.setConnected(true);
    this.say({ type: "gateway.hello", protocolVersion: HUB_PROTOCOL_VERSION, version: "1.2.3", port: this.settings.port });
    await settled();
  }
  say(message: GatewayToHubMessage): void { this.hub.onMessage(message); }
  /** Sends a command as a window does, through the protocol's schema. */
  run(type: string, fields: Record<string, unknown> = {}, window: RemoteAccessClient = this.window): Promise<void> {
    return this.control.handleCommand(window, RemoteAccessCommandSchema.parse({ id: `c${(this.commands += 1)}`, protocolVersion: "2026-08-25", type, ...fields }));
  }
  dispose(): void {
    this.control.stop();
    rmSync(this.directory, { recursive: true, force: true });
  }
}

/** Everything that waits only for other promises has run. */
export async function settled(): Promise<void> {
  for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setImmediate(resolve));
}
