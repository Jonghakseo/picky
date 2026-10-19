import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import { coreSettingsSnapshotEvent, type CoreSettingsService } from "./core-settings-service.js";

export type CoreSettingsCommandType = "getCoreSettings" | "seedCoreSettings" | "updateCoreSettings";

/**
 * What the core-settings slice needs from the server. `service` exists only on
 * the primary daemon; `isAppOwner` tells whether the requesting socket is the
 * Picky app, the only client that seeds or edits values through this slice.
 */
export interface CoreSettingsFeatureContext {
  socket: WebSocket;
  service?: CoreSettingsService;
  isAppOwner: () => boolean;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export function coreSettingsCommandHandlers(ctx: CoreSettingsFeatureContext): CommandHandlersFor<CoreSettingsCommandType> {
  const service = (): CoreSettingsService => {
    if (!ctx.service) throw new Error("Core settings live on the primary Picky daemon.");
    return ctx.service;
  };
  const requireAppOwner = (): void => {
    if (!ctx.isAppOwner()) throw new Error("Only the Picky app can hand over or edit core settings this way.");
  };
  return {
    getCoreSettings: async () => {
      const owner = service();
      await owner.ready;
      ctx.send(ctx.socket, coreSettingsSnapshotEvent(owner.snapshot()));
    },
    seedCoreSettings: async (command) => {
      requireAppOwner();
      const owner = service();
      // A hand-over that set keys is broadcast by the service; one that found every key set is answered here.
      if (!(await owner.seed(command.value, command.id))) ctx.send(ctx.socket, coreSettingsSnapshotEvent(owner.snapshot(), command.id));
    },
    updateCoreSettings: async (command) => {
      requireAppOwner();
      const result = await service().update(command.value, command.id);
      if (!result.changed) ctx.send(ctx.socket, coreSettingsSnapshotEvent(result.snapshot, command.id));
    },
  };
}
