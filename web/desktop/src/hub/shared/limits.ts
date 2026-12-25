/** The plan limits, for `host.shared`: one check for whatever shows them in the Hub. */
import { createLimitsLoader, type LimitsLoader } from "@ui/hub/limits/loader";
import type { LimitProviderId } from "@ui/hub/limits/rules";
import type { HubHost } from "../host";
import { refusalText } from "./accounts";

export function limits(host: HubHost): LimitsLoader {
  const onAccount = async (name: "accounts.switch" | "accounts.signIn", provider: LimitProviderId, accountId: string): Promise<string | undefined> => {
    const outcome = await host.source.command(name, { provider, accountId });
    return outcome.ok ? undefined : refusalText(outcome.error);
  };
  return createLimitsLoader({
    async read(force) {
      const outcome = await host.source.command("usage.limits", force ? { force } : {});
      if (outcome.ok) return { ok: true, snapshot: outcome.value };
      const { code, message } = outcome.error;
      // Only the daemon's own words are for the user.
      return code === "notConnected" || code === "noAnswer" ? { ok: false, isDisconnected: true } : { ok: false, ...(code === "limitsFailed" ? { message } : {}) };
    },
    switchAccount: (provider, accountId) => onAccount("accounts.switch", provider, accountId),
    signInAgain: (provider, accountId) => onAccount("accounts.signIn", provider, accountId),
  }, { storage: browserStorage() });
}

/** Undefined where the browser keeps nothing for the page: the choice then lasts as long as the window. */
function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
