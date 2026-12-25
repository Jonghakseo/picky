/** The plan limits, for `host.shared`: one check for whatever shows them in the Hub. */
import { t } from "@ui/i18n";
import { createLimitsLoader, type LimitsLoader } from "@ui/hub/limits/loader";
import type { LimitProviderId } from "@ui/hub/limits/rules";
import type { HubHost } from "../host";
import { pendingCommand } from "../topics";

export function limits(host: HubHost): LimitsLoader {
  /** client-core has no account commands yet, and refuses these. */
  const onAccount = async (name: string, provider: LimitProviderId, accountId: string): Promise<string | undefined> => {
    const outcome = await pendingCommand<null>(host, name, { provider, accountId });
    if (outcome.ok) return undefined;
    const { code, message, uncertain } = outcome.error;
    if (uncertain) return t("desktop.action.uncertain");
    return code === "invalid" ? t("desktop.hub.actionPending") : code === "notConnected" ? t("desktop.hub.saveOffline") : t("desktop.action.failed", message);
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
