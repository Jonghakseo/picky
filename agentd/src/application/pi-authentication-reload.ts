import { logAgentd } from "../local-log.js";
import type { RuntimeSessionHandle } from "../runtime/types.js";

export interface PiAuthenticationReloadDeps {
  mainHandle(): RuntimeSessionHandle | undefined;
  pendingMainHandle(): Promise<RuntimeSessionHandle> | undefined;
  pickleHandles(): Iterable<RuntimeSessionHandle>;
  /** Pickle runtimes that are still starting, by session id. */
  pendingPickleHandles(): Iterable<[string, Promise<RuntimeSessionHandle>]>;
}

/**
 * Reloads Pi authentication on every runtime handle of this daemon: the main agent's, each Pickle's, and the ones still starting
 * (a start that fails is skipped, the reload does not wait on it forever). Every reload is attempted before a failure is reported.
 * Resolves to how many handles reloaded.
 */
export async function reloadPiAuthenticationOnHandles(deps: PiAuthenticationReloadDeps): Promise<number> {
  const handles = new Set<RuntimeSessionHandle>();
  const mainHandle = deps.mainHandle();
  if (mainHandle) handles.add(mainHandle);
  const pendingMain = deps.pendingMainHandle();
  if (pendingMain) {
    try {
      handles.add(await pendingMain);
    } catch (error) {
      logAgentd("pending main authentication reload skipped", { error: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const handle of deps.pickleHandles()) handles.add(handle);
  for (const [sessionId, pendingHandle] of [...deps.pendingPickleHandles()]) {
    try {
      handles.add(await pendingHandle);
    } catch (error) {
      logAgentd("pending pickle authentication reload skipped", { sessionId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  let reloaded = 0;
  const failures: string[] = [];
  for (const handle of handles) {
    if (!handle.reloadAuthentication) continue;
    try {
      await handle.reloadAuthentication();
      reloaded += 1;
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  logAgentd("pi authentication reloaded", { handles: reloaded, failures: failures.length });
  if (failures.length > 0) {
    throw new Error(`Failed to reload Pi authentication on ${failures.length} runtime handle(s): ${failures.join("; ")}`);
  }
  return reloaded;
}
