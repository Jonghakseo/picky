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

/** As the Mac app waits (`PickyHostClient.Configuration`). Before it answers a release, the Host waits for the process to exit. */
const TIMEOUT_MS = { status: 5_000, stop: 5_000, list: 10_000, release: 20_000 } as const;

interface RequestOptions {
  timeoutMs: number;
  /** A Host that is leaving may close the connection before its answer is out: that answers the command too. */
  answeredByDrop?: boolean;
}

export class HostControl {
  constructor(private readonly supportDir: string, private readonly verify?: VerifyHost, private readonly maxWaitMs = Infinity) {}

  async status(): Promise<HostStatus> {
    return requireAnswer(await this.request({ type: "hostStatus" }, "hostStatusReport", { timeoutMs: TIMEOUT_MS.status }));
  }

  /** `runId` names the run that is meant, so a Host that restarted meanwhile is not stopped. */
  async stop(runId: string): Promise<void> {
    await this.request({ type: "stopHost", runId }, "hostStopping", { timeoutMs: TIMEOUT_MS.stop, answeredByDrop: true });
  }

  async retire(runId: string, when: "idle" | "now"): Promise<void> {
    await this.request({ type: "retireHost", runId, when }, "hostRetiring", { timeoutMs: TIMEOUT_MS.stop, answeredByDrop: when === "now" });
  }

  /** Ends the process of a Pickle, in the run the Host has now, and resolves when it is gone (P21-092). */
  async releasePickle(sessionId: string): Promise<void> {
    const { children } = requireAnswer(await this.request({ type: "listPickleDaemons" }, "pickleDaemonList", { timeoutMs: TIMEOUT_MS.list }));
    const child = children.find((candidate) => candidate.sessionId === sessionId);
    if (child) await this.request({ type: "releasePickleDaemon", sessionId, generation: child.generation }, "pickleDaemonReleased", { timeoutMs: TIMEOUT_MS.release });
  }

  /** Undefined for a command that was carried out without an answer this build can read. */
  private async request<T extends ControlEvent["type"]>(command: { type: string; [key: string]: unknown }, answer: T, { timeoutMs, answeredByDrop = false }: RequestOptions): Promise<Answer<T> | undefined> {
    const waitMs = Math.min(timeoutMs, this.maxWaitMs);
    const found = await findHostEndpoint(this.supportDir, this.verify);
    if (found.kind === "missing") throw new HostNotConnectedError();
    const { url, token } = found.endpoint;
    const socket = new WebSocket(new URL("/host", url), { headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: waitMs });
    const id = randomUUID();
    let sent = false;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<Answer<T> | undefined>((resolve, reject) => {
        const unanswered = (reason: "timeout" | "disconnected") =>
          reject(sent ? new HostNoAnswerError(`The Host did not answer ${command.type}.`, reason) : new HostNotConnectedError());
        timer = setTimeout(() => unanswered("timeout"), waitMs);
        const dropped = () => (sent && answeredByDrop ? resolve(undefined) : unanswered("disconnected"));
        socket.on("error", dropped);
        socket.on("close", dropped);
        socket.on("open", () => {
          sent = true;
          socket.send(JSON.stringify({ ...command, id, protocolVersion: PROTOCOL_VERSION }));
        });
        socket.on("message", (data) => {
          const event = readControlEvent(data.toString(), id);
          if (!event) return;
          if (event === "unknown") resolve(undefined);
          else if (event.type === answer) resolve(event as Answer<T>);
          else if (event.type === "error") reject(new HostCommandError(event.message, event.code));
        });
      });
    } finally {
      clearTimeout(timer);
      socket.terminate();
    }
  }
}

function requireAnswer<T>(answer: T | undefined): T {
  if (answer === undefined) throw new HostCommandError("The Host answered with something this build does not know.", "noReply");
  return answer;
}

/** The answer to the command `id`; "unknown" for one of a type a newer Host has. */
function readControlEvent(text: string, id: string): ControlEvent | "unknown" | undefined {
  try {
    const raw: unknown = JSON.parse(text);
    if ((raw as { commandId?: unknown } | null)?.commandId !== id) return undefined;
    const lifecycle = HostLifecycleEventSchema.safeParse(raw);
    if (lifecycle.success) return lifecycle.data;
    const other = HostEventEnvelopeSchema.safeParse(raw);
    return other.success && other.data.type !== "error" ? other.data : "unknown";
  } catch {
    return undefined;
  }
}
