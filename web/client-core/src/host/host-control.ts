/**
 * The Host's lifecycle commands on `/host` (`agentd/src/host/lifecycle-protocol.ts`). Their shape is fixed across builds, so
 * they work with a Host the session connection refuses to talk to. They are rare, so each one opens its own socket: there is no
 * second connection to keep alive. `stop` and `retire` belong to the shell; no page command reaches them.
 */
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { HostLifecycleEventSchema, type HostLifecycleEvent, type HostStatus } from "@src/host/lifecycle-protocol";
import { HostEventEnvelopeSchema, type HostEventEnvelope } from "@src/host/protocol";
import { PROTOCOL_VERSION } from "@src/protocol-base";
import { findHostEndpoint, type VerifyHost } from "./connection-info";
import { HostCommandError, HostNoAnswerError, HostNotConnectedError } from "./errors";

type ControlEvent = HostLifecycleEvent | Exclude<HostEventEnvelope, { type: "error" }>;
type Answer<T extends ControlEvent["type"]> = Extract<ControlEvent, { type: T }>;

/** The Host waits for the process to exit first (P21-090). */
const RELEASE_TIMEOUT_MS = 20_000;

export class HostControl {
  constructor(private readonly supportDir: string, private readonly verify?: VerifyHost, private readonly timeoutMs = 10_000) {}

  async status(): Promise<HostStatus> {
    return await this.request({ type: "hostStatus" }, "hostStatusReport");
  }

  /** `runId` names the run that is meant, so a Host that restarted meanwhile is not stopped. */
  async stop(runId: string): Promise<void> {
    await this.request({ type: "stopHost", runId }, "hostStopping");
  }

  async retire(runId: string, when: "idle" | "now"): Promise<void> {
    await this.request({ type: "retireHost", runId, when }, "hostRetiring");
  }

  /** Ends the process of a Pickle, in the run the Host has now, and resolves when it is gone (P21-092). */
  async releasePickle(sessionId: string): Promise<void> {
    const { children } = await this.request({ type: "listPickleDaemons" }, "pickleDaemonList");
    const child = children.find((candidate) => candidate.sessionId === sessionId);
    if (child) await this.request({ type: "releasePickleDaemon", sessionId, generation: child.generation }, "pickleDaemonReleased", RELEASE_TIMEOUT_MS);
  }

  private async request<T extends ControlEvent["type"]>(command: { type: string; [key: string]: unknown }, answer: T, timeoutMs = this.timeoutMs): Promise<Answer<T>> {
    const found = await findHostEndpoint(this.supportDir, this.verify);
    if (found.kind === "missing") throw new HostNotConnectedError();
    const { url, token } = found.endpoint;
    const socket = new WebSocket(new URL("/host", url), { headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: this.timeoutMs });
    const id = randomUUID();
    let sent = false;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<Answer<T>>((resolve, reject) => {
        const unanswered = (reason: "timeout" | "disconnected") =>
          reject(sent ? new HostNoAnswerError(`The Host did not answer ${command.type}.`, reason) : new HostNotConnectedError());
        timer = setTimeout(() => unanswered("timeout"), timeoutMs);
        socket.on("error", () => unanswered("disconnected"));
        socket.on("close", () => unanswered("disconnected"));
        socket.on("open", () => {
          sent = true;
          socket.send(JSON.stringify({ ...command, id, protocolVersion: PROTOCOL_VERSION }));
        });
        socket.on("message", (data) => {
          const event = readControlEvent(data.toString());
          if (!event || !("commandId" in event) || event.commandId !== id) return;
          if (event.type === answer) resolve(event as Answer<T>);
          else if (event.type === "error") reject(new HostCommandError(event.message, event.code));
        });
      });
    } finally {
      clearTimeout(timer);
      socket.terminate();
    }
  }
}

function readControlEvent(text: string): ControlEvent | undefined {
  try {
    const raw: unknown = JSON.parse(text);
    const lifecycle = HostLifecycleEventSchema.safeParse(raw);
    if (lifecycle.success) return lifecycle.data;
    const other = HostEventEnvelopeSchema.safeParse(raw);
    return other.success && other.data.type !== "error" ? other.data : undefined;
  } catch {
    return undefined;
  }
}
