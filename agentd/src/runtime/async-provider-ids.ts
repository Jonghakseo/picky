/**
 * Providers in Picky's async-task capsule. `enhanced-bash` replaced `bash-async`, which earlier
 * releases bundled; its tools are `bash` (foreground, moved to the background at its timeout, or
 * `runInBackground`) and `bash_stop`. A persisted task that still names `bash-async` came from an
 * earlier runtime instance and is reconciled like any other previous-owner task.
 */
export const ASYNC_PROVIDER_IDS = ["enhanced-bash", "subagent"] as const;
export type AsyncProviderId = (typeof ASYNC_PROVIDER_IDS)[number];

/** Which capsule provider a registered tool or command name belongs to. */
export function asyncProviderForToolName(name: string): AsyncProviderId | undefined {
  if (name === "bash" || name === "bash_stop") return "enhanced-bash";
  if (name === "subagent" || name === "sub" || name === "sub:isolate") return "subagent";
  return undefined;
}
