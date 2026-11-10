import { PickyCliCallerContextSchema } from "../protocol.js";
import type { PickyCliCallerContext } from "../domain/picky-cli-context.js";

/** Context is a runtime-issued hint; only the owning daemon can validate it. */
export function readCliCallerContext(env: NodeJS.ProcessEnv = process.env): PickyCliCallerContext {
  const raw = env.PICKY_CLI_CONTEXT;
  if (!raw || raw.length > 4_096) throw new Error("Caller identity is unavailable. Run this command from a Picky-hosted session.");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error("Caller context is invalid. Run this command again from the current Picky session."); }
  const result = PickyCliCallerContextSchema.safeParse(parsed);
  if (!result.success || !env.PI_SESSION_ID || result.data.piSessionId !== env.PI_SESSION_ID) {
    throw new Error("Caller context does not match the current Pi session. Inherited or replaced sessions cannot use --self.");
  }
  return result.data;
}

/** What `picky device` and `picky chrome` know about who is calling, for the name on the operated window. */
export interface DeviceCallerIdentity {
  /** A binding this shell was given for its own Pi session (main agent or Pickle bash). */
  callerContext?: PickyCliCallerContext;
  /**
   * The Picky session this process runs under without being that session's own shell: a subagent a Pickle started.
   * Read from an inherited binding issued to another Pi session, or from the Pickle child daemon's
   * `PICKY_AGENTD_SESSION_ID`, which every process it spawns inherits. A display hint only, never validated.
   */
  parentSessionId?: string;
}

/**
 * Device control uses the caller only to name the operated window, so a binding inherited from another Pi
 * session (a nested agent started from a Pickle's shell) names its parent instead of failing the command.
 */
export function readDeviceCallerIdentity(env: NodeJS.ProcessEnv = process.env): DeviceCallerIdentity {
  if (env.PICKY_CLI_CONTEXT) {
    try {
      return { callerContext: readCliCallerContext(env) };
    } catch {
      const inherited = inheritedSessionId(env.PICKY_CLI_CONTEXT);
      if (inherited) return { parentSessionId: inherited };
    }
  }
  const owner = env.PICKY_AGENTD_SESSION_ID?.trim();
  return owner && owner.length <= 256 ? { parentSessionId: owner } : {};
}

function inheritedSessionId(raw: string): string | undefined {
  if (raw.length > 4_096) return undefined;
  try {
    const parsed = PickyCliCallerContextSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.sessionId : undefined;
  } catch {
    return undefined;
  }
}

/** For commands that work with or without a Picky session: no variable means an external caller, a present one must be valid. */
export function readOptionalCliCallerContext(env: NodeJS.ProcessEnv = process.env): PickyCliCallerContext | undefined {
  return env.PICKY_CLI_CONTEXT ? readCliCallerContext(env) : undefined;
}
