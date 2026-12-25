/** One setting of the Host a page changes while it draws with it: what the user chose here shows at once, and what the Host has afterwards. */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { CommandFailure, SettingsState } from "../../../client-core/src/page/protocol";
import type { PageSource } from "./source";

export interface AppSetting<T> {
  /** Undefined until the settings are known. */
  readonly value: ReadonlySignal<T | undefined>;
  /** Takes the newest state of the `settings` topic. What comes from there is not saved again. */
  follow(settings: SettingsState | undefined): void;
  /** Saves it; every other window hears of it from the Host. */
  set(next: T): void;
}

export function appSetting<T>(source: PageSource, path: string[], read: (values: AppSettings) => T, onFailure: (failure: CommandFailure) => void): AppSetting<T> {
  const value = signal<T | undefined>(undefined);
  let saved: T | undefined;
  let saving = 0;
  return {
    value,
    follow: (settings) => {
      saved = settings?.app ? read(settings.app.values as AppSettings) : undefined;
      if (saving === 0) value.value = saved;
    },
    set: (next) => {
      if (value.value === undefined || next === value.value) return;
      value.value = next;
      saving += 1;
      void source.command("settings.change", { changes: [{ path, value: next }] }).then((outcome) => {
        saving -= 1;
        // The Host's own state came before this answer. What it refused goes back.
        if (saving === 0) value.value = saved;
        if (!outcome.ok) onFailure(outcome.error);
      });
    },
  };
}
