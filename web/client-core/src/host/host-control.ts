/**
 * The Host's lifecycle commands on `/host` (`agentd/src/host/lifecycle-protocol.ts`). Their shape is fixed across builds, so
 * they work with a Host the session connection refuses to talk to. They are rare, so each one opens its own socket: there is no
 * second connection to keep alive. `stop` and `retire` belong to the shell; no page command reaches them.
 */
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { HostLifecycleEventSchema, type HostLifecycleEvent, type HostStatus } from "@src/host/lifecycle-protocol";
import { PROTOCOL_VERSION } from "@src/protocol-base";
import { findHostEndpoint, type VerifyHost } from "./connection-info";
import { HostCommandError, HostNoAnswerError, HostNotConnectedError } from "./errors";

type Answer<T extends HostLifecycleEvent["type"]> = Extract<HostLifecycleEvent, { type: T }>;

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

  private async request<T extends HostLifecycleEvent["type"]>(command: { type: string; [key: string]: unknown }, answer: T): Promise<Answer<T>> {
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
        timer = setTimeout(() => unanswered("timeout"), this.timeoutMs);
        socket.on("error", () => unanswered("disconnected"));
        socket.on("close", () => unanswered("disconnected"));
        socket.on("open", () => {
          sent = true;
          socket.send(JSON.stringify({ ...command, id, protocolVersion: PROTOCOL_VERSION }));
        });
        socket.on("message", (data) => {
          const event = readLifecycleEvent(data.toString());
          if (event?.commandId !== id) return;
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

function readLifecycleEvent(text: string): HostLifecycleEvent | undefined {
  try {
    const parsed = HostLifecycleEventSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
