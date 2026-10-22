import { randomUUID } from "node:crypto";
import type { LogField } from "../local-log.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { DockLayoutService } from "./dock-layout-service.js";
import type { DockLayoutStore } from "./dock-layout-store.js";
import { PickleFoldersService } from "./pickle-folders-service.js";
import type { PickleFoldersStore } from "./pickle-folders-store.js";
import { SessionDirectory, type SessionTopology } from "./session-directory.js";
import { SessionRelay, type RelayClient, type RelayTiming } from "./session-relay.js";
import type { UpstreamConnector } from "./upstream-link.js";

/**
 * The Host's root path behaves like one agentd daemon, so anything that takes a daemon URL (the
 * gateway, the CLI connection file, picky-debug) can use the Host URL as is. The Host's own lifecycle
 * protocol lives on `HOST_CONTROL_PATH`.
 */
export const SESSION_ENDPOINT_PATH = "/";
export const HOST_CONTROL_PATH = "/host";
const HOST_STOPPING_CLOSE_CODE = 1001;

export interface SessionEndpointOptions {
  topology: SessionTopology;
  connector: UpstreamConnector;
  /** One table per Host process; a test may inject its own to pick the epoch. */
  directory?: SessionDirectory;
  /** Settles once the Host knows which daemons are running: before that, ownership is not known. */
  ready?: Promise<void>;
  /**
   * The Host's dock layout file. The endpoint serves the dock layout protocol to clients that register `dockLayout`
   * when it is given. The store must be loaded before the first connection is served: fold `store.ready` into `ready`.
   */
  dockLayoutStore?: DockLayoutStore;
  /** The Host's recent and pinned Pickle folders, served the same way to clients that register `pickleFolders`. */
  pickleFoldersStore?: PickleFoldersStore;
  timing?: Partial<RelayTiming>;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

export interface SessionConnection {
  /** One text frame from the client. */
  receive(text: string): void;
  /** The client's socket is gone. */
  closed(): void;
}

/**
 * The Host's client-facing session endpoint: every connection behaves like one agentd daemon, with
 * the sessions of all daemons behind it (docs/multi-platform-plan.md 6.3). It owns the one session
 * table of the Host process and one relay per connection.
 */
export class SessionEndpoint {
  readonly directory: SessionDirectory;
  readonly dockLayout?: DockLayoutService;
  readonly pickleFolders?: PickleFoldersService;
  private readonly relays = new Set<SessionRelay>();
  /** The Host knows which daemons are running (adoption is over, or there is nothing to adopt). */
  private adopted: boolean;
  private refusing = false;

  constructor(private readonly options: SessionEndpointOptions) {
    this.directory = options.directory ?? new SessionDirectory();
    if (options.pickleFoldersStore) {
      this.pickleFolders = new PickleFoldersService({ store: options.pickleFoldersStore, ...(options.log ? { log: options.log } : {}) });
    }
    if (options.dockLayoutStore) {
      this.dockLayout = new DockLayoutService({
        store: options.dockLayoutStore,
        directory: this.directory,
        topology: options.topology,
        ...(options.log ? { log: options.log } : {}),
      });
    }
    this.adopted = options.ready === undefined;
    if (options.ready) void options.ready.then(() => { this.adopted = true; }, () => { this.adopted = true; });
  }

  /**
   * Whether a new session connection is served. Before the primary is ready a connection would only
   * wait, and a client's own command timeout fires first; a daemon does not listen until it is
   * ready and its clients already retry a refused connection, so the Host refuses the same way.
   * It also refuses once shutdown has begun.
   */
  accepting(): boolean {
    return this.adopted && !this.refusing && this.options.topology.primaryPort() !== undefined;
  }

  /** Shutdown began: no new connection is served, and the ones open stay until `stop`. */
  refuseConnections(): void {
    this.refusing = true;
  }

  /** Accepts a client: it gets the daemon `hello` at once, and its relay opens once the Host is ready. */
  connect(client: RelayClient): SessionConnection {
    client.send(JSON.stringify({
      id: `event-${randomUUID()}`,
      protocolVersion: PROTOCOL_VERSION,
      timestamp: new Date().toISOString(),
      type: "hello",
      serverName: "picky-agentd",
      supportedProtocolVersions: [PROTOCOL_VERSION],
    }));
    let relay: SessionRelay | undefined;
    let closed = false;
    const early: string[] = [];
    const open = (): void => {
      if (closed) return;
      relay = this.createRelay(client);
      this.relays.add(relay);
      relay.start();
      for (const text of early.splice(0)) relay.handleClientMessage(text);
    };
    if (this.options.ready) void this.options.ready.then(open, open);
    else open();
    return {
      receive: (text) => {
        if (relay) relay.handleClientMessage(text);
        else early.push(text);
      },
      closed: () => {
        closed = true;
        if (!relay) return;
        relay.stop();
        this.relays.delete(relay);
      },
    };
  }

  /**
   * The supervisor or the child lifecycle changed: every relay matches its upstreams to it, then the held commands of
   * every connection are tried again in the order they reached the Host (a command from the phone that came first goes
   * out before the app's later one, whichever connection is older).
   */
  topologyChanged(): void {
    const relays = [...this.relays];
    for (const relay of relays) relay.syncUpstreams();
    const held = relays.flatMap((relay) => relay.takeHeld()).sort((a, b) => a.sequence - b.sequence);
    for (const item of held) item.resume();
    this.dockLayout?.reevaluate();
  }

  stop(): void {
    this.refusing = true;
    for (const relay of [...this.relays]) relay.close(HOST_STOPPING_CLOSE_CODE, "host-stopping");
    this.relays.clear();
  }

  private createRelay(client: RelayClient): SessionRelay {
    return new SessionRelay({
      client,
      directory: this.directory,
      topology: this.options.topology,
      connector: this.options.connector,
      ...(this.dockLayout ? { dockLayout: this.dockLayout } : {}),
      ...(this.pickleFolders ? { pickleFolders: this.pickleFolders } : {}),
      ...(this.options.timing ? { timing: this.options.timing } : {}),
      ...(this.options.log ? { log: this.options.log } : {}),
      hooks: {
        // A removal that came from a later re-bootstrap (or from another client's registration)
        // is in nobody's completion: every affected client reconnects and bootstraps again.
        onMembershipRemoved: (origin, source) => {
          for (const relay of [...this.relays]) {
            if (origin === "rebootstrap" || relay !== source) relay.closeForMembershipChange();
          }
        },
        // A deleted session left the table at the daemon's ack: the other connections drop it from their view and stay connected.
        onSessionDeleted: (source, sessionId) => {
          for (const relay of [...this.relays]) if (relay !== source) relay.notifySessionRemoved(sessionId);
        },
      },
    });
  }
}
