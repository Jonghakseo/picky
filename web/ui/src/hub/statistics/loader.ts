/**
 * The statistics between the Host and the pages (`PickyHubStatisticsStore`). The hosting page makes one for the window's life;
 * the dashboard and the statistics page draw the same snapshot under the same filter. `request` sends one command and resolves
 * with its answer.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import { t } from "../../i18n";
import { DEFAULT_FILTER, readSnapshot, type StatisticsFilter, type StatisticsSnapshot } from "./snapshot";

export type StatisticsCommand = { type: "getHubStatistics" | "resetHubStatistics" } | { type: "configureHubStatistics"; classificationEnabled: boolean };
export type StatisticsAnswer = { ok: true; snapshot: StatisticsSnapshot } | { ok: false; message?: string };
/** The connection ended before the answer. */
export class ConnectionLost extends Error {}

export type StatisticsLoad = { kind: "idle" | "loading" } | { kind: "failed"; message: string } | { kind: "loaded"; snapshot: StatisticsSnapshot };
export interface LoaderState {
  load: StatisticsLoad;
  filter: StatisticsFilter;
  lastRefreshedAt?: number;
  /** `refresh` gives way to the other two; they hold the snapshot until they are answered. */
  running?: "refresh" | "reset" | "consent";
  /** Why the consent was not saved. The switch hides until a snapshot says what is stored. */
  consentError?: string;
}

const FRESH_MS = 30_000;
const TIMEOUT_MS = 30_000;

export interface StatisticsLoader {
  state: ReadonlySignal<LoaderState>;
  setFilter(filter: StatisticsFilter): void;
  /** A surface came into view, or its 30 seconds are over. */
  refreshIfNeeded(): void;
  refresh(): Promise<void>;
  resetClassifications(): Promise<void>;
  setClassification(isOn: boolean): Promise<void>;
}

export function createStatisticsLoader(request: (command: StatisticsCommand) => Promise<StatisticsAnswer>, now: () => number = Date.now): StatisticsLoader {
  const state = signal<LoaderState>({ load: { kind: "idle" }, filter: DEFAULT_FILTER });
  const change = (part: Partial<LoaderState>): void => { state.value = { ...state.peek(), ...part }; };
  let newest = 0;

  async function answer(command: StatisticsCommand): Promise<StatisticsLoad> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<StatisticsAnswer>((resolve) => { timer = setTimeout(() => resolve({ ok: false, message: t("hub.stats.error.timedOut") }), TIMEOUT_MS); });
    try {
      const result = await Promise.race([request(command), late]);
      return result.ok ? { kind: "loaded", snapshot: readSnapshot(result.snapshot) } : { kind: "failed", message: result.message ?? t("hub.stats.error.generic") };
    } catch (error) {
      return { kind: "failed", message: error instanceof ConnectionLost ? t("hub.stats.error.disconnected") : t("hub.stats.error.generic") };
    } finally {
      clearTimeout(timer);
    }
  }
  /** Only the newest command's answer is shown. */
  async function run(running: NonNullable<LoaderState["running"]>, command: StatisticsCommand): Promise<StatisticsLoad | undefined> {
    const id = (newest += 1);
    const { load, consentError, ...rest } = state.peek();
    state.value = { ...rest, ...(running === "refresh" && consentError ? { consentError } : {}), running, load: load.kind === "loaded" || running !== "refresh" ? load : { kind: "loading" } };
    const next = await answer(command);
    if (id !== newest) return undefined;
    const { running: _, ...settled } = state.peek();
    state.value = { ...settled, load: next, ...(next.kind === "loaded" ? { lastRefreshedAt: now() } : {}) };
    return next;
  }
  const isHeld = (): boolean => ["reset", "consent"].includes(state.peek().running ?? "");
  const loader: StatisticsLoader = {
    state,
    setFilter: (filter) => change({ filter }),
    refreshIfNeeded() {
      const { load, lastRefreshedAt = -Infinity, running } = state.peek();
      if (!running && (load.kind !== "loaded" || now() - lastRefreshedAt >= FRESH_MS)) void loader.refresh();
    },
    async refresh() { if (!isHeld()) await run("refresh", { type: "getHubStatistics" }); },
    async resetClassifications() { if (!isHeld()) await run("reset", { type: "resetHubStatistics" }); },
    async setClassification(isOn) {
      if (isHeld()) return;
      // An answer that got lost may follow a change that was made, so a failure claims neither on nor off.
      const next = await run("consent", { type: "configureHubStatistics", classificationEnabled: isOn });
      if (next?.kind === "failed") change({ consentError: next.message });
    },
  };
  return loader;
}
