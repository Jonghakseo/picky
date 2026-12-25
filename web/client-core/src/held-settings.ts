/**
 * Changes of the settings made while the Host is away (`PickyCoreSettingsMirror`): they show at once, and are sent when it is back. In memory
 * only, so a change made while it is away is lost when Picky quits before that. One that the Host then refuses is told (`SettingsState.refused`).
 */
import type { SettingChange } from "./page/protocol";

export type SettingsOwner = "core" | "app";
type Values = Record<string, unknown>;

const keyOf = ({ path }: SettingChange): string => JSON.stringify(path);
const startsWith = (path: readonly string[], start: readonly string[]): boolean => start.every((step, index) => path[index] === step);

/** `values` with a change in it. What is not on the way to it is the same object as before. */
function withChange(values: Values, change: SettingChange, [step, ...rest]: readonly string[] = change.path): Values {
  if (step === undefined) return values;
  if (rest.length > 0) return { ...values, [step]: withChange((values[step] ?? {}) as Values, change, rest) };
  if ("value" in change) return { ...values, [step]: change.value };
  const { [step]: _, ...others } = values;
  return others;
}

export class HeldSettings {
  private readonly held: Record<SettingsOwner, Map<string, SettingChange>> = { core: new Map(), app: new Map() };

  /** The newest change of a setting wins, also over parts of it that were changed before. */
  hold(owner: SettingsOwner, changes: readonly SettingChange[]): void {
    this.forget(owner, changes);
    for (const change of changes) this.held[owner].set(keyOf(change), change);
  }

  /** Changes that go to the Host now take the place of older ones. */
  forget(owner: SettingsOwner, changes: readonly SettingChange[]): void {
    const held = this.held[owner];
    for (const { path } of changes) for (const [key, change] of [...held]) if (startsWith(change.path, path)) held.delete(key);
  }

  list(owner: SettingsOwner): SettingChange[] {
    return [...this.held[owner].values()];
  }

  /** The Host answered for these. One that was changed again meanwhile stays. */
  settle(owner: SettingsOwner, changes: readonly SettingChange[]): void {
    for (const change of changes) if (this.held[owner].get(keyOf(change)) === change) this.held[owner].delete(keyOf(change));
  }

  apply(owner: SettingsOwner, values: Values): Values {
    return this.list(owner).reduce((next, change) => withChange(next, change), values);
  }
}
