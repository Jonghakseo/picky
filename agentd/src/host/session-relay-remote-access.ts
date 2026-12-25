import { resolveClientProfile } from "../domain/client-profile.js";
import { AppControlError } from "../features/app-control/app-requests.js";
import { checkMessengerRequest, isMessengerAction } from "../features/app-control/handlers.js";
import { appControlCommandSchemas } from "../features/app-control/schema.js";
import { ActivityListModel, ActivityReader } from "./remote-access/activity-log.js";
import { RemoteAccessCommandError, type HostRemoteControl, type RemoteAccessClient } from "./remote-access/control.js";
import { REMOTE_ACCESS_CAPABILITY, REMOTE_ACCESS_COMMAND_TYPES, RemoteAccessCommandSchema, type RemoteAccessCommand } from "./remote-access-protocol.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

/** What the relay serves remote access with; absent beside the Mac app, which runs it itself. */
export interface HostRemoteAccessService {
  control: HostRemoteControl;
  /** `<app support>/Remote`, where the gateway's audit log is. */
  directory: string;
}

export interface RelayRemoteAccessPort {
  send(body: Frame): void;
  sendError(commandId: string | undefined, code: string, message: string): void;
  stopped(): boolean;
}

const RunAppControlSchema = appControlCommandSchemas[2];

/**
 * One session connection's side of the remote access a Host drives itself. The state, and the pairing codes and one-time links in it, go to
 * desktop clients only: the gateway and the command line hold connections here too. Without the service `picky telegram-*` goes on to the
 * primary, which asks the Mac app.
 */
export class RelayRemoteAccess {
  readonly hostProtocol: HostProtocol;
  private readonly client: RemoteAccessClient;
  private readonly activity?: ActivityListModel;
  private isAttached = false;
  private wasLocked = false;
  private devices: string[] = [];

  constructor(private readonly service: HostRemoteAccessService | undefined, private readonly port: RelayRemoteAccessPort) {
    if (service) this.activity = new ActivityListModel(new ActivityReader(service.directory), () => this.sendActivity());
    this.client = {
      sendRemoteAccessSnapshot: (state, revision, commandId) => {
        port.send({ type: "remoteAccessSnapshot", ...(commandId === undefined ? {} : { commandId }), revision, state });
        const isLocked = state.lock !== undefined;
        // A lock, or its end, is news in the log.
        if (isLocked !== this.wasLocked && this.activity?.isOpen) void this.activity.reload();
        this.wasLocked = isLocked;
        // Only a change says that a device is gone: before the gateway's first list there is none at all.
        const devices = state.devices.map((device) => device.id);
        if (devices.join() !== this.devices.join()) this.activity?.noteDevices(devices);
        this.devices = devices;
      },
      sendRemoteAccessOpen: (open) => port.send({ type: "remoteAccessOpen", ...open }),
      sendRemoteAccessAttention: (attention) => port.send({ type: "remoteAccessAttention", attention }),
      sendRemoteAccessPageRequested: () => port.send({ type: "remoteAccessPageRequested" }),
      sendRemoteMainInput: (input) => port.send({ type: "remoteMainInput", ...input }),
      sendRemoteDictation: (request) => port.send({ type: "remoteDictationRequested", ...request }),
    };
    this.hostProtocol = {
      capability: REMOTE_ACCESS_CAPABILITY,
      types: REMOTE_ACCESS_COMMAND_TYPES,
      notRegisteredCode: "remoteAccessNotRegistered",
      schema: RemoteAccessCommandSchema,
      served: service !== undefined,
      attach: (registration) => {
        this.isAttached = isDesktopRegistration(registration);
        if (this.isAttached) service?.control.attach(this.client);
        else service?.control.detach(this.client);
      },
      detach: () => {
        this.isAttached = false;
        service?.control.detach(this.client);
      },
      handle: (command) => void this.run(command as RemoteAccessCommand),
    };
  }

  /** Takes a messenger action of `picky telegram-*`; returns false for any other frame. */
  handles(frame: Frame): boolean {
    if (!this.service || frame.type !== "runAppControl") return false;
    const parsed = RunAppControlSchema.safeParse(frame);
    // The daemon has the words for a command that does not parse.
    if (!parsed.success || !isMessengerAction(parsed.data.action)) return false;
    void this.runMessenger(this.service.control, parsed.data);
    return true;
  }

  private async runMessenger(control: HostRemoteControl, { id, action, target, messenger }: ReturnType<typeof RunAppControlSchema.parse>): Promise<void> {
    try {
      if (target !== undefined) throw new AppControlError("APP_CONTROL_TARGET_UNEXPECTED", `${action} takes no target`);
      checkMessengerRequest(action, messenger);
      if (!isMessengerAction(action) || !messenger) return;
      const snapshot = await control.controlMessenger(action, messenger);
      if (!this.port.stopped()) this.port.send({ type: "appControlResult", commandId: id, action, handledBy: "app", messenger: snapshot });
    } catch (error) {
      const { code } = error as { code?: unknown };
      if (!this.port.stopped()) this.port.sendError(id, typeof code === "string" ? code : "APP_CONTROL_FAILED", error instanceof Error ? error.message : "Picky could not do that");
    }
  }

  private async run(command: RemoteAccessCommand): Promise<void> {
    const { service, port } = this;
    if (!service || !this.isAttached) return port.sendError(command.id, "remoteAccessNotRegistered", "Remote access is served to desktop clients only.");
    try {
      if (command.type === "reloadRemoteActivity") await this.activity?.reload();
      else if (command.type === "loadMoreRemoteActivity") await this.activity?.loadMore();
      else if (command.type === "filterRemoteActivity") await this.activity?.setFilter(command.deviceId);
      else await service.control.handleCommand(this.client, command);
      if (!port.stopped()) port.send({ type: "ack", commandId: command.id });
    } catch (error) {
      if (port.stopped()) return;
      // Only a refusal made for the client is repeated to it: another error's text could hold what the command carried.
      if (error instanceof RemoteAccessCommandError) port.sendError(command.id, error.code, error.message);
      else port.sendError(command.id, "remoteAccessFailed", "That did not work.");
    }
  }

  private sendActivity(): void {
    if (this.isAttached && this.activity && !this.port.stopped()) this.port.send({ type: "remoteAccessActivity", ...this.activity.list() });
  }
}

/** Whether this registration is a desktop client's: not the gateway's, which registers as `core`, and not the command line's. */
export function isDesktopRegistration(registration: Frame): boolean {
  const capabilities = Array.isArray(registration.capabilities) ? registration.capabilities.filter((name): name is string => typeof name === "string") : [];
  const declaredProfile = registration.profile === "core" || registration.profile === "desktop" ? registration.profile : undefined;
  return resolveClientProfile({ ...(declaredProfile ? { declaredProfile } : {}), capabilities }) === "desktop";
}
