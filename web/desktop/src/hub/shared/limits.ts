/** The plan limits, for `host.shared`: one check for whatever shows them in the Hub. */
import { effect } from "@preact/signals";
import { createLimitsLoader, type LimitsLoader } from "@ui/hub/limits/loader";
import type { LimitProviderId } from "@ui/hub/limits/rules";
import type { HubHost } from "../host";
import { topicSignal } from "../../page/source";
import { refusalText } from "./accounts";

/**
 * Where client-core keeps the view, for every window of Picky and after a restart, as `topic display/usageLimits`. A page's own storage would
 * not do: it is kept by port, and client-core serves its pages from another one at every start.
 */
const KEPT_AS = "usageLimits";
const MODE = "mode";

export function limits(host: HubHost): LimitsLoader {
  const onAccount = async (name: "accounts.switch" | "accounts.signIn", provider: LimitProviderId, accountId: string): Promise<string | undefined> => {
    const outcome = await host.source.command(name, { provider, accountId });
    return outcome.ok ? undefined : refusalText(outcome.error);
  };
  const { value: kept } = topicSignal(host.source, `display/${KEPT_AS}`);
  const loader = createLimitsLoader({
    async read(force) {
      const outcome = await host.source.command("usage.limits", force ? { force } : {});
      if (outcome.ok) return { ok: true, snapshot: outcome.value };
      const { code, message } = outcome.error;
      // Only the daemon's own words are for the user.
      return code === "notConnected" || code === "noAnswer" ? { ok: false, isDisconnected: true } : { ok: false, ...(code === "limitsFailed" ? { message } : {}) };
    },
    switchAccount: (provider, accountId) => onAccount("accounts.switch", provider, accountId),
    signInAgain: (provider, accountId) => onAccount("accounts.signIn", provider, accountId),
  });
  // Another window may have chosen the other view.
  effect(() => { const mode = kept.value?.values[MODE]; if (mode === "used" || mode === "remaining") loader.setMode(mode); });
  return {
    ...loader,
    setMode(mode) {
      loader.setMode(mode);
      void host.source.command("display.set", { display: KEPT_AS, key: MODE, value: mode });
    },
  };
}
