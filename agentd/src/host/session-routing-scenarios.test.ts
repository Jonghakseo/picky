/**
 * The Host runner for `contracts/session-routing/*.json` (format and mapping: that directory's
 * README, "Host runner"). The same files the Mac app's router passes today, played against the
 * Host's session endpoint with fake daemons and a fake client that folds what it receives with the
 * reference projection reducer. Only the daemons and the supervisor are fakes.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applySessionProjectionSnapshot, applySessionProjectionTransaction, materializeSessionProjection, type SessionProjectionState } from "../domain/session-projection-reducer.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { PickySessionProjectionMutation } from "../protocol.js";
import { FakeNetwork, FakeSupervisor, type FakeConnection, type FakeDaemon } from "./__tests__/session-testkit.js";
import { ChildLifecycle } from "./child-lifecycle.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint, type SessionConnection } from "./session-endpoint.js";
import type { RelayClient } from "./session-relay.js";

interface Step {
  do?: string;
  expect?: string;
  daemon?: string;
  session?: string;
  title?: string;
  status?: string;
  revision?: number;
  epoch?: string;
  sessions?: string[];
  includes?: string[];
  excludes?: string[];
  to?: string;
  spawnsChild?: boolean;
  cwd?: string;
}

interface Scenario {
  name: string;
  description: string;
  steps: Step[];
}

/** The Host starts a child before it delivers a follow-up for a child session whose child is not running; these three scenarios expect that. */
const RESPAWNING_SCENARIOS = [
  "released-child-respawns-on-follow-up",
  "exited-child-keeps-the-card-and-respawns-on-follow-up",
  "interrupted-child-pickle-gets-a-new-child-on-follow-up-after-restart",
];

/** The launch values the app sent with its latest spawn request. */
const LAUNCH = { piCodingAgentDir: "/tmp/pi-agent", archivedPickleAutoDelete: false };

const root = new URL("../../../contracts/session-routing/", import.meta.url);
const files = readdirSync(root).filter((name) => name.endsWith(".json")).sort();
const scenarios: Scenario[] = files.map((file) => JSON.parse(readFileSync(new URL(file, root), "utf8")) as Scenario);

const executedExpectations = new Map<string, number>();
const spawningRoutes = new Map<string, number>();

// MARK: Fake client

interface FoldedSession {
  state: SessionProjectionState;
  epoch: string;
  revision: number;
}

/** A client of the Host: folds what it receives, prunes on its own completion, recovers on a gap. */
class ScenarioClient implements RelayClient {
  readonly sessions = new Map<string, FoldedSession>();
  private connection?: SessionConnection;
  private registrationCount = 0;
  private registrationId?: string;
  private recoveryCount = 0;
  up = false;

  constructor(private readonly endpoint: () => SessionEndpoint) {}

  connect(): void {
    this.up = true;
    this.connection = this.endpoint().connect(this);
    this.registrationId = `registration-${(this.registrationCount += 1)}`;
    this.send({ id: this.registrationId, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" });
  }

  disconnect(): void {
    this.up = false;
    const connection = this.connection;
    this.connection = undefined;
    connection?.closed();
  }

  send(frame: object | string): void {
    // Frames to the Host are commands, frames from it arrive through `send` of RelayClient below.
    if (typeof frame === "string") {
      this.fold(frame);
      return;
    }
    this.connection?.receive(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...frame }));
  }

  /** RelayClient.send: a frame from the Host. */
  receive(text: string): void {
    this.fold(text);
  }

  close(code: number): void {
    this.disconnect();
    // The Host closes with 4000 so that this client bootstraps again.
    if (code === 4000) queueMicrotask(() => this.connect());
  }

  bufferedAmount(): number {
    return 0;
  }

  title(sessionId: string): string | undefined {
    const folded = this.sessions.get(sessionId);
    return folded ? materializeSessionProjection(folded.state)?.title : undefined;
  }

  private fold(text: string): void {
    const frame = JSON.parse(text) as Record<string, unknown>;
    switch (frame.type) {
      case "sessionProjectionSnapshot": {
        const sessionId = frame.sessionId as string;
        const revision = frame.revision as number;
        const state = applySessionProjectionSnapshot(undefined, {
          sessionId,
          revision,
          omittedFields: frame.omittedFields as string[],
          projection: frame.projection as Parameters<typeof applySessionProjectionSnapshot>[1]["projection"],
        });
        this.sessions.set(sessionId, { state, epoch: frame.epoch as string, revision });
        return;
      }
      case "sessionProjectionTransaction":
        this.foldTransaction(frame);
        return;
      case "sessionProjectionBootstrapComplete":
        if (frame.bootstrapId !== this.registrationId) return;
        // A partial completion is the Host saying its list may omit live sessions.
        if (frame.partial === true) return;
        for (const id of [...this.sessions.keys()]) if (!(frame.sessionIds as string[]).includes(id)) this.sessions.delete(id);
        return;
    }
  }

  private foldTransaction(frame: Record<string, unknown>): void {
    const sessionId = frame.sessionId as string;
    const known = this.sessions.get(sessionId);
    if (!known || known.epoch !== frame.epoch || known.revision !== frame.baseRevision) {
      const requestId = `recovery-${(this.recoveryCount += 1)}`;
      this.send({ id: requestId, type: "getSessionProjectionSnapshot", requestId, sessionId });
      return;
    }
    const state = applySessionProjectionTransaction(known.state, {
      sessionId,
      revision: frame.revision as number,
      mutations: frame.mutations as PickySessionProjectionMutation[],
    });
    if (state) this.sessions.set(sessionId, { state, epoch: known.epoch, revision: frame.revision as number });
  }
}

// MARK: Fake daemons

interface HeldSession {
  title: string;
  status: string;
  revision: number;
}

interface ConnectionState {
  registrationId?: string;
  completed: boolean;
  acked: boolean;
}

/** A daemon as the scenario names it: `primary`, or `child:<session>` (one process per spawn). */
class ScenarioDaemon {
  epoch: string;
  readonly sessions = new Map<string, HeldSession>();
  /** The sessions of its latest accepted `complete` step; before any, it holds what it sent snapshots for. */
  listed?: string[];
  readonly registrations: string[] = [];
  readonly retired: FakeDaemon[] = [];

  constructor(readonly name: string, public process: FakeDaemon) {
    this.epoch = `${name}-e1`;
  }

  held(): string[] {
    const ids = this.listed ?? [...this.sessions.keys()];
    return ids.filter((id) => this.sessions.has(id));
  }

  /** The newest open upstream on which the Host has registered. */
  current(connections: WeakMap<FakeConnection, ConnectionState>): FakeConnection | undefined {
    return this.process.open.filter((connection) => connections.get(connection)?.registrationId !== undefined).at(-1);
  }

  /** Every process this daemon has been, newest last. */
  allProcesses(): FakeDaemon[] {
    return [...this.retired, this.process];
  }
}

class Failure extends Error {}

// MARK: World

class World {
  readonly supervisor = new FakeSupervisor();
  /** The sessions with a child folder on disk: every `spawnChild` makes one, `seedChildPickle` makes one without a running child. */
  private readonly childHomes = new Set<string>();
  private lifecycle = this.makeLifecycle();
  readonly network = new FakeNetwork();
  private endpoint?: SessionEndpoint;
  private endpointCount = 0;
  readonly client = new ScenarioClient(() => this.endpointOrThrow());
  private readonly daemons = new Map<string, ScenarioDaemon>();
  private readonly connectionStates = new WeakMap<FakeConnection, ConnectionState>();
  /** The folder each `spawnChild` step gave its session: where a respawn must start it again. */
  private readonly cwds = new Map<string, string>();
  private nextPort = 1000;
  private commandCount = 0;
  private index = 0;
  private context = "";

  constructor(private readonly scenario: Scenario) {
    this.addDaemon("primary");
    this.supervisor.setPrimary(this.daemon("primary").process.port);
    this.supervisor.onChanged = () => this.endpoint?.topologyChanged();
    // A spawn the Host asks for makes the fake process of that child, which still holds the session it held before.
    this.supervisor.onSpawn = (request) => {
      const daemon = this.addDaemon(`child:${request.sessionId}`, { keepSessions: true });
      daemon.epoch = `${daemon.name}-e1`;
      return daemon.process.port;
    };
  }

  async run(): Promise<void> {
    for (const [index, step] of this.scenario.steps.entries()) {
      this.index = index;
      this.context = `${this.scenario.name} step ${index + 1} ${JSON.stringify(step)}`;
      if (step.do) await this.perform(step);
      else await this.expectation(step);
    }
  }

  // MARK: Setup

  private endpointOrThrow(): SessionEndpoint {
    if (!this.endpoint) throw new Failure(`${this.context}: no Host endpoint yet (the scenario has no \`start\`)`);
    return this.endpoint;
  }

  private newEndpoint(): void {
    this.endpointCount += 1;
    // A restarted Host starts with no memory of which children have reported their sessions.
    this.lifecycle = this.makeLifecycle();
    this.lifecycle.onChange(() => this.endpoint?.topologyChanged());
    this.endpoint = new SessionEndpoint({
      topology: this.lifecycle,
      connector: this.network.connector,
      directory: new SessionDirectory(`host-epoch-${this.endpointCount}`),
      timing: { backoff: { initialMs: 0, maxMs: 0 } },
    });
  }

  /** The real lifecycle, with the primary's lease commands answered at once: what a scenario checks is where a follow-up goes. */
  private makeLifecycle(): ChildLifecycle {
    const lifecycle = new ChildLifecycle(this.supervisor, {
      lease: { lend: async () => {}, giveBack: async () => {}, lentSessions: async () => [] },
      isChildSession: (sessionId) => this.childHomes.has(sessionId),
      readSession: async (sessionId) => ({ cwd: this.cwds.get(sessionId) }),
      returnRetryDelaysMs: [],
    });
    this.supervisor.onExited = (sessionId, generation) => lifecycle.noteChildExited({ sessionId, generation });
    return lifecycle;
  }

  private addDaemon(name: string, options: { keepSessions?: boolean } = {}): ScenarioDaemon {
    const process = this.network.addDaemon(this.nextPort++);
    const existing = this.daemons.get(name);
    const daemon = existing ?? new ScenarioDaemon(name, process);
    if (existing) {
      existing.retired.push(existing.process);
      existing.process = process;
      if (!options.keepSessions) {
        existing.sessions.clear();
        existing.listed = undefined;
      }
      existing.registrations.length = 0;
    }
    this.daemons.set(name, daemon);
    process.onReceive = (connection, frame) => this.daemonReceived(daemon, connection, frame);
    return daemon;
  }

  private daemon(name: string): ScenarioDaemon {
    const daemon = this.daemons.get(name);
    if (!daemon) throw new Failure(`${this.context}: no daemon \`${name}\` (a child exists only after \`spawnChild\`)`);
    return daemon;
  }

  // MARK: Daemon behaviour

  /** A daemon answers a registration itself unless the scenario drives its next frame. */
  private selfAnswers(daemon: ScenarioDaemon): boolean {
    const next = this.scenario.steps.slice(this.index + 1).find((step) => step.do !== undefined || step.expect === undefined);
    if (!next) return true;
    const drives = next.do === "snapshot" || next.do === "complete" || next.do === "completeStale";
    return !(drives && next.daemon === daemon.name);
  }

  private daemonReceived(daemon: ScenarioDaemon, connection: FakeConnection, frame: Record<string, unknown>): void {
    if (frame.type === "registerAppCapabilities") {
      const state: ConnectionState = this.connectionStates.get(connection) ?? { completed: false, acked: false };
      state.registrationId = frame.id as string;
      state.completed = false;
      state.acked = false;
      this.connectionStates.set(connection, state);
      daemon.registrations.push(frame.id as string);
      if (this.selfAnswers(daemon)) {
        for (const id of daemon.held()) connection.emit(this.snapshot(daemon, id));
        connection.emit(this.completion(daemon, frame.id as string, daemon.epoch, daemon.held()));
        state.completed = true;
        this.ack(connection, state);
      }
      return;
    }
    if (frame.type === "getSessionProjectionSnapshot" && daemon.held().includes(frame.sessionId as string)) {
      connection.emit(this.snapshot(daemon, frame.sessionId as string, frame.requestId as string));
    }
  }

  private ack(connection: FakeConnection, state: ConnectionState): void {
    if (state.acked || state.registrationId === undefined) return;
    state.acked = true;
    connection.emit({ type: "ack", commandId: state.registrationId });
  }

  private snapshot(daemon: ScenarioDaemon, sessionId: string, requestId?: string): Record<string, unknown> {
    const held = daemon.sessions.get(sessionId) as HeldSession;
    return {
      type: "sessionProjectionSnapshot",
      ...(requestId ? { requestId } : {}),
      sessionId,
      epoch: daemon.epoch,
      revision: held.revision,
      complete: true,
      omittedFields: [],
      projection: {
        id: sessionId,
        title: held.title,
        status: held.status,
        cwd: "/tmp/ws",
        createdAt: "2026-08-25T00:00:00.000Z",
        updatedAt: "2026-08-25T00:00:00.000Z",
      },
    };
  }

  private completion(daemon: ScenarioDaemon, bootstrapId: string, epoch: string, sessionIds: string[]): Record<string, unknown> {
    return { type: "sessionProjectionBootstrapComplete", epoch, bootstrapId, sessionIds };
  }

  // MARK: Steps

  private async perform(step: Step): Promise<void> {
    switch (step.do ?? "") {
      case "start":
        this.newEndpoint();
        this.client.connect();
        break;
      case "snapshot": this.snapshotStep(step); break;
      case "update": this.updateStep(step); break;
      case "complete": this.completeStep(step); break;
      case "completeStale": this.completeStaleStep(step); break;
      case "spawnChild": this.spawnChild(step); break;
      case "seedChildPickle": this.seedChildPickle(step); break;
      case "releaseChild":
      case "childExits": this.childGone(step.session as string); break;
      case "reconnect": this.reconnect(step.daemon as string); break;
      case "disconnect": this.dropUpstream(step.daemon as string); break;
      case "disconnectAll": this.client.disconnect(); break;
      case "restart": this.restart(step); break;
      default: throw new Failure(`${this.context}: unknown \`do\` value`);
    }
    await this.network.quiesce({ timers: true });
  }

  private emitOnCurrent(daemon: ScenarioDaemon, frame: Record<string, unknown>): void {
    // A daemon with no socket from the Host has nobody to send to.
    daemon.current(this.connectionStates)?.emit(frame);
  }

  private snapshotStep(step: Step): void {
    const daemon = this.daemon(step.daemon as string);
    const sessionId = step.session as string;
    daemon.sessions.set(sessionId, { title: step.title as string, status: step.status ?? "running", revision: step.revision ?? 1 });
    const frame = this.snapshot(daemon, sessionId);
    if (step.epoch) frame.epoch = step.epoch;
    this.emitOnCurrent(daemon, frame);
  }

  private updateStep(step: Step): void {
    const daemon = this.daemon(step.daemon as string);
    const sessionId = step.session as string;
    const held = daemon.sessions.get(sessionId);
    if (!held) throw new Failure(`${this.context}: update needs an earlier snapshot of ${sessionId} from ${daemon.name}`);
    const baseRevision = held.revision;
    held.title = step.title as string;
    held.revision = step.revision as number;
    this.emitOnCurrent(daemon, {
      type: "sessionProjectionTransaction",
      sessionId,
      epoch: daemon.epoch,
      baseRevision,
      revision: held.revision,
      mutations: [{ type: "metaPatch", patch: { title: held.title, updatedAt: "2026-08-25T00:00:01.000Z" } }],
    });
  }

  private completeStep(step: Step): void {
    const daemon = this.daemon(step.daemon as string);
    const connection = daemon.current(this.connectionStates);
    const state = connection ? this.connectionStates.get(connection) : undefined;
    if (!connection || !state?.registrationId) return;
    const sessions = step.sessions ?? [];
    // Accepted: the first completion of this registration at the daemon's own epoch.
    const accepted = !state.completed && step.epoch === undefined;
    connection.emit(this.completion(daemon, state.registrationId, step.epoch ?? daemon.epoch, sessions));
    if (accepted) daemon.listed = sessions;
    state.completed = true;
    this.ack(connection, state);
  }

  private completeStaleStep(step: Step): void {
    const daemon = this.daemon(step.daemon as string);
    const connection = daemon.current(this.connectionStates);
    if (!connection) return;
    // An earlier registration of the same daemon when there is one, otherwise an id it never issued.
    const staleId = daemon.registrations.length >= 2 ? (daemon.registrations[0] as string) : `stale-bootstrap-${daemon.name}`;
    connection.emit(this.completion(daemon, staleId, daemon.epoch, step.sessions ?? []));
  }

  /** The app spawns a child through the Host's `spawnPickleDaemon` command: it starts ready, and its session may be started again. */
  private spawnChild(step: Step): void {
    const sessionId = step.session as string;
    const name = `child:${sessionId}`;
    const daemon = this.addDaemon(name);
    daemon.epoch = `${name}-e1`;
    const cwd = step.cwd ?? `/tmp/${sessionId}`;
    this.cwds.set(sessionId, cwd);
    this.childHomes.add(sessionId);
    this.supervisor.startReady({ sessionId, cwd, launch: LAUNCH }, daemon.process.port);
  }

  /**
   * A child Pickle from an earlier app run: its folder and file are on disk and no child runs. The file holds the state the
   * last child left, which the child the Host starts for it reports.
   */
  private seedChildPickle(step: Step): void {
    const sessionId = step.session as string;
    const daemon = this.addDaemon(`child:${sessionId}`);
    daemon.epoch = `${daemon.name}-e1`;
    daemon.sessions.set(sessionId, { title: step.title as string, status: step.status ?? "running", revision: 1 });
    this.cwds.set(sessionId, step.cwd ?? `/tmp/${sessionId}`);
    this.childHomes.add(sessionId);
  }

  private childGone(sessionId: string): void {
    this.supervisor.exitChild(sessionId);
  }

  private reconnect(name: string): void {
    this.daemon(name);
    if (!this.client.up) {
      this.client.connect();
      return;
    }
    this.dropUpstream(name);
  }

  private dropUpstream(name: string): void {
    for (const connection of this.daemon(name).process.open) connection.drop();
  }

  private restart(step: Step): void {
    if (step.daemon !== "primary") throw new Failure(`${this.context}: only the primary can restart`);
    // The primary restarting restarts the Host: a new relay and table, a new Host epoch, live children adopted.
    this.endpoint?.stop();
    this.client.disconnect();
    this.daemon("primary").epoch = step.epoch as string;
    this.newEndpoint();
    this.client.connect();
  }

  // MARK: Expectations

  private async expectation(step: Step): Promise<void> {
    executedExpectations.set(this.scenario.name, (executedExpectations.get(this.scenario.name) ?? 0) + 1);
    const visible = [...this.client.sessions.keys()].sort();
    switch (step.expect ?? "") {
      case "visible": this.expectVisible(step, visible); break;
      case "title": {
        const observed = this.client.title(step.session as string);
        if (observed !== step.title) throw new Failure(`${this.context}: the client shows title ${JSON.stringify(observed)} for ${step.session}, expected ${JSON.stringify(step.title)}`);
        break;
      }
      case "route": await this.expectRoute(step); break;
      default: throw new Failure(`${this.context}: unknown \`expect\` value`);
    }
  }

  private expectVisible(step: Step, visible: string[]): void {
    if (step.sessions && JSON.stringify([...step.sessions].sort()) !== JSON.stringify(visible)) {
      throw new Failure(`${this.context}: the client shows [${visible}], expected exactly [${[...step.sessions].sort()}]`);
    }
    for (const id of step.includes ?? []) if (!visible.includes(id)) throw new Failure(`${this.context}: the client shows [${visible}], expected it to include ${id}`);
    for (const id of step.excludes ?? []) if (visible.includes(id)) throw new Failure(`${this.context}: the client shows [${visible}], expected it to exclude ${id}`);
  }

  /** Sends a follow-up for the session and checks that only the expected daemon's current process received it. */
  private async expectRoute(step: Step): Promise<void> {
    const commandId = `scenario-follow-up-${(this.commandCount += 1)}`;
    const spawnsBefore = this.supervisor.spawnRequests.length;
    this.client.send({ id: commandId, type: "followUp", sessionId: step.session, text: "scenario follow-up" });
    await this.network.quiesce({ timers: true });
    // `spawnsChild` is part of the route: the Host started exactly one child for the follow-up, in the folder the session had, and no step without it starts one.
    const spawned = this.supervisor.spawnRequests.slice(spawnsBefore);
    if (step.spawnsChild) {
      spawningRoutes.set(this.scenario.name, (spawningRoutes.get(this.scenario.name) ?? 0) + 1);
      const expected = [{ sessionId: step.session, cwd: this.cwds.get(step.session as string) }];
      if (JSON.stringify(spawned.map(({ sessionId, cwd }) => ({ sessionId, cwd }))) !== JSON.stringify(expected)) {
        throw new Failure(`${this.context}: the Host started [${JSON.stringify(spawned)}], expected exactly ${JSON.stringify(expected)}`);
      }
    } else if (spawned.length > 0) {
      throw new Failure(`${this.context}: the Host started a child ${JSON.stringify(spawned)} for a route that spawns none`);
    }
    const recipients: string[] = [];
    for (const daemon of this.daemons.values()) {
      for (const process of daemon.allProcesses()) {
        const received = process.connections.some((connection) => connection.frames.some((frame) => frame.id === commandId));
        if (!received) continue;
        recipients.push(process === daemon.process ? daemon.name : `${daemon.name} (an earlier process)`);
      }
    }
    if (JSON.stringify(recipients) !== JSON.stringify([step.to])) {
      throw new Failure(`${this.context}: the follow-up reached [${recipients}], expected only ${step.to}`);
    }
  }
}

describe("Host session routing scenarios", () => {
  it("finds the pinned scenarios and the three spawn-on-follow-up names", () => {
    expect(scenarios.length).toBeGreaterThanOrEqual(14);
    for (const name of RESPAWNING_SCENARIOS) {
      const scenario = scenarios.find((candidate) => candidate.name === name);
      expect(scenario, `scenario ${name} must still exist`).toBeDefined();
      expect(scenario?.steps.some((step) => step.expect === "route" && step.spawnsChild === true)).toBe(true);
    }
  });

  for (const scenario of scenarios) {
    it(scenario.name, async () => {
      await new World(scenario).run();
    });
  }

  it("ran every route expectation, including the three that start a child", () => {
    expect(new Set(spawningRoutes.keys())).toEqual(new Set(RESPAWNING_SCENARIOS));
    for (const scenario of scenarios) {
      const expectations = scenario.steps.filter((step) => step.expect !== undefined).length;
      expect(executedExpectations.get(scenario.name) ?? 0, scenario.name).toBe(expectations);
    }
  });
});
