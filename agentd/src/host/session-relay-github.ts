import { GITHUB_CAPABILITY, GITHUB_COMMAND_TYPES, GithubCommandSchema, type GithubCommand } from "./github/protocol.js";
import { GithubConnectorError, type GithubConnectorClient, type GithubConnectorService } from "./github/connector-service.js";
import type { FollowClient, GithubFollowService } from "./github/follow-service.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

/** The commands about followed pull requests, as opposed to the card's. */
type FollowCommand = Extract<
  GithubCommand,
  {
    type:
      | "githubTrackSessions"
      | "githubFollowedPullRequests"
      | "githubSetAutoManage"
      | "githubUnlink"
      | "githubRelink"
      | "githubHandOff"
      | "githubDismissActivity"
      | "githubPullRequestDetail"
      | "githubAction";
  }
>;

/** The commands about the response styles. */
type StyleCommand = Extract<
  GithubCommand,
  { type: "githubResponseStyles" | "githubSaveResponseStyle" | "githubDeleteResponseStyle" | "githubResetResponseStyle" | "githubSetDefaultResponseStyle" | "githubResponsePreview" }
>;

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

  private readonly followClient: FollowClient;

  constructor(private readonly service: GithubConnectorService, private readonly port: RelayGithubPort, private readonly follow?: GithubFollowService) {
    this.client = {
      sendGithubConnector: (snapshot, commandId) => {
        if (!port.stopped()) port.send({ type: "githubConnectorUpdated", ...(commandId ? { commandId } : {}), ...snapshot });
      },
    };
    this.followClient = {
      sendPullRequests: (event) => {
        if (!port.stopped()) port.send({ type: "githubPullRequestsUpdated", ...event });
      },
      sendResponseStyles: (event) => {
        if (!port.stopped()) port.send({ type: "githubResponseStylesUpdated", ...event });
      },
    };
    this.hostProtocol = {
      capability: GITHUB_CAPABILITY,
      types: new Set<string>(),
      notRegisteredCode: "githubNotRegistered",
      schema: GithubCommandSchema,
      served: true,
      attach: () => {
        service.attach(this.client);
        follow?.attach(this.followClient);
      },
      detach: () => {
        service.detach(this.client);
        follow?.detach(this.followClient);
      },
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
    if (isFollowCommand(command)) return this.runFollow(command);
    if (isStyleCommand(command)) return this.runStyle(command);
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

  private async runFollow(command: FollowCommand): Promise<void> {
    switch (command.type) {
      case "githubTrackSessions": return this.following().trackSessions(this.followClient, command.sessionIds, command.language, command.sessionId);
      case "githubFollowedPullRequests": {
        const reply = this.following().followedBy(command.sessionId);
        if (!this.port.stopped()) this.port.send({ type: "githubFollowedPullRequests", commandId: command.id, ...reply });
        return;
      }
      case "githubSetAutoManage": return this.following().setAutoManage(command.sessionId, ref(command), command.on, { mode: command.mode, styleId: command.styleId, note: command.note });
      case "githubUnlink": return this.following().unlink(command.sessionId, ref(command));
      case "githubRelink": return this.following().relink(command.sessionId, ref(command));
      case "githubHandOff": return this.following().handOff(command.sessionId, ref(command), { styleId: command.styleId, instruction: command.instruction });
      case "githubDismissActivity": return this.following().dismissActivity(command.sessionId, ref(command));
      case "githubPullRequestDetail": {
        const reply = await this.following().detail(command.sessionId, ref(command), command.open);
        if (reply && !this.port.stopped()) this.port.send({ type: "githubPullRequestDetail", commandId: command.id, ...reply });
        return;
      }
      case "githubAction": {
        const reply = await this.following().runAction(command.sessionId, ref(command), {
          kind: command.kind,
          method: command.method,
          headSha: command.headSha,
          deleteBranch: command.deleteBranch,
          rebase: command.rebase,
          login: command.login,
        });
        if (!this.port.stopped()) this.port.send({ type: "githubActionResult", commandId: command.id, ...reply });
        return;
      }
    }
  }

  private runStyle(command: StyleCommand): void {
    const follow = this.following();
    switch (command.type) {
      case "githubResponseStyles": return follow.listStyles(this.followClient, command.id, command.language);
      case "githubSaveResponseStyle": return follow.saveStyle(this.followClient, command.id, command);
      case "githubDeleteResponseStyle": return follow.deleteStyle(this.followClient, command.id, command.styleId);
      case "githubResetResponseStyle": return follow.resetStyle(this.followClient, command.id, command.styleId);
      case "githubSetDefaultResponseStyle": return follow.setDefaultStyle(this.followClient, command.id, command.styleId);
      case "githubResponsePreview": {
        const reply = follow.preview(command);
        if (!this.port.stopped()) this.port.send({ type: "githubResponsePreview", commandId: command.id, ...reply });
        return;
      }
    }
  }

  private following(): GithubFollowService {
    if (!this.follow) throw new GithubConnectorError("githubUnavailable", "Watching pull requests is not available in this Host.");
    return this.follow;
  }
}

const FOLLOW_COMMAND_TYPES: ReadonlySet<string> = new Set([
  "githubTrackSessions",
  "githubFollowedPullRequests",
  "githubSetAutoManage",
  "githubUnlink",
  "githubRelink",
  "githubHandOff",
  "githubDismissActivity",
  "githubPullRequestDetail",
  "githubAction",
]);

const STYLE_COMMAND_TYPES: ReadonlySet<string> = new Set([
  "githubResponseStyles",
  "githubSaveResponseStyle",
  "githubDeleteResponseStyle",
  "githubResetResponseStyle",
  "githubSetDefaultResponseStyle",
  "githubResponsePreview",
]);

function isFollowCommand(command: GithubCommand): command is FollowCommand {
  return FOLLOW_COMMAND_TYPES.has(command.type);
}

function isStyleCommand(command: GithubCommand): command is StyleCommand {
  return STYLE_COMMAND_TYPES.has(command.type);
}

function ref(command: { repo: string; number: number }): { repo: string; number: number } {
  return { repo: command.repo, number: command.number };
}
