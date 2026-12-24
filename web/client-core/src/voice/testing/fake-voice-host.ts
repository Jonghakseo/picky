import type { HostCommand } from "../../host/host-client";
import type { VoiceHost } from "../voice-host";

/** The Host's side of a turn. By default everything is taken; what is held waits for `settle`. */
export class FakeVoiceHost implements VoiceHost {
  readonly sent: HostCommand[] = [];
  /** Refuses a command with this message. */
  refuse?: (command: HostCommand) => string | undefined;
  /** What a submission is answered with. */
  receipt = "";
  holds: (command: HostCommand) => boolean = () => false;
  readonly waiting: { readonly command: HostCommand; readonly settle: (error?: Error) => void }[] = [];
  private readonly refusals: ((message: string) => void)[] = [];

  async submit(command: HostCommand, refused: (message: string) => void): Promise<string> {
    this.refusals.push(refused);
    await this.ask(command);
    return this.receipt;
  }

  ask(command: HostCommand): Promise<void> {
    this.sent.push(command);
    const message = this.refuse?.(command);
    if (message !== undefined) return Promise.reject(new Error(message));
    if (!this.holds(command)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.waiting.push({ command, settle: (error) => (error ? reject(error) : resolve()) });
    });
  }

  tell(command: HostCommand): void {
    this.sent.push(command);
  }

  /** Answers the oldest held command of a type. */
  settle(type: string, error?: Error): void {
    const index = this.waiting.findIndex(({ command }) => command.type === type);
    if (index < 0) throw new Error(`no ${type} is waiting`);
    const [{ settle }] = this.waiting.splice(index, 1);
    settle(error);
  }

  /** The Host turns down the last request after it had left. */
  refuseLast(message: string): void {
    this.refusals.at(-1)?.(message);
  }

  sentOf(type: string): HostCommand[] {
    return this.sent.filter((command) => command.type === type);
  }
}
