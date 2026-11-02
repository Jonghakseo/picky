import { GITHUB_CAPABILITY, GITHUB_COMMAND_TYPES, GithubCommandSchema, type GithubCommand } from "./github/protocol.js";
import { GithubConnectorError, type GithubConnectorClient, type GithubConnectorService } from "./github/connector-service.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

export { GITHUB_COMMAND_TYPES, type GithubConnectorService };

/** The capability is the Host's own even when the Host serves nothing for it: a client that lists it is not turned away by a daemon. */
export function unservedGithubProtocol(): HostProtocol {
  return { capability: GITHUB_CAPABILITY, types: new Set<string>(), notRegisteredCode: "githubNotRegistered", schema: GithubCommandSchema, served: false, handle: () => undefined };
}

export interface RelayGithubPort {
  send(body: Frame): void;
  sendError(commandId: string | undefined, code: string, message: string): void;
  stopped(): boolean;
}

/**
 * One session connection's side of the GitHub connector (docs/github-connector-plan.md). Any client may send the commands, like the
 * mailbox's: each is acknowledged, and the card state comes back as `githubConnectorUpdated`. Registering `github` subscribes the
 * client to that event, so the Host protocol entry lists no command types.
 */
export class RelayGithub {
  readonly hostProtocol: HostProtocol;
  private readonly client: GithubConnectorClient;

  constructor(private readonly service: GithubConnectorService, private readonly port: RelayGithubPort) {
    this.client = {
      sendGithubConnector: (snapshot, commandId) => {
        if (!port.stopped()) port.send({ type: "githubConnectorUpdated", ...(commandId ? { commandId } : {}), ...snapshot });
      },
    };
    this.hostProtocol = {
      capability: GITHUB_CAPABILITY,
      types: new Set<string>(),
      notRegisteredCode: "githubNotRegistered",
      schema: GithubCommandSchema,
      served: true,
      attach: () => service.attach(this.client),
      detach: () => service.detach(this.client),
      handle: () => undefined,
    };
  }

  /** Takes a GitHub command and answers it; returns false for any other frame. */
  handles(frame: Frame): boolean {
    if (!GITHUB_COMMAND_TYPES.has(frame.type as string)) return false;
    void this.answer(frame);
    return true;
  }

  private async answer(frame: Frame): Promise<void> {
    const parsed = GithubCommandSchema.safeParse(frame);
    if (!parsed.success) {
      this.port.sendError(typeof frame.id === "string" ? frame.id : undefined, "githubInvalid", `${String(frame.type)} is not a valid command: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
      return;
    }
    const command = parsed.data;
    try {
      await this.run(command);
      if (!this.port.stopped()) this.port.send({ type: "ack", commandId: command.id });
    } catch (error) {
      if (this.port.stopped()) return;
      if (error instanceof GithubConnectorError) this.port.sendError(command.id, error.code, error.message);
      else this.port.sendError(command.id, "githubUnavailable", error instanceof Error ? error.message : String(error));
    }
  }

  private async run(command: GithubCommand): Promise<void> {
    const { service } = this;
    switch (command.type) {
      case "githubStatus": return service.status(this.client, command.id, command.refresh === true);
      case "githubInstall": return service.install();
      case "githubCancelInstall": return service.cancelInstall();
      case "githubLogin": return service.startLogin("login");
      case "githubCancelLogin": return service.cancelLogin();
      case "githubAddScopes": return service.startLogin("scopes");
      case "githubSetWatching": return service.setWatching(command.enabled);
    }
  }
}
