import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import { coreSettingMetadata, coreSettingPatch, CORE_SETTING_CLI_ENTRIES, isCliCoreSettingKey } from "../core-settings/cli-exposure.js";
import type { CoreSettingsService } from "../core-settings/core-settings-service.js";
import type { CoreSettingsValues } from "../core-settings/schema.js";
import type { SettingsControlBroker } from "./settings-control-broker.js";

export type SettingsCommandType =
  | "listPickySettings"
  | "getPickySettings"
  | "setPickySettings"
  | "completePickySettingsRequest";

/**
 * What the settings slice needs from the server: the requesting socket, the
 * broker that round-trips to the Picky app, a way to answer that socket, and,
 * on the primary daemon, the core settings it answers itself. Nothing here
 * reaches the session supervisor.
 */
export interface SettingsFeatureContext {
  socket: WebSocket;
  settingsControl: Pick<SettingsControlBroker, "request" | "complete">;
  send: (socket: WebSocket, event: EventPayload) => void;
  coreSettings?: CoreSettingsService;
}

// The order `picky settings-list` printed before the core keys moved to the daemon.
const LIST_ORDER = ["hud.dockVisible", "hud.dockSizePreset", ...CORE_SETTING_CLI_ENTRIES.map((entry) => entry.key), "cursor.visible"];

function listPosition(entry: unknown): number {
  const key = entry && typeof entry === "object" ? (entry as { key?: unknown }).key : undefined;
  const index = typeof key === "string" ? LIST_ORDER.indexOf(key) : -1;
  return index === -1 ? LIST_ORDER.length : index;
}

export function settingsCommandHandlers(ctx: SettingsFeatureContext): CommandHandlersFor<SettingsCommandType> {
  const ack = (commandId: string, result: Record<string, unknown>) => {
    ctx.send(ctx.socket, { type: "pickySettingsAck", commandId, result });
  };
  // Core keys are the daemon's once the app has seeded them. Before that, the
  // app still answers for them, exactly as before step 1c.
  const seededCoreSettings = async (): Promise<CoreSettingsValues | undefined> => {
    if (!ctx.coreSettings) return undefined;
    await ctx.coreSettings.ready;
    return ctx.coreSettings.snapshot().settings;
  };
  return {
    listPickySettings: async (command) => {
      const core = await seededCoreSettings();
      if (!core) {
        ack(command.id, await ctx.settingsControl.request({ action: "list", caller: command.caller }));
        return;
      }
      const coreEntries = CORE_SETTING_CLI_ENTRIES.map((entry) => coreSettingMetadata(entry.key, core));
      // The app lists only its own keys now; without the app the core keys still answer.
      const appEntries = await ctx.settingsControl.request({ action: "list", caller: command.caller })
        .then((result) => (Array.isArray(result.entries) ? result.entries.filter((entry) => !isCliCoreSettingKey(String((entry as { key?: unknown }).key))) : []))
        .catch(() => []);
      const entries = [...appEntries, ...coreEntries].sort((left, right) => listPosition(left) - listPosition(right));
      ack(command.id, { entries });
    },
    getPickySettings: async (command) => {
      const core = isCliCoreSettingKey(command.key) ? await seededCoreSettings() : undefined;
      if (core && isCliCoreSettingKey(command.key)) {
        ack(command.id, { key: command.key, value: core[command.key] });
        return;
      }
      ack(command.id, await ctx.settingsControl.request({ action: "get", key: command.key, caller: command.caller }));
    },
    setPickySettings: async (command) => {
      const core = isCliCoreSettingKey(command.key) ? await seededCoreSettings() : undefined;
      if (core && ctx.coreSettings && isCliCoreSettingKey(command.key)) {
        const { patch } = coreSettingPatch({
          key: command.key,
          value: command.value,
          ...(command.toggle !== undefined ? { toggle: command.toggle } : {}),
          ...(command.displayId !== undefined ? { displayId: command.displayId } : {}),
          ...(command.caller !== undefined ? { caller: command.caller } : {}),
        }, core);
        const result = await ctx.coreSettings.update(patch);
        const failure = result.failures.find((entry) => entry.key === command.key);
        ack(command.id, {
          key: command.key,
          value: result.snapshot.settings?.[command.key],
          persisted: true,
          applied: failure === undefined,
          restartRequired: false,
          revision: result.snapshot.revision,
          ...(failure ? { errorMessage: failure.message } : {}),
        });
        return;
      }
      ack(command.id, await ctx.settingsControl.request({
        action: "set",
        key: command.key,
        value: command.value,
        ...(command.toggle !== undefined ? { toggle: command.toggle } : {}),
        ...(command.displayId !== undefined ? { displayId: command.displayId } : {}),
        caller: command.caller,
      }));
    },
    completePickySettingsRequest: (command) => ctx.settingsControl.complete(ctx.socket, command),
  };
}
