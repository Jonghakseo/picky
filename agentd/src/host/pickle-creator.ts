import { randomUUID } from "node:crypto";
import type { PickleCreationRequest, PickleCreationResult } from "../application/pickle-completion-bridge.js";
import type { LogField } from "../local-log.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { PickyAgentSession } from "../protocol.js";
import { childDaemonId, type SessionTopology } from "./session-directory.js";
import { UpstreamLink, type UpstreamConnector } from "./upstream-link.js";

/** The child's answer to the creation command. */
const DEFAULT_COMMAND_TIMEOUT_MS = 20_000;
/** Clients are given this long to see the new session before the answer goes back anyway (the session exists either way). */
const DEFAULT_PROJECTION_WAIT_MS = 5_000;

/** What the creator needs from the child lifecycle: the start of a child for a new session, and the facts that follow. */
export interface CreationLifecycle {
  createForHost(sessionId: string, cwd: string | undefined): Promise<{ generation: number; port: number }>;
  noteCreated(sessionId: string, generation: number): void;
  noteCreationFailed(sessionId: string): void;
}

export interface PickleCreatorOptions {
  lifecycle: CreationLifecycle;
  topology: Pick<SessionTopology, "childFor">;
  connector: UpstreamConnector;
  /** Resolves once every connection that keeps a projection view has been sent a frame for the session, or after the bound. */
  awaitProjected: (sessionId: string, timeoutMs: number) => Promise<void>;
  /** The dock: where a Pickle that names a group is placed, before its child exists, and what undoes that when the creation fails. */
  dock?: { place(sessionId: string, groupName: string): Promise<void>; cancel(sessionId: string): void };
  /** The recent and frequent Pickle folders: a created Pickle's folder is recorded there, as a client records the Pickles it creates. */
  folders?: { recordStart(cwd: string): void };
  mintSessionId?: () => string;
  commandTimeoutMs?: number;
  projectionWaitMs?: number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

type CreationCommandRequest = PickleCreationRequest & { notifyMainOnCompletion: boolean; notifyMacOSOnCompletion: boolean };

/**
 * Creates the Pickles the primary asks the Host for (docs/multi-platform-plan.md 6.7, step 2f). It mints the session id, has the
 * child lifecycle start the session's child (the same path a creation command from a client takes), sends that child the same
 * creation command a client would on its own connection, and answers once the child has created the session and every client that
 * keeps a projection view has been sent its first frame. That order is the one the app kept when it created Pickles itself: a group
 * broadcast or bridge request the primary sends after the answer never reaches a client before the session does.
 */
export class PickleCreator {
  constructor(private readonly options: PickleCreatorOptions) {}

  async create(request: CreationCommandRequest): Promise<PickleCreationResult> {
    const sessionId = (this.options.mintSessionId ?? (() => `session-${randomUUID()}`))();
    const commandId = `host-create-${randomUUID()}`;
    // Before a child exists: a request that cannot become a command starts nothing.
    const text = JSON.stringify(this.command(commandId, sessionId, request));
    // The layout has the Pickle in its group, and every client its snapshot, before the child can report a first frame.
    await this.placeInDock(sessionId, request);
    const started = await this.startChild(sessionId, request);
    let session: PickyAgentSession | undefined;
    try {
      session = await this.sendCreation(sessionId, started.generation, commandId, text);
    } catch (error) {
      // A child that never had the session is stopped, and the primary removes the home it may have made.
      this.options.lifecycle.noteCreationFailed(sessionId);
      if (request.group) this.options.dock?.cancel(sessionId);
      this.options.log?.("pickle creation failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    this.options.lifecycle.noteCreated(sessionId, started.generation);
    const cwd = session?.cwd ?? request.cwd;
    if (cwd) this.options.folders?.recordStart(cwd);
    await this.options.awaitProjected(sessionId, this.options.projectionWaitMs ?? DEFAULT_PROJECTION_WAIT_MS);
    return {
      sessionId,
      title: session?.title ?? request.title ?? sessionId,
      ...(cwd ? { cwd } : {}),
      ...(session ? { session } : {}),
    };
  }

  private async placeInDock(sessionId: string, request: CreationCommandRequest): Promise<void> {
    if (request.group) await this.options.dock?.place(sessionId, request.group);
  }

  /** Starts the session's child; a start that fails takes the Pickle back out of its group. */
  private async startChild(sessionId: string, request: CreationCommandRequest): Promise<{ generation: number; port: number }> {
    try {
      return await this.options.lifecycle.createForHost(sessionId, request.cwd);
    } catch (error) {
      if (request.group) this.options.dock?.cancel(sessionId);
      throw error;
    }
  }

  /** The command a client would send the child: it names the session, which a child accepts only for its own. */
  private command(id: string, sessionId: string, request: CreationCommandRequest): Record<string, unknown> {
    const base = { id, protocolVersion: PROTOCOL_VERSION, sessionId, context: request.context, notifyMainOnCompletion: request.notifyMainOnCompletion, notifyMacOSOnCompletion: request.notifyMacOSOnCompletion };
    if (request.empty) return { ...base, type: "createEmptyPickleSession" };
    if (!request.title || !request.instructions) throw new Error("The Pickle creation request has no title or instructions.");
    return { ...base, type: "createPickleFromHandoff", title: request.title, instructions: request.instructions, ...(request.cwd ? { cwd: request.cwd } : {}) };
  }

  /** Sends the creation command on the Host's own connection to the child and waits for the child's answer. Resolves with the session it reported, if it reported one. */
  private sendCreation(sessionId: string, generation: number, commandId: string, text: string): Promise<PickyAgentSession | undefined> {
    return new Promise<PickyAgentSession | undefined>((resolve, reject) => {
      let reported: PickyAgentSession | undefined;
      let settled = false;
      const finish = (outcome: { error: Error } | { session: PickyAgentSession | undefined }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        link.stop();
        if ("error" in outcome) reject(outcome.error);
        else resolve(outcome.session);
      };
      const link: UpstreamLink = new UpstreamLink({
        daemon: childDaemonId(sessionId, generation),
        connector: this.options.connector,
        // The child that was started for this creation; once it is gone there is nothing to reconnect to.
        resolvePort: () => {
          const child = this.options.topology.childFor(sessionId);
          return child?.generation === generation ? child.port : undefined;
        },
        onReady: () => {},
        onMessage: (frameText) => {
          let frame: { type?: unknown; commandId?: unknown; message?: unknown; session?: unknown };
          try {
            frame = JSON.parse(frameText) as typeof frame;
          } catch {
            return;
          }
          if (frame.commandId !== commandId) return;
          if (frame.type === "pickleSessionUpdated") reported = frame.session as PickyAgentSession;
          else if (frame.type === "ack") finish({ session: reported });
          else if (frame.type === "error") finish({ error: new Error(typeof frame.message === "string" && frame.message ? frame.message : "The Pickle's daemon rejected the creation") });
        },
        onDown: () => finish({ error: new Error("The Pickle's daemon closed the connection before it created the session.") }),
      });
      const timer = setTimeout(() => finish({ error: new Error("The Pickle's daemon did not create the session in time.") }), this.options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS);
      timer.unref?.();
      // Frames sent before `hello` wait for it.
      link.start();
      link.send(text);
    });
  }
}
