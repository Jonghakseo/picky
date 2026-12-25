/** How a turn sends to the Host. The Mac's client calls a message sent once it is on the socket and hears of a refusal later; so does this. */
import { HostCommandError, HostNoAnswerError, HostNotConnectedError } from "../host/errors";
import type { HostClient, HostCommand } from "../host/host-client";
import type { Log } from "../log";
import { errorMessage } from "../log";

export interface VoiceHost {
  /**
   * Resolves when the command left, with what there is to tell the user about that: nothing, for this Host. `refused` runs if the Host
   * turns it down later.
   */
  submit(command: HostCommand, refused: (message: string) => void): Promise<string>;
  /** Waits a second for a refusal and throws it. Silence is consent: a Pickle that is asleep takes longer to answer. */
  ask(command: HostCommand): Promise<void>;
  /** Nobody waits for it. */
  tell(command: HostCommand): void;
}

const REFUSAL_WAIT_MS = 1_000;

export class VoiceHostLink implements VoiceHost {
  constructor(private readonly host: Pick<HostClient, "send">, private readonly log: Log) {}

  async submit(command: HostCommand, refused: (message: string) => void): Promise<string> {
    let hasLeft = false;
    const answer = this.host.send(command).catch((error: unknown) => {
      if (!hasLeft) throw error;
      this.log("voice command refused", { type: command.type, error: errorMessage(error) });
      // A lost connection and a slow answer are not refusals; the connection's own events tell of them. One that waited for a connection
      // that never came did not leave after all.
      if (error instanceof HostCommandError || error instanceof HostNotConnectedError) refused(error.message);
    });
    // Without a connection the refusal is there at once.
    await Promise.race([answer, new Promise<void>((resolve) => { setImmediate(resolve); })]);
    hasLeft = true;
    return "";
  }

  async ask(command: HostCommand): Promise<void> {
    try {
      await this.host.send(command, { timeoutMs: REFUSAL_WAIT_MS });
    } catch (error) {
      if (!(error instanceof HostNoAnswerError && error.reason === "timeout")) throw error;
    }
  }

  tell(command: HostCommand): void {
    this.host.send(command).catch((error: unknown) => this.log("voice command failed", { type: command.type, error: errorMessage(error) }));
  }
}
