/** The plug-in that sends timed messages: whether it is there, and its installation from the composer. */
import { signal, type ReadonlySignal, type Signal } from "@preact/signals";
import type { PluginsState } from "../../../../client-core/src/page/protocol-plugins";
import type { PageSource } from "../../page/source";

const PLUGIN = "delayed-action";

export interface TimingPlugin {
  /** Undefined until the Host said: nothing is refused before. */
  isInstalled: ReadonlySignal<boolean | undefined>;
  state: ReadonlySignal<{ isRunning: boolean; failure?: string }>;
  run(): void;
  /** The menu is open and says itself what went wrong. */
  isWatched: Signal<boolean>;
  /** Follows what is installed; the first call only. */
  watch(): void;
  dispose(): void;
}

export function timingPlugin(source: PageSource): TimingPlugin {
  const isInstalled = signal<boolean | undefined>(undefined);
  const state = signal<{ isRunning: boolean; failure?: string }>({ isRunning: false });
  let plugins: PluginsState | undefined;
  let stop: (() => void) | undefined;
  return {
    isInstalled, state, isWatched: signal(false),
    watch: () => {
      stop ??= source.subscribe("plugins", (next) => {
        plugins = next;
        const held = next.states?.plugins.find(({ id }) => id === PLUGIN);
        isInstalled.value = held?.isInstalled;
      });
    },
    run: () => {
      const npm = plugins?.catalog?.plugins.find(({ id }) => id === PLUGIN)?.source;
      if (state.peek().isRunning || npm === undefined) return;
      state.value = { isRunning: true };
      void source.command("plugins.runPackage", { operation: "install", source: npm }).then((outcome) => {
        const failure = !outcome.ok ? outcome.error.message : outcome.value.ok ? undefined : outcome.value.message;
        state.value = { isRunning: false, ...(failure === undefined ? {} : { failure }) };
      });
    },
    dispose: () => stop?.(),
  };
}
