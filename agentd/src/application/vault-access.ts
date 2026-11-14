import { HolderRequestBroker } from "./holder-request-broker.js";
import {
  VaultAgentErrorCodeSchema,
  VaultRequestError,
  VAULT_BROWSER_TIMED_OUT,
  VAULT_TASK_TITLE_MAX,
  type VaultAccess,
  type VaultAgentOperation,
  type VaultAgentResult,
  type VaultBeginInput,
  type VaultDecision,
  type VaultListedItem,
  type VaultOutcome,
  type VaultResolveCall,
  type VaultRoute,
} from "../domain/vault.js";

export const VAULT_UNAVAILABLE = "The Host that keeps the Vault is not connected";
const VAULT_TIMEOUT = "The Vault did not answer in time";
/**
 * `begin` can wait for a notice (up to 60 s), for the app to read the value (20 s), and for the request itself (60 s), so the daemon waits
 * longer than all three (docs/vault-implementation.md 7.2).
 */
const VAULT_REQUEST_TIMEOUT_MS = 150_000;
/**
 * A browser route is longer: a notice (60 s), the password (20 s), the first code (20 s), a wait for the next code (35 s), the second code
 * (20 s), and the engine's round trips between them (10.4). The Host bounds each step, so this is only the outer limit.
 */
export const VAULT_BROWSER_REQUEST_TIMEOUT_MS = 300_000;

/**
 * The daemon's side of the `vaultRequests` link: sends an agent's request to the holder (the Host's link) and settles it with the
 * holder's `completeVaultRequest`. Waits for the link while none is connected, at most `timeoutMs` in all. Never sent again when the
 * link drops: a request the Host already carried out must not run twice.
 */
export class VaultRequestHolder<Socket> {
  private readonly broker: HolderRequestBroker<Socket, VaultAgentResult>;

  constructor(
    findHolder: () => Socket | undefined,
    private readonly send: (holder: Socket, event: { type: "vaultRequested"; requestId: string; sessionId: string; operation: VaultAgentOperation }) => void,
  ) {
    this.broker = new HolderRequestBroker({ findHolder, idPrefix: "vault", label: "vault", unavailable: VAULT_UNAVAILABLE, timeout: VAULT_TIMEOUT });
  }

  request(sessionId: string, operation: VaultAgentOperation, timeoutMs = VAULT_REQUEST_TIMEOUT_MS): Promise<VaultAgentResult> {
    return this.broker.request(Date.now() + timeoutMs, (holder, requestId) => {
      this.send(holder, { type: "vaultRequested", requestId, sessionId, operation });
    });
  }

  complete(holder: Socket, command: { requestId: string; result?: VaultAgentResult; errorCode?: string; errorMessage?: string }): void {
    if (command.errorMessage || command.errorCode) {
      const code = VaultAgentErrorCodeSchema.safeParse(command.errorCode);
      this.broker.settle(holder, command.requestId, {
        error: new VaultRequestError(code.success ? code.data : "vaultRequestFailed", command.errorMessage ?? "The Vault refused the request."),
      });
      return;
    }
    this.broker.settle(holder, command.requestId, { result: command.result ?? {} });
  }

  holderRegistered(holder: Socket): void { this.broker.holderRegistered(holder); }
  holderLeft(holder: Socket): void { this.broker.holderLeft(holder); }
  stop(): void { this.broker.stop(); }
}

export interface DaemonVaultAccessDeps {
  /** Sends the operation to the Host over its link (`AgentdServer.vaultRequests`), waiting at most `timeoutMs` (its own default when absent). */
  request(sessionId: string, operation: VaultAgentOperation, timeoutMs?: number): Promise<VaultAgentResult>;
  /** The session's name for people: the main agent's display name or the Pickle's title. */
  sessionLabel(sessionId: string): string | undefined;
  /** Whether the main agent's turn in flight began from text that came in from outside (`SessionSupervisor.isMainTurnExternal`). Only asked for the main agent. */
  isExternalTurn(sessionId: string): boolean;
  /** The title of the main agent's Task these calls are made for (docs/vault-implementation.md 15). Absent for an agent's own tools. */
  task?(): string | undefined;
}

/**
 * The daemon's side of agents' Vault tools. The tool names the session it runs in, so the Host needs no proof of who asks: this object
 * adds the session's name and whether the turn began outside, which only this daemon knows. Anything but the Host's own answer
 * (a dropped link, a timeout) reaches the tool as `vaultUnavailable`.
 */
export class DaemonVaultAccess implements VaultAccess {
  constructor(private readonly deps: DaemonVaultAccessDeps) {}

  async list(sessionId: string): Promise<VaultListedItem[]> {
    return (await this.ask(sessionId, { op: "list" })).items ?? [];
  }

  async begin(sessionId: string, input: VaultBeginInput): Promise<VaultOutcome> {
    const label = this.deps.sessionLabel(sessionId);
    const task = this.deps.task?.()?.trim().slice(0, VAULT_TASK_TITLE_MAX);
    const call = { route: input.action.route, callId: input.action.callId };
    return this.outcome(await this.ask(sessionId, {
      op: "begin",
      requester: { ...(label ? { label } : {}), externalTurn: this.deps.isExternalTurn(sessionId), hasUI: input.hasUI, ...(task ? { task } : {}) },
      action: input.action,
    }, call));
  }

  async resolve(sessionId: string, ticketId: string, decision: VaultDecision, call?: VaultResolveCall): Promise<VaultOutcome> {
    return this.outcome(await this.ask(sessionId, { op: "resolve", ticketId, decision }, call));
  }

  async cancel(sessionId: string, callId: string): Promise<void> {
    await this.ask(sessionId, { op: "cancel", callId });
  }

  /**
   * A browser route waits longer than a request. When the daemon gives up on one, the Host is told to stop once (the answer is lost, but
   * a value not yet typed must not be), and the agent is told the page may already have been touched.
   */
  private async ask(sessionId: string, operation: VaultAgentOperation, call?: { route: VaultRoute; callId: string }): Promise<VaultAgentResult> {
    const browser = call !== undefined && (call.route === "browser" || call.route === "otpEnroll");
    try {
      return await this.deps.request(sessionId, operation, ...(browser ? [VAULT_BROWSER_REQUEST_TIMEOUT_MS] as const : []));
    } catch (error) {
      if (error instanceof VaultRequestError) throw error;
      const message = error instanceof Error ? error.message : VAULT_UNAVAILABLE;
      if (browser && message === VAULT_TIMEOUT) {
        void this.cancel(sessionId, call.callId).catch(() => undefined);
        throw new VaultRequestError("vaultUnavailable", VAULT_BROWSER_TIMED_OUT);
      }
      throw new VaultRequestError("vaultUnavailable", message);
    }
  }

  private outcome(result: VaultAgentResult): VaultOutcome {
    if (!result.outcome) throw new VaultRequestError("vaultRequestFailed", "The Vault answered without an outcome.");
    return result.outcome;
  }
}
