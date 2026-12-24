/** Changes the Host has not answered yet: the page shows an item as it will be, and as it was again after a refusal. */
import { signal } from "@preact/signals";
import { applied } from "./list";
import type { Outcome, VaultActions, VaultItem, VaultItemPatch } from "./types";

export interface VaultChanges {
  shown(items: readonly VaultItem[]): readonly VaultItem[];
  change(id: string, patch: VaultItemPatch): Outcome;
}

export function createVaultChanges(update: VaultActions["update"]): VaultChanges {
  const waiting = signal<readonly { id: string; patch: VaultItemPatch }[]>([]);
  return {
    shown: (items) => (waiting.value.length === 0 ? items : items.map((item) => waiting.value.filter(({ id }) => id === item.id).reduce((next, { patch }) => applied(next, patch), item))),
    async change(id, patch) {
      const entry = { id, patch };
      waiting.value = [...waiting.peek(), entry];
      try {
        return await update(id, patch);
      } finally {
        waiting.value = waiting.peek().filter((other) => other !== entry);
      }
    },
  };
}
