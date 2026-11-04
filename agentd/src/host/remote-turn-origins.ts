const TURN_STARTING_COMMANDS: ReadonlySet<string> = new Set([
  "followUp", "steer", "scheduleMessage", "sendScheduledMessageNow", "sendQueuedFollowUpNow", "editQueuedFollowUp",
]);

/**
 * Where each Picky session's current turn began: the phone or the Mac. A phone's request may not start Mac capture (AGENTS.md), and a
 * `picky meeting-record-start` run by a session whose turn the phone began is such a request. The daemon knows this for the main agent
 * (the app marks a phone's submit, `isMainTurnRemote`); for a Pickle only the Host sees the input, as the session endpoint relays it, so it
 * notes the origin of each turn-starting command here and the next one replaces it. A finished or deleted Pickle forgets it.
 *
 * A scheduled message starts a turn later with no client present. Its schedule lives in the owning daemon, not the Host, so the Host cannot
 * attach the origin to the entry; it marks the Pickle when the message is scheduled (`scheduleMessage` replaces the origin like any input)
 * and the mark stays until the next input from a client or the Pickle finishes. Known limit: a Mac input between scheduling and firing
 * clears a phone's mark although the scheduled text came from the phone, and a phone input after a Mac schedule marks it the other way.
 */
export class RemoteTurnOrigins {
  private readonly remote = new Set<string>();

  /** A client sent input that starts or queues a turn of the session; `remote` says whether that client is a phone's. */
  note(sessionId: string, remote: boolean): void {
    if (remote) this.remote.add(sessionId);
    else this.remote.delete(sessionId);
  }

  /**
   * A command a client sent. Input that starts or queues a turn of a Pickle (`followUp`, `steer`, and the same two through
   * `controlPickle`; scheduling a message, and sending or editing a queued or scheduled one) tells where that turn began; `remote` says
   * whether that client is a phone's. The main agent is the daemon's to tell.
   */
  noteInput(frame: Record<string, unknown>, remote: boolean): void {
    const startsTurn = TURN_STARTING_COMMANDS.has(frame.type as string) || (frame.type === "controlPickle" && (frame.pickleAction === "followUp" || frame.pickleAction === "steer"));
    if (startsTurn && typeof frame.sessionId === "string" && frame.sessionId !== "picky") this.note(frame.sessionId, remote);
  }

  /** What to add to a `cliIdentity` the daemon described: `remote: true` for a Pickle whose turn began on the phone. The daemon's own `remote` stays. */
  identityField(identity: Record<string, unknown>): { remote: true } | Record<string, never> {
    return identity.remote === true || (identity.kind === "pickle" && typeof identity.id === "string" && this.isRemote(identity.id)) ? { remote: true } : {};
  }

  isRemote(sessionId: string): boolean {
    return this.remote.has(sessionId);
  }

  forget(sessionId: string): void {
    this.remote.delete(sessionId);
  }
}
