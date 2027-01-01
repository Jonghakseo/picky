import { redactSecrets } from "../domain/error-text.js";
import { failedProviderOf } from "../domain/failed-turn-presentation.js";
import { isAccountProviderId } from "../domain/provider-accounts.js";
import { logAgentd } from "../local-log.js";
import { PI_AUTH_PATH_ENV, readAccountInUse } from "./provider-account-store.js";
import type { RuntimeEvent } from "./types.js";

/**
 * Every failure leaves the runtime through here: credentials are taken out of its text before anything keeps it, the stored
 * sign-in that was in use is named (now, before the user can switch accounts), and the full text goes to the log. What the user
 * reads is decided later from these values (`domain/failed-turn-presentation.ts`).
 */
export function describeRuntimeFailure(event: RuntimeEvent, sessionId: string): RuntimeEvent {
  if (event.type !== "status" || (event.status !== "failed" && !event.compactionFailed)) return event;
  const summary = event.summary === undefined ? undefined : redactSecrets(event.summary);
  const provider = failedProviderOf(summary, event.failedProvider);
  const authPath = process.env[PI_AUTH_PATH_ENV];
  const account = authPath && provider && isAccountProviderId(provider) ? readAccountInUse(authPath, provider) : undefined;
  logAgentd("runtime failure", { sessionId, provider, compaction: event.compactionFailed, error: summary });
  return {
    ...event,
    ...(summary === undefined ? {} : { summary }),
    ...(provider ? { failedProvider: provider } : {}),
    ...(account ? { failedAccount: account } : {}),
  };
}
