import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { CoreSettingsSnapshot, CoreSettingsStore } from "./core-settings-store.js";
import type { CoreSettingsValues } from "./schema.js";

export type CoreSettingsCommandType = "getCoreSettings" | "seedCoreSettings" | "updateCoreSettings";

/**
 * What the core-settings slice needs from the server. `store` exists only on
 * the primary daemon; `isAppOwner` tells whether the requesting socket is the
 * Picky app, the only client that seeds or edits values through this slice.
 */
export interface CoreSettingsFeatureContext {
  socket: WebSocket;
  store?: CoreSettingsStore;
  isAppOwner: () => boolean;
  send: (socket: WebSocket, event: EventPayload) => void;
  broadcast: (event: EventPayload) => void;
  /** Runs after stored values change; `previous` is absent after the first seed. */
  applySettings?: (next: CoreSettingsValues, previous?: CoreSettingsValues) => Promise<void>;
}

export function coreSettingsSnapshotEvent(snapshot: CoreSettingsSnapshot): EventPayload {
  return { type: "coreSettingsSnapshot", revision: snapshot.revision, ...(snapshot.settings ? { settings: snapshot.settings } : {}) };
}

export function coreSettingsCommandHandlers(ctx: CoreSettingsFeatureContext): CommandHandlersFor<CoreSettingsCommandType> {
  const store = (): CoreSettingsStore => {
    if (!ctx.store) throw new Error("Core settings live on the primary Picky daemon.");
    return ctx.store;
  };
  const requireAppOwner = (): void => {
    if (!ctx.isAppOwner()) throw new Error("Only the Picky app can hand over or edit core settings this way.");
  };
  return {
    getCoreSettings: async () => {
      const owner = store();
      await owner.ready;
      ctx.send(ctx.socket, coreSettingsSnapshotEvent(owner.snapshot()));
    },
    seedCoreSettings: async (command) => {
      requireAppOwner();
      const owner = store();
      const applied = await owner.seed(command.value);
      const snapshot = owner.snapshot();
      if (applied && snapshot.settings) await ctx.applySettings?.(snapshot.settings);
      const event = coreSettingsSnapshotEvent(snapshot);
      if (applied) ctx.broadcast(event);
      else ctx.send(ctx.socket, event);
    },
    updateCoreSettings: async (command) => {
      requireAppOwner();
      const owner = store();
      const before = owner.snapshot();
      const after = await owner.update(command.value);
      if (after.revision !== before.revision && after.settings) await ctx.applySettings?.(after.settings, before.settings);
      const event = coreSettingsSnapshotEvent(after);
      if (after.revision !== before.revision) ctx.broadcast(event);
      else ctx.send(ctx.socket, event);
    },
  };
}
