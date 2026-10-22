/**
 * A stand-in for the Host in tests of the primary: a socket that registers `pickleCreation`, receives the primary's
 * `pickleCreationRequested` events, and answers each with `completePickleCreation`. By default it creates the Pickle on the
 * supervisor the test already has, the way a child daemon would on its own supervisor, so a test can keep asserting on the
 * session that results. The real Host is covered by the Host's own tests.
 *
 * Such a session is held by the primary, as the 8 older flat Pickles are, which is not where a new Pickle lives: it lives in a child
 * the primary does not know. A test that uses this default therefore says nothing about asking the right daemon about a Pickle
 * (`picky pickle-create --wait` once passed here while it failed for every real Pickle). The CLI against a real Host and child is
 * in `host/pickle-creation-e2e.test.ts`.
 */
import { once } from "node:events";
import WebSocket from "ws";
import { PickyAgentSessionSchema, PROTOCOL_VERSION, type EventEnvelope, type PickyAgentSession } from "../protocol.js";
import type { SessionSupervisor } from "../session-supervisor.js";

export type CreationRequest = Extract<EventEnvelope, { type: "pickleCreationRequested" }>;

export interface CreationHost {
  socket: WebSocket;
  /** Every `pickleCreationRequested` received, in order. */
  requests: CreationRequest[];
  close(): Promise<void>;
}

export interface CreationHostOptions {
  url: string;
  /** Where the default answer creates the Pickle. */
  supervisor?: Pick<SessionSupervisor, "createEmptyPickleSession" | "createPickleFromHandoff">;
  /** Replaces the default answer. Throw to answer with an error. */
  answer?: (request: CreationRequest) => Promise<{ sessionId: string; title: string; cwd?: string; session?: PickyAgentSession }>;
  /** Do not register `pickleCreation` yet: the test calls `register` later. */
  deferRegistration?: boolean;
}

export async function attachCreationHost(options: CreationHostOptions): Promise<CreationHost & { register(): void }> {
  const socket = new WebSocket(options.url);
  const requests: CreationRequest[] = [];
  let counter = 0;
  const send = (body: Record<string, unknown>): void => {
    counter += 1;
    socket.send(JSON.stringify({ id: `creation-host-${counter}`, protocolVersion: PROTOCOL_VERSION, ...body }));
  };
  const defaultAnswer = async (request: CreationRequest): Promise<{ sessionId: string; title: string; cwd?: string; session?: PickyAgentSession }> => {
    const supervisor = options.supervisor;
    if (!supervisor) throw new Error("no supervisor to create the Pickle on");
    const session = request.empty
      ? await supervisor.createEmptyPickleSession(request.context, request.notifyMainOnCompletion, request.notifyMacOSOnCompletion)
      : await supervisor.createPickleFromHandoff(request.context, {
        title: request.title ?? "Pickle",
        instructions: request.instructions ?? "",
        ...(request.cwd ? { cwd: request.cwd } : {}),
        notifyMainOnCompletion: request.notifyMainOnCompletion,
        notifyMacOSOnCompletion: request.notifyMacOSOnCompletion,
      });
    return { sessionId: session.id, title: session.title, ...(session.cwd ? { cwd: session.cwd } : {}), session: PickyAgentSessionSchema.parse(session) };
  };
  socket.on("message", (data) => {
    const event = JSON.parse(data.toString()) as EventEnvelope;
    if (event.type !== "pickleCreationRequested") return;
    requests.push(event);
    void (options.answer ?? defaultAnswer)(event).then(
      (answer) => send({ type: "completePickleCreation", requestId: event.requestId, createdSessionId: answer.sessionId, title: answer.title, ...(answer.cwd ? { cwd: answer.cwd } : {}), ...(answer.session ? { session: answer.session } : {}) }),
      (error: unknown) => send({ type: "completePickleCreation", requestId: event.requestId, errorMessage: error instanceof Error ? error.message : String(error) }),
    );
  });
  await once(socket, "open");
  const register = (): void => send({ type: "registerAppCapabilities", capabilities: ["pickleCreation"], profile: "core" });
  if (!options.deferRegistration) register();
  return {
    socket,
    requests,
    register,
    close: async () => {
      if (socket.readyState === WebSocket.CLOSED) return;
      socket.close();
      await once(socket, "close");
    },
  };
}
