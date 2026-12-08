/**
 * Coded reasons a Pickle cannot accept user input right now. The code reaches the
 * client in the protocol `error` event so the composer can say why a message did
 * not go out instead of silently dropping it.
 * - `runtimeRestarting`: the daemon is attaching a fresh runtime; retry shortly.
 * - `runtimeUnavailable`: no runtime can be attached; duplicating the Pickle continues it.
 * - `workingDirectoryMissing`: the Pickle's working folder is gone. The user can continue in
 *   another folder or recreate the folder empty (`recoverWorkingDirectory`).
 */
export type SessionInputErrorCode = "runtimeRestarting" | "runtimeUnavailable" | "workingDirectoryMissing";

export class SessionInputUnavailableError extends Error {
  constructor(readonly code: SessionInputErrorCode, message: string) {
    super(message);
    this.name = "SessionInputUnavailableError";
  }
}

/**
 * A runtime command reached the primary daemon for a Pickle whose runtime only ever lives in its own child daemon
 * (a session with a `sessions/<id>/` home, docs/multi-platform-plan.md step 2c-2b-2). The Host starts that child before
 * it delivers such a command, so this means the command skipped the Host. Nothing is attached or written.
 */
export class ChildSessionRuntimeRefused extends Error {
  readonly code = "session_runs_in_child";
  constructor(sessionId: string, action: string) {
    super(`Pickle ${sessionId} runs in its own child daemon, so the primary daemon does not run it (${action})`);
    this.name = "ChildSessionRuntimeRefused";
  }
}

/**
 * A stop of a tracked Pickle reached the primary, which holds the Pickle while no child runs it: nothing runs, so there is
 * nothing to stop. The app waits for an owner result when it stops a tracked Pickle and has no result to wait for here (the
 * owner it read has no runtime), so the primary ends the wait with this error at once instead of leaving it to time out.
 */
export class NothingToStopError extends Error {
  readonly code = "nothing_to_stop";
  constructor(sessionId: string) {
    super(`Nothing is running for Pickle ${sessionId}: its daemon has stopped, so there is nothing to stop`);
    this.name = "NothingToStopError";
  }
}

/**
 * An autocomplete query or apply that carried an older generation than the session's current one. Every rebind of the
 * Pi session (a `/new`, a session switch inside Pi) starts a new generation without telling the composer, so the code
 * lets the composer fetch the current capabilities and ask again instead of showing no suggestions.
 */
export class StaleAutocompleteGenerationError extends Error {
  readonly code = "stale_autocomplete_generation";
  constructor(sessionId: string, expected: number, received: number) {
    super(`Stale autocomplete generation for session ${sessionId}: expected ${expected}, received ${received}`);
    this.name = "StaleAutocompleteGenerationError";
  }
}

/** An answer to a question that died with the child daemon that asked it. The Pickle asks again when it continues. */
export class ExtensionUiQuestionExpired extends Error {
  readonly code = "extension_ui_expired";
  constructor() {
    super("This question expired when the Pickle's daemon stopped; send a message to continue and it asks again");
    this.name = "ExtensionUiQuestionExpired";
  }
}
