/**
 * The Host runner for `contracts/session-routing/*.json`. The same files the Mac app's router passed, played by
 * `__tests__/routing-world.ts` against the Host's session endpoint with a fake client that folds what it receives with the
 * reference projection reducer. Only the daemons and the supervisor are fakes.
 */
import { describe, expect, it } from "vitest";
import { applySessionProjectionSnapshot, applySessionProjectionTransaction, materializeSessionProjection, type SessionProjectionState } from "../domain/session-projection-reducer.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { PickySessionProjectionMutation } from "../protocol.js";
import { executedExpectations, routingScenarios as scenarios, RoutingWorld, spawningRoutes, type RoutingClient } from "./__tests__/routing-world.js";
import type { SessionConnection, SessionEndpoint } from "./session-endpoint.js";

/** The Host starts a child before it delivers a follow-up for a child session whose child is not running; these three scenarios expect that. */
const RESPAWNING_SCENARIOS = [
  "released-child-respawns-on-follow-up",
  "exited-child-keeps-the-card-and-respawns-on-follow-up",
  "interrupted-child-pickle-gets-a-new-child-on-follow-up-after-restart",
];

// MARK: Fake client

interface FoldedSession {
  state: SessionProjectionState;
  epoch: string;
  revision: number;
}

/** A client of the Host: folds what it receives, prunes on its own completion, recovers on a gap. */
class ScenarioClient implements RoutingClient {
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
    this.command({ id: this.registrationId, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" });
  }

  disconnect(): void {
    this.up = false;
    const connection = this.connection;
    this.connection = undefined;
    connection?.closed();
  }

  command(frame: Record<string, unknown>): void {
    this.connection?.receive(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...frame }));
  }

  /** RelayClient.send: a frame from the Host. */
  send(text: string): void {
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

  sessionIds(): string[] {
    return [...this.sessions.keys()];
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
      this.command({ id: requestId, type: "getSessionProjectionSnapshot", requestId, sessionId });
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
      await new RoutingWorld(scenario, (endpoint) => new ScenarioClient(endpoint)).run();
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
