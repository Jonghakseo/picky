/** The models Picky can run on, and what each Task level uses by itself (`PickyMainAgentConversationStore`), for `host.shared`. */
import { effect, signal, type ReadonlySignal } from "@preact/signals";
import { t } from "@ui/i18n";
import type { SettingsData } from "@ui/hub/settings/model/types";
import type { AutomaticTaskModels, CommandFailure } from "../../../../client-core/src/page/protocol";
import type { HubHost } from "../host";

export type ModelsState = SettingsData["models"] & {
  /** The daemon has answered once: before that an empty list says nothing about the user's accounts. */
  hasLoaded: boolean;
  error?: string;
};

export interface Models {
  readonly state: ReadonlySignal<ModelsState>;
  /** Asks now, or as soon as there is a connection. */
  refresh(): void;
}

const TIMEOUT_MS = 15_000;
const TIERS = ["fast", "balanced", "powerful"] as const;
const automaticOf = (models: AutomaticTaskModels): NonNullable<ModelsState["automatic"]> => Object.fromEntries(TIERS.map((tier) => [tier, { model: `${models[tier].provider}/${models[tier].model}`, thinking: models[tier].thinking }]));
const isOffline = ({ code, noAnswer }: CommandFailure): boolean => code === "notConnected" || noAnswer === "disconnected";

export function models({ source, isConnected }: HubHost): Models {
  const state = signal<ModelsState>({ options: [], isLoading: false, hasLoaded: false });
  let isWanted = false;
  let request = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const change = (part: Partial<ModelsState>): void => {
    clearTimeout(timer);
    const { error: _, ...held } = state.peek();
    state.value = { ...held, ...part };
  };
  const fail = (reason?: string): void => change({ isLoading: false, error: reason ?? t("onboarding.model.checkFailed") });
  /** Losing the connection says nothing about the accounts: no error, and what was answered stays. */
  const wait = (): void => {
    request += 1;
    change({ isLoading: !state.peek().hasLoaded });
  };

  const askModels = async (): Promise<void> => {
    const own = (request += 1);
    change({ isLoading: true });
    timer = setTimeout(() => { if (own === request) fail(); }, TIMEOUT_MS);
    const outcome = await source.command("main.models", {});
    // A late answer is still an answer.
    if (outcome.ok) change({ isLoading: false, hasLoaded: true, options: outcome.value.models.map(({ pattern, displayName, fastModeSupported }) => ({ pattern, name: displayName, ...(fastModeSupported === undefined ? {} : { supportsFastMode: fastModeSupported }) })) });
    else if (own === request && state.peek().isLoading) isOffline(outcome.error) ? wait() : fail(outcome.error.code === "noAnswer" ? undefined : outcome.error.message);
  };
  const askAutomatic = async (): Promise<void> => {
    const outcome = await source.command("main.taskModels", {});
    // Without a main model the daemon cannot say: the last word of it stays.
    if (outcome.ok && outcome.value.automatic) state.value = { ...state.peek(), automatic: automaticOf(outcome.value.automatic) };
  };
  const ask = (): void => {
    void askModels();
    void askAutomatic();
  };
  effect(() => {
    const isLive = isConnected.value;
    if (!isWanted) return;
    if (isLive) ask();
    else wait();
  });
  return {
    state,
    refresh() {
      isWanted = true;
      if (isConnected.peek()) ask();
      else wait();
    },
  };
}

/** An answered, empty list means that no account is connected: no request can run. */
export const hasNoUsableModel = ({ hasLoaded, options }: ModelsState): boolean => hasLoaded && options.length === 0;
