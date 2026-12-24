/** The command never left this process: nothing can have happened. */
export class HostNotConnectedError extends Error {
  constructor(message = "Picky's background process is not connected.") {
    super(message);
    this.name = "HostNotConnectedError";
  }
}

/** The Host, or the daemon behind it, answered the command with an error. */
export class HostCommandError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "HostCommandError";
  }
}

/** The command was sent and no answer will come. It may have been carried out, so nobody may send it again without asking. */
export class HostNoAnswerError extends Error {
  constructor(message: string, readonly reason: "timeout" | "disconnected") {
    super(message);
    this.name = "HostNoAnswerError";
  }
}
