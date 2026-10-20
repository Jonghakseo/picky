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
