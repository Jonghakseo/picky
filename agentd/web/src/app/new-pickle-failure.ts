/** The New Pickle sheet's line for a creation that failed, by what the gateway answered. */
import type { RemoteError } from "../../../src/remote/protocol";

export function newPickleFailureKey(error: Pick<RemoteError, "code" | "reason">): string {
  if (error.code === "macOffline") return "remote.mac.offline.title";
  // The Host could not make the new worktree (not a repository any more, git failed): the Mac shows the repository's state.
  if (error.reason === "pickleWorktreeFailed") return "remote.newPickle.worktreeFailed";
  return "remote.newPickle.failed";
}
