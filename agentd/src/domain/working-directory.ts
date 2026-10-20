/**
 * Thrown by a runtime that refuses to resume a session because its stored working folder no
 * longer exists (Pi does the same). The session can continue only after the user recovers it.
 */
export class RuntimeWorkingDirectoryMissingError extends Error {
  constructor(readonly cwd: string) {
    super(`Working folder does not exist: ${cwd}`);
    this.name = "RuntimeWorkingDirectoryMissingError";
  }
}
