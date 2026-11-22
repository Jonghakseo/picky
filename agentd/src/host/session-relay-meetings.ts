import path from "node:path";
import { resolveClientProfile } from "../domain/client-profile.js";
import { PickyCliCallerContextSchema } from "../protocol-base.js";
import { MEETING_COMMAND_TYPES, MEETING_WORKER_CAPABILITY, MEETINGS_CAPABILITY, MeetingCommandSchema, type MeetingCommand } from "./meeting-protocol.js";
import { TEXT_IMPORT_EXTENSIONS } from "./meeting-folders.js";
import { MeetingError, type MeetingService, type MeetingsClient, type MeetingWorkerClient } from "./meeting-service.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

/** How long a `picky meeting-*` from inside a session waits for that session's daemon to vouch for the caller. */
const MEETING_CALLER_CHECK_MS = 10_000;

export interface RelayMeetingsPort {
  /** Sends a Host event to this relay's client. */
  send(body: Frame): void;
  sendError(commandId: string | undefined, code: string, message: string): void;
  /** Asks the daemon that holds `sessionId` and resolves with its answer (`SessionRelay.requestOwner`). */
  requestOwner(sessionId: string, body: Frame, timeoutMs: number): Promise<Frame>;
  /** The client registered as a phone's gateway connection (a registered core client): it may not start Mac capture. */
  isRemote(): boolean;
  /** The relay closed: nothing more goes to its client. */
  stopped(): boolean;
}

/**
 * One session connection's side of the Host's meetings (docs/meeting-mode-implementation.md). Any client may send the meeting commands
 * (the CLI connects once without registering) and is answered with `meetingCommandResult` and then the ack, alone. Registering `meetings`
 * subscribes the client to the snapshot; registering `meetingWorker` makes it the app's worker, which is sent the capture and
 * transcription work and may send the worker commands. Neither capability lists command types: the commands are not gated by
 * registration, only the worker commands by being the worker (the service checks that).
 */
export class RelayMeetings {
  readonly hostProtocols: readonly HostProtocol[];
  private readonly client: MeetingsClient;
  private readonly worker: MeetingWorkerClient;

  constructor(private readonly meetings: MeetingService, private readonly port: RelayMeetingsPort) {
    this.client = { sendMeetingsSnapshot: (snapshot) => port.send({ type: "meetingsSnapshot", ...snapshot }) };
    this.worker = { sendWorkerEvent: (event) => port.send(event) };
    this.hostProtocols = [
      {
        capability: MEETINGS_CAPABILITY,
        types: new Set<string>(),
        notRegisteredCode: "meetingsNotRegistered",
        schema: MeetingCommandSchema,
        served: true,
        attach: () => meetings.attach(this.client),
        detach: () => meetings.detach(this.client),
        handle: () => undefined,
      },
      {
        capability: MEETING_WORKER_CAPABILITY,
        types: new Set<string>(),
        notRegisteredCode: "meetingWorkerNotRegistered",
        schema: MeetingCommandSchema,
        served: true,
        // The app is the only worker. A phone's gateway connection (a core client) is refused the role, so it can never be sent the Mac's
        // capture work or answer it. `isRemote()` still reads the earlier registration while this one is being attached, hence the frame.
        attach: (registration) => {
          if (!isRemoteRegistration(registration)) meetings.attachWorker(this.worker);
        },
        detach: () => meetings.detachWorker(this.worker),
        handle: () => undefined,
      },
    ];
  }

  /** Takes a meeting command and answers it; returns false for any other frame. */
  handles(frame: Frame): boolean {
    if (!MEETING_COMMAND_TYPES.has(frame.type as string)) return false;
    void this.answer(frame);
    return true;
  }

  private async answer(frame: Frame): Promise<void> {
    const parsed = MeetingCommandSchema.safeParse(frame);
    if (!parsed.success) {
      this.port.sendError(typeof frame.id === "string" ? frame.id : undefined, "meetingInvalid", `${String(frame.type)} is not a valid command: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
      return;
    }
    const command = parsed.data;
    try {
      const callerRemote = await this.verifyCaller(command);
      const result = await this.meetings.handle(command, { remote: this.port.isRemote() || callerRemote, worker: this.worker });
      if (this.port.stopped()) return;
      this.port.send({ type: "meetingCommandResult", commandId: command.id, ...result });
      this.port.send({ type: "ack", commandId: command.id });
    } catch (error) {
      if (this.port.stopped()) return;
      if (error instanceof MeetingError) this.port.sendError(command.id, error.code, error.message);
      else this.port.sendError(command.id, "meetingWriteFailed", error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * A command that names a caller context (a main agent or a Pickle running `picky meeting-*`) is accepted only when the daemon that
   * owns that session vouches for it (`whoami`), as the mailbox's `addInboxItem` does. Returns whether that session's current turn began
   * on the phone: the main agent's daemon says so in its identity (`remote`), and for a Pickle the Host knows it from the input it
   * relayed (`RemoteTurnOrigins`). Such a caller may not start or resume Mac capture or import a text file, the same as a phone's own connection.
   */
  private async verifyCaller(command: MeetingCommand): Promise<boolean> {
    if (!callerChecked(command)) return false;
    const caller = PickyCliCallerContextSchema.optional().parse("callerContext" in command ? command.callerContext : undefined);
    if (!caller) return false;
    let reply: Frame;
    try {
      reply = await this.port.requestOwner(caller.sessionId, { type: "whoami", callerContext: caller }, MEETING_CALLER_CHECK_MS);
    } catch (error) {
      throw new MeetingError("meetingCallerRejected", `The caller could not be verified: ${error instanceof Error ? error.message : String(error)}`);
    }
    const identity = reply.identity !== null && typeof reply.identity === "object" ? (reply.identity as Frame) : undefined;
    if (reply.type !== "cliIdentity" || !identity || identity.id !== caller.sessionId) {
      throw new MeetingError("meetingCallerRejected", "The caller could not be verified.");
    }
    return identity.remote === true || this.meetings.remoteTurns.isRemote(caller.sessionId);
  }
}

/** Commands that capture or touch the Mac, which a caller from the phone's turn may not send. */
const CALLER_CHECKED_TYPES: ReadonlySet<MeetingCommand["type"]> = new Set([
  "startMeetingRecording", "resumeMeetingRecording", "handOffMeetingActions", "startVirtualMeeting", "continueVirtualMeeting",
]);

/**
 * Whether the command's caller is checked. Start and resume capture the Mac's audio, and so do starting or continuing a virtual meeting
 * and recording on its own later (turning it on); a hand-off makes Pickles; a text import reads a file on the Mac. Pause, stop, and
 * turning automatic recording off stay open to the phone.
 */
function callerChecked(command: MeetingCommand): boolean {
  if (CALLER_CHECKED_TYPES.has(command.type)) return true;
  if (command.type === "setMeetingAutoRecord") return command.on;
  return command.type === "importMeeting" && TEXT_IMPORT_EXTENSIONS.has(path.extname(command.path).slice(1).toLowerCase());
}

/**
 * The two capabilities are still the Host's own when it has no meetings (a `picky.db` that would not open): a client that lists them is
 * not turned away by a daemon, and its meeting commands are answered with `meetingsUnavailable` (`session-relay-unavailable.ts`).
 */
export function unservedMeetingProtocols(): readonly HostProtocol[] {
  return [MEETINGS_CAPABILITY, MEETING_WORKER_CAPABILITY].map((capability) => ({
    capability,
    types: new Set<string>(),
    notRegisteredCode: "meetingsNotRegistered",
    schema: MeetingCommandSchema,
    served: false,
    handle: () => undefined,
  }));
}

/**
 * Whether the connection that sent this registration is a phone's: the gateway registers as an explicit core client, which the Mac app
 * (desktop) and the CLI (which never registers) are not. Meetings refuse to start Mac capture for it (AGENTS.md: a phone request never
 * drives the Mac's screen).
 */
export function isRemoteRegistration(frame: Frame | undefined): boolean {
  if (!frame) return false;
  const capabilities = Array.isArray(frame.capabilities) ? (frame.capabilities as string[]) : [];
  const declaredProfile = frame.profile === "core" || frame.profile === "desktop" ? frame.profile : undefined;
  return resolveClientProfile({ ...(declaredProfile ? { declaredProfile } : {}), capabilities }) === "core";
}
