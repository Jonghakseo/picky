/**
 * What the Host and the primary daemon push for four pages of the Hub: Plugins, Integrations, Memory, and Remote access. Each topic holds
 * the last state they told; the commands are in `commands/{plugins,integrations,memory,remote}.ts`.
 */
import { homedir } from "node:os";
import type { GithubConnectorUpdatedEvent } from "@src/host/github/protocol";
import type { RemoteActivity } from "@src/host/remote-access-protocol";
import type { HostClient, HostCommand, HostFrame } from "../host/host-client";
import { errorMessage, type Log } from "../log";
import type { ConnectorsState, ConnectorStatus, GithubConnectorState, McpProposal, McpState } from "../page/protocol-integrations";
import type { MemoryCleanup, MemoryState } from "../page/protocol-memory";
import type { PluginsState } from "../page/protocol-plugins";
import type { RemoteAccessState, RemoteActivityState, RemoteTopicState } from "../page/protocol-remote";
import type { RemoteAttention } from "../desktop/remote-banners";
import type { PhoneDictation } from "./phone-dictation";
import { PluginReload } from "./plugin-reload";
import { Plugins } from "./plugins";

interface ExtensionStates {
  plugins: PluginsState;
  connectors: ConnectorsState;
  mcp: McpState;
  githubConnector: GithubConnectorState;
  memory: MemoryState;
  remote: RemoteTopicState;
  remoteActivity: RemoteActivityState;
}
export type ExtensionTopic = keyof ExtensionStates;
/** The states kept here. `Plugins` keeps its own. */
type KeptStates = Omit<ExtensionStates, "plugins">;

export interface ExtensionsOptions {
  host: Pick<HostClient, "request" | "openStream">;
  send(command: HostCommand): void;
  language(): "ko" | "en";
  onChanged(topic: ExtensionTopic): void;
  /**
   * This client is the user's desktop. Beside another one, that one applies what a third party changed, and opens what the Host wants
   * opened.
   */
  isPresenting(): boolean;
  /** Absent without a shell. */
  openUrl?(url: string): Promise<void>;
  openRemotePage?(): void;
  /** A phone or a messenger started this turn of the main agent: nothing is drawn or said for it here. */
  onRemoteTurn(contextId: string, channel: string): void;
  onRemoteAttention(attention: RemoteAttention): void;
  dictation: PhoneDictation;
  log: Log;
}

const MAX_REMOTE_TURNS = 200;
/** What each kind of address the Host may ask to open has to look like. */
const OPENABLE: Record<string, RegExp> = { browser: /^http:\/\/127\.0\.0\.1[:/]/, telegram: /^https:\/\/t\.me\//, tailscaleDownload: /^https:\/\/([a-z0-9-]+\.)*tailscale\.com\// };

export class Extensions {
  readonly plugins: Plugins;
  readonly reload: PluginReload;
  /** Connectors this client waits for: only their sign-in pages are opened. */
  readonly signingIn = new Set<string>();
  /** `mcp.json`, as the last listing named it. */
  mcpConfigPath?: string;
  private readonly states: KeptStates = {
    connectors: { connectors: null, changes: 0 },
    mcp: { proposals: [], changes: 0 },
    githubConnector: { connector: null },
    memory: { home: homedir(), cleanup: null },
    remote: { access: null },
    remoteActivity: { activity: null },
  };
  private readonly remoteTurns = new Set<string>();

  constructor(private readonly options: ExtensionsOptions) {
    const { host, onChanged, language } = options;
    const changed = (): void => onChanged("plugins");
    this.reload = new PluginReload({ openStream: (command, listener) => host.openStream(command, listener), onChanged: changed });
    this.plugins = new Plugins({ host, language, onChanged: changed }, this.reload);
  }

  static owns(topic: string): topic is ExtensionTopic {
    return /^(plugins|connectors|mcp|githubConnector|memory|remote|remoteActivity)$/.test(topic);
  }

  read(topic: ExtensionTopic): ExtensionStates[ExtensionTopic] {
    return topic === "plugins" ? this.plugins.state() : this.states[topic];
  }

  /** Nobody looked at it before. */
  watched(topic: string): void {
    if (topic === "plugins" && this.plugins.state().states === null) this.refreshPlugins();
  }

  connected(): void {
    this.reload.connected();
    if (this.plugins.isWanted) this.refreshPlugins();
  }

  disconnected(): void {
    this.states.githubConnector = { connector: null };
    this.states.memory = { ...this.states.memory, cleanup: null };
    this.states.remote = { access: null };
    this.states.remoteActivity = { activity: null };
    this.options.dictation.disconnected();
    // What waited there cannot be answered any more.
    this.options.onRemoteAttention({ kind: "pairingSettled" });
    for (const topic of ["githubConnector", "memory", "remote", "remoteActivity"] as const) this.options.onChanged(topic);
  }

  languageChanged(): void {
    if (this.plugins.isWanted) this.refreshPlugins();
  }

  stop(): void {
    this.reload.stop();
  }

  /** Takes a frame of these pages; returns false for any other, and for one that others read too. */
  receive(frame: HostFrame): boolean {
    this.reload.receive(frame);
    return this.receivePlugins(frame) || this.receiveMcp(frame) || this.receiveRemote(frame);
  }

  /** Plugins, connectors, the GitHub card, and the memory. */
  private receivePlugins(frame: HostFrame): boolean {
    switch (frame.type) {
      case "pluginCatalogSnapshot":
        this.plugins.keptChanged(frame.keptRecommendations as string[]);
        if (this.states.connectors.connectors === null && frame.connectors) this.set("connectors", { ...this.states.connectors, connectors: frame.connectors as ConnectorStatus[] });
        return true;
      case "pluginFilesChanged":
        this.changedElsewhere();
        if (this.plugins.isWanted) this.refreshPlugins();
        return true;
      case "connectorList":
        if (frame.ok === true) this.listed(frame.connectors as ConnectorStatus[]);
        return true;
      case "connectorsChanged":
        this.set("connectors", { ...this.states.connectors, changes: this.states.connectors.changes + 1 });
        return true;
      case "connectorAuthUrlRequested":
        if (this.signingIn.has(String(frame.connectorId))) this.open(String(frame.url), /^https:\/\//i);
        return true;
      case "githubConnectorUpdated": {
        const { id: _id, protocolVersion: _version, timestamp: _timestamp, type: _type, commandId: _command, ...connector } = frame as HostFrame & GithubConnectorUpdatedEvent;
        this.set("githubConnector", { connector });
        return true;
      }
      case "memoryDreamingState":
        this.set("memory", { ...this.states.memory, cleanup: frame.state as MemoryCleanup });
        return true;
      default:
        return false;
    }
  }

  private receiveMcp(frame: HostFrame): boolean {
    switch (frame.type) {
      case "mcpServersChanged":
        // Conversations read `mcp.json` only when they start.
        this.changedElsewhere();
        this.set("mcp", { ...this.states.mcp, changes: this.states.mcp.changes + 1 });
        return true;
      case "mcpServerList":
        if (frame.ok !== true) return true;
        this.mcpConfigPath = frame.configPath as string | undefined;
        if (frame.proposals) this.set("mcp", { ...this.states.mcp, proposals: frame.proposals as McpProposal[] });
        return true;
      case "mcpServerProposalsChanged":
        this.set("mcp", { ...this.states.mcp, proposals: frame.proposals as McpProposal[] });
        return true;
      default:
        return false;
    }
  }

  private receiveRemote(frame: HostFrame): boolean {
    switch (frame.type) {
      case "remoteAccessSnapshot":
        this.set("remote", { access: frame.state as RemoteAccessState });
        this.options.dictation.served();
        return true;
      case "remoteAccessActivity": {
        const { entries, hasMore, isLoading, deviceFilter } = frame as HostFrame & RemoteActivity;
        this.set("remoteActivity", { activity: { entries, hasMore, isLoading, ...(deviceFilter === undefined ? {} : { deviceFilter }) } });
        return true;
      }
      case "remoteAccessOpen": {
        const rule = OPENABLE[String(frame.target)];
        if (rule) this.open(String(frame.url), rule);
        return true;
      }
      case "remoteAccessPageRequested":
        this.options.openRemotePage?.();
        return true;
      case "remoteAccessAttention":
        this.options.onRemoteAttention(frame.attention as RemoteAttention);
        return true;
      case "remoteDictationRequested":
        this.options.dictation.receive(frame);
        return true;
      case "remoteMainInput":
        this.noteRemoteTurn(String(frame.contextId), typeof frame.channel === "string" ? frame.channel : "phone");
        return true;
      default:
        return false;
    }
  }

  /** Whether the frame draws or says something for a turn that began on a phone or in a messenger. */
  isOfRemoteTurn(frame: HostFrame): boolean {
    const named = [frame, frame.identity, frame.request] as Array<{ contextId?: unknown } | undefined>;
    return this.remoteTurns.size > 0 && named.some((part) => typeof part?.contextId === "string" && this.remoteTurns.has(part.contextId));
  }

  refreshPlugins(): void {
    this.plugins.refresh().catch((error: unknown) => this.options.log("reading the plugins failed", { error: errorMessage(error) }));
  }

  private listed(connectors: ConnectorStatus[]): void {
    this.set("connectors", { ...this.states.connectors, connectors });
    this.options.send({ type: "rememberConnectors", connectors });
  }

  private changedElsewhere(): void {
    if (this.options.isPresenting()) this.reload.noteChanged();
  }

  private noteRemoteTurn(contextId: string, channel: string): void {
    this.remoteTurns.add(contextId);
    if (this.remoteTurns.size > MAX_REMOTE_TURNS) this.remoteTurns.delete(this.remoteTurns.values().next().value!);
    this.options.onRemoteTurn(contextId, channel);
  }

  /** The address may work once: it is never logged. */
  private open(url: string, rule: RegExp): void {
    if (!rule.test(url) || !URL.canParse(url)) return this.options.log("an address of the Host was not opened", { reason: "unexpected" });
    if (!this.options.openUrl) return this.options.log("an address of the Host was not opened", { reason: "noShell" });
    this.options.openUrl(url).catch(() => this.options.log("an address of the Host was not opened", { reason: "refused" }));
  }

  private set<T extends keyof KeptStates>(topic: T, state: KeptStates[T]): void {
    this.states[topic] = state;
    this.options.onChanged(topic);
  }
}
