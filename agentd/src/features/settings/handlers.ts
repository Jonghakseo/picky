import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import { coreSettingMetadata, coreSettingPatch, coreSettingValueProblem, CORE_SETTING_CLI_ENTRIES, isCliCoreSettingKey } from "../core-settings/cli-exposure.js";
import type { CoreSettingsService } from "../core-settings/core-settings-service.js";
import { SettingsControlError, type SettingsControlBroker } from "./settings-control-broker.js";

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

/** The entries of `picky settings-list` in the order it prints them; an entry outside `LIST_ORDER` keeps its place at the end. */
export function sortPickySettingsEntries<T>(entries: readonly T[]): T[] {
  return [...entries].sort((left, right) => listPosition(left) - listPosition(right));
}

export function settingsCommandHandlers(ctx: SettingsFeatureContext): CommandHandlersFor<SettingsCommandType> {
  const ack = (commandId: string, result: Record<string, unknown>) => {
    ctx.send(ctx.socket, { type: "pickySettingsAck", commandId, result });
  };
  // On the primary daemon the core keys are the daemon's, and it always has a
  // value for each, its default until the Mac app hands over its copy.
  return {
    listPickySettings: async (command) => {
      if (!ctx.coreSettings) {
        ack(command.id, await ctx.settingsControl.request({ action: "list", caller: command.caller }));
        return;
      }
      const core = await ctx.coreSettings.values();
      const coreEntries = CORE_SETTING_CLI_ENTRIES.map((entry) => coreSettingMetadata(entry.key, core));
      // The app lists only its own keys now; without the app the core keys still answer.
      const appEntries = await ctx.settingsControl.request({ action: "list", caller: command.caller })
        .then((result) => (Array.isArray(result.entries) ? result.entries.filter((entry) => !isCliCoreSettingKey(String((entry as { key?: unknown }).key))) : []))
        .catch(() => []);
      const entries = sortPickySettingsEntries([...appEntries, ...coreEntries]);
      ack(command.id, { entries });
    },
    getPickySettings: async (command) => {
      if (ctx.coreSettings && isCliCoreSettingKey(command.key)) {
        const core = await ctx.coreSettings.values();
        ack(command.id, { key: command.key, value: core[command.key] });
        return;
      }
      ack(command.id, await ctx.settingsControl.request({ action: "get", key: command.key, caller: command.caller }));
    },
    setPickySettings: async (command) => {
      if (ctx.coreSettings && isCliCoreSettingKey(command.key)) {
        const core = await ctx.coreSettings.values();
        const { patch, value } = coreSettingPatch({
          key: command.key,
          value: command.value,
          ...(command.toggle !== undefined ? { toggle: command.toggle } : {}),
          ...(command.displayId !== undefined ? { displayId: command.displayId } : {}),
          ...(command.caller !== undefined ? { caller: command.caller } : {}),
        }, core);
        const problem = await coreSettingValueProblem(command.key, value);
        if (problem) throw new SettingsControlError("SETTINGS_VALUE_INVALID", problem);
        const result = await ctx.coreSettings.update(patch, command.id);
        const failure = result.failures.find((entry) => entry.key === command.key);
        ack(command.id, {
          key: command.key,
          value: result.snapshot.settings[command.key],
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
