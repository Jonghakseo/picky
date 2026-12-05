import { PickyCliIdentitySchema } from "../protocol-base.js";
import { readCallerSession } from "./caller-context.js";
import type { CliDeps } from "./cli-deps.js";

/**
 * A request that began on the phone must not change what the Mac shows. An outside caller (a terminal, a script) is not asked.
 * Inside a Picky session, a process with a binding (its own or one it inherited) asks the owning daemon whether the current turn
 * is remote, and is refused when it is or when the daemon cannot say. A process inside a session with no binding cannot ask, so
 * it is refused too. `notDone` says what did not happen, in lower case, such as "nothing was opened".
 */
export async function refuseRemoteCaller(deps: Pick<CliDeps, "env" | "send" | "fail">, notDone: string): Promise<void> {
  const caller = readCallerSession(deps.env);
  if (!caller.inside) return;
  const unconfirmed = `Could not confirm that this request began on the Mac, so ${notDone}`;
  const callerContext = caller.callerContext;
  if (!callerContext) {
    const where = caller.sessionId ? `this command runs inside Picky session ${caller.sessionId} and has no binding to ask with` : "this process has no Picky session binding to ask with";
    deps.fail(`${unconfirmed}: ${where}.`, 1);
  }
  let remote: boolean;
  try {
    const event = await deps.send({ type: "whoami", callerContext }, (candidate, commandId) => (candidate.type === "cliIdentity" && candidate.commandId === commandId ? candidate : null), { timeoutMs: 12_000 });
    remote = PickyCliIdentitySchema.parse(event.identity).remote === true;
  } catch (error) {
    deps.fail(`${unconfirmed}: ${(error as Error).message}`, 1);
  }
  if (remote) deps.fail(`This request began on the phone, so it does not change what the Mac shows. ${notDone[0]!.toUpperCase()}${notDone.slice(1)}.`, 1);
}
