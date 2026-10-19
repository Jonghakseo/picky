import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import { coreSettingMetadata, coreSettingPatch, CORE_SETTING_CLI_ENTRIES, isCliCoreSettingKey } from "../core-settings/cli-exposure.js";
import { CORE_SETTINGS_UNAVAILABLE_MESSAGE, type CoreSettingsService } from "../core-settings/core-settings-service.js";
import type { CoreSettingsValues } from "../core-settings/schema.js";
import { SettingsControlError, type SettingsControlBroker } from "./settings-control-broker.js";

export type SettingsCommandType =
  | "listPickySettings"
  | "getPickySettings"
  | "setPickySettings"
  | "completePickySettingsRequest";

/**
 * What the settings slice needs from the server: the requesting socket, the
 * broker that round-trips to the Picky app, a way to answer that socket, and,
 * on the primary daemon, the core settings it answers itself (`coreSeedWaitMs`
 * overrides how long a request waits for the app's first hand-over). Nothing here
 * reaches the session supervisor.
 */
export interface SettingsFeatureContext {
  socket: WebSocket;
  settingsControl: Pick<SettingsControlBroker, "request" | "complete">;
  send: (socket: WebSocket, event: EventPayload) => void;
  coreSettings?: CoreSettingsService;
  coreSeedWaitMs?: number;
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
  // On the primary daemon the core keys are the daemon's. The app no longer
  // answers for them, so a request that arrives before the app's first
  // hand-over waits for it instead of falling back to the app.
  const seededCoreSettings = (): Promise<CoreSettingsValues | undefined> =>
    ctx.coreSettings ? ctx.coreSettings.valuesWhenSeeded(ctx.coreSeedWaitMs) : Promise.resolve(undefined);
  const requireCoreSettings = async (): Promise<CoreSettingsValues> => {
    const core = await seededCoreSettings();
    if (!core) throw new SettingsControlError("APP_SETTINGS_CONTROL_UNAVAILABLE", CORE_SETTINGS_UNAVAILABLE_MESSAGE);
    return core;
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
      if (ctx.coreSettings && isCliCoreSettingKey(command.key)) {
        const core = await requireCoreSettings();
        ack(command.id, { key: command.key, value: core[command.key] });
        return;
      }
      ack(command.id, await ctx.settingsControl.request({ action: "get", key: command.key, caller: command.caller }));
    },
    setPickySettings: async (command) => {
      if (ctx.coreSettings && isCliCoreSettingKey(command.key)) {
        const core = await requireCoreSettings();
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
