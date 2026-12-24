import type { AppSettingsClient, AppSettingsService } from "../features/app-settings/app-settings-service.js";
import { isCliCoreSettingKey } from "../features/core-settings/cli-exposure.js";
import { settingsCommandSchemas } from "../features/settings/schema.js";
import { SettingsControlError } from "../features/settings/settings-control-broker.js";
import { APP_SETTINGS_CAPABILITY, APP_SETTINGS_COMMAND_TYPES, AppSettingsCommandSchema, type AppSettingsCommand } from "./app-settings-protocol.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

const [ListSchema, GetSchema, SetSchema] = settingsCommandSchemas;
const CLI_COMMAND_SCHEMAS = { listPickySettings: ListSchema, getPickySettings: GetSchema, setPickySettings: SetSchema };

export interface RelayAppSettingsPort {
  /** Sends a Host event to this relay's client. */
  send(body: Frame): void;
  sendError(commandId: string | undefined, code: string, message: string): void;
  /** The relay closed: nothing more goes to its client. */
  stopped(): boolean;
}

/**
 * One session connection's side of the Host's settings service. A client that registers `appSettings` has the snapshot and the changes.
 * `picky settings` (any connection, never registered) is answered here too, except for the primary daemon's core keys. Without the
 * service (the Host runs beside the Mac app) neither happens, and those commands go to the primary, which asks the app; the capability is
 * still the Host's own, so a daemon never sees it.
 */
export class RelayAppSettings {
  readonly hostProtocol: HostProtocol;

  constructor(private readonly service: AppSettingsService | undefined, private readonly port: RelayAppSettingsPort) {
    const client: AppSettingsClient = {
      sendAppSettingsSnapshot: ({ revision, file, settings, secrets }, commandId) => port.send({ type: "appSettingsSnapshot", ...(commandId ? { commandId } : {}), revision, file, settings, secrets }),
      ackAppSettingsCommand: (commandId) => port.send({ type: "ack", commandId }),
      failAppSettingsCommand: (commandId, code, message) => port.sendError(commandId, code, message),
    };
    this.hostProtocol = {
      capability: APP_SETTINGS_CAPABILITY,
      types: APP_SETTINGS_COMMAND_TYPES,
      notRegisteredCode: "appSettingsNotRegistered",
      schema: AppSettingsCommandSchema,
      served: service !== undefined,
      attach: () => service?.attach(client),
      detach: () => service?.detach(client),
      handle: (command) => void service?.handle(client, command as AppSettingsCommand),
    };
  }

  /** Takes a `picky settings` command for a key this service answers; returns false for any other frame. */
  handles(frame: Frame): boolean {
    if (!this.service || !Object.hasOwn(CLI_COMMAND_SCHEMAS, frame.type as string)) return false;
    if (typeof frame.key === "string" && isCliCoreSettingKey(frame.key)) return false;
    void this.answer(this.service, frame);
    return true;
  }

  private async answer(service: AppSettingsService, frame: Frame): Promise<void> {
    const parsed = CLI_COMMAND_SCHEMAS[frame.type as keyof typeof CLI_COMMAND_SCHEMAS].safeParse(frame);
    if (!parsed.success) {
      this.port.sendError(typeof frame.id === "string" ? frame.id : undefined, "invalidCommand", `${String(frame.type)} is not a valid command: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
      return;
    }
    const command = parsed.data;
    try {
      const result = await runSettingsCommand(service, command);
      if (!this.port.stopped()) this.port.send({ type: "pickySettingsAck", commandId: command.id, result });
    } catch (error) {
      if (this.port.stopped()) return;
      this.port.sendError(command.id, error instanceof SettingsControlError ? error.code : "SETTINGS_CONTROL_FAILED", error instanceof Error ? error.message : String(error));
    }
  }
}

function runSettingsCommand(service: AppSettingsService, command: ReturnType<(typeof CLI_COMMAND_SCHEMAS)[keyof typeof CLI_COMMAND_SCHEMAS]["parse"]>): Promise<Frame> {
  if (command.type === "listPickySettings") return service.cliList();
  if (command.type === "getPickySettings") return service.cliGet(command.key);
  return service.cliSet({
    key: command.key,
    value: command.value,
    ...(command.toggle !== undefined ? { toggle: command.toggle } : {}),
    ...(command.displayId !== undefined ? { displayId: command.displayId } : {}),
    ...(command.caller !== undefined ? { caller: command.caller } : {}),
  });
}
