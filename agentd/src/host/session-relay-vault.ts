import { VAULT_CAPABILITY, VAULT_COMMAND_TYPES, VAULT_OPEN_COMMAND_TYPES, VAULT_VALUES_CAPABILITY, VaultCommandSchema, type VaultCommand } from "./vault-protocol.js";
import { VaultError, type VaultClient, type VaultService, type VaultValueProvider } from "./vault-service.js";
import { isRemoteRegistration } from "./session-relay-meetings.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

export interface RelayVaultPort {
  /** Sends a Host event to this relay's client. */
  send(body: Frame): void;
  sendError(commandId: string | undefined, code: string, message: string): void;
  /** Whether this client's latest registration lists `vault`. */
  registered(): boolean;
  /** The relay closed: nothing more goes to its client. */
  stopped(): boolean;
}

/**
 * One session connection's side of the Host's Vault (docs/vault-implementation.md 7.1). A client that registers `vault` is sent the
 * snapshot and may send the management commands (the CLI, which registers nothing, may only list the items, change their shared
 * settings, and remove them: `VAULT_OPEN_COMMAND_TYPES`); a client that registers `vaultValues` becomes a value provider when no other
 * desktop attached before it, and is the only one whose `completeVaultValueRequest` counts. A phone's gateway connection (a core
 * client) is neither a desktop for notices nor a value provider.
 *
 * `completeVaultValueRequest` carries a credential (a token, a password, or a one-time code). Nothing here puts any part of a frame in a
 * log or an error message: a frame that does not parse is refused with a fixed text, and the value is handed to the service and dropped.
 * `completeVaultOtpEnroll` carries no value but is answered by the same rule (only the connection that was asked).
 */
export class RelayVault {
  readonly hostProtocols: readonly HostProtocol[];
  private readonly client: VaultClient;
  private readonly provider: VaultValueProvider;

  constructor(private readonly vault: VaultService, private readonly port: RelayVaultPort) {
    this.client = { sendVaultSnapshot: (snapshot) => port.send({ type: "vaultSnapshot", ...snapshot }) };
    this.provider = {
      requestVaultValue: (requestId, itemId, field) => port.send({ type: "vaultValueRequested", requestId, itemId, field }),
      requestVaultOtpEnroll: (requestId, itemId, imagePath) => port.send({ type: "vaultOtpEnrollRequested", requestId, itemId, imagePath }),
    };
    this.hostProtocols = [
      {
        capability: VAULT_CAPABILITY,
        types: new Set<string>(),
        notRegisteredCode: "vaultNotRegistered",
        schema: VaultCommandSchema,
        served: true,
        attach: (registration) => vault.attach(this.client, { desktop: !isRemoteRegistration(registration) }),
        detach: () => vault.detach(this.client),
        handle: () => undefined,
      },
      {
        capability: VAULT_VALUES_CAPABILITY,
        types: new Set<string>(),
        notRegisteredCode: "vaultNotRegistered",
        schema: VaultCommandSchema,
        served: true,
        attach: (registration) => { if (!isRemoteRegistration(registration)) vault.attachValueProvider(this.provider); },
        detach: () => vault.detachValueProvider(this.provider),
        handle: () => undefined,
      },
    ];
  }

  /** Takes a Vault command and answers it; returns false for any other frame. */
  handles(frame: Frame): boolean {
    if (!VAULT_COMMAND_TYPES.has(frame.type as string)) return false;
    this.answer(frame);
    return true;
  }

  private answer(frame: Frame): void {
    const commandId = typeof frame.id === "string" ? frame.id : undefined;
    const parsed = VaultCommandSchema.safeParse(frame);
    if (!parsed.success) {
      // The path of the first problem, never its message or the value that caused it: the frame may carry a credential.
      const field = parsed.error.issues[0]?.path.join(".") || "frame";
      this.port.sendError(commandId, "vaultInvalid", `${String(frame.type)} is not a valid command (${field}).`);
      return;
    }
    const command = parsed.data;
    // The two answers are checked against the connection that was asked; the open commands are the CLI's, which never registers.
    const needsRegistration = command.type !== "completeVaultValueRequest" && command.type !== "completeVaultOtpEnroll" && !VAULT_OPEN_COMMAND_TYPES.has(command.type);
    if (needsRegistration && !this.port.registered()) {
      this.port.sendError(command.id, "vaultNotRegistered", `${command.type} needs a registration with the ${VAULT_CAPABILITY} capability.`);
      return;
    }
    try {
      const result = this.run(command);
      if (this.port.stopped()) return;
      this.port.send({ type: "vaultCommandResult", commandId: command.id, ...result });
      this.port.send({ type: "ack", commandId: command.id });
    } catch (error) {
      if (this.port.stopped()) return;
      if (error instanceof VaultError) this.port.sendError(command.id, error.code, error.message);
      else this.port.sendError(command.id, "vaultWriteFailed", "The Vault could not apply the command.");
    }
  }

  private run(command: VaultCommand): Frame {
    const { vault } = this;
    switch (command.type) {
      case "createVaultItem": return { item: vault.createItem(command.item) };
      case "createVaultItems": return vault.createItems(command.items);
      case "listVaultItems": return { items: vault.snapshot().items };
      case "updateVaultItem": return { item: vault.updateItem(command.itemId, command.patch) };
      case "updateVaultItems": return { updated: vault.updateItems(command.itemIds, command.patch) };
      case "removeVaultItem":
        vault.removeItem(command.itemId);
        return {};
      case "removeVaultItems": return { removed: vault.removeItems(command.itemIds) };
      case "listVaultUses": return { uses: vault.listUses({ itemId: command.itemId, limit: command.limit }) };
      case "revokeVaultGrant":
        vault.revokeGrant(command.itemId, command.sessionId, command.secret);
        return {};
      case "resolveVaultNotice":
        vault.resolveNotice(command.noticeId, command.action);
        return {};
      case "completeVaultValueRequest": {
        // Only the connection that was asked counts. Any other client's answer changes nothing.
        const taken = vault.completeValueRequest(this.provider, { requestId: command.requestId, value: command.value, expiresInSeconds: command.expiresInSeconds, errorCode: command.errorCode });
        if (!taken) throw new VaultError("vaultInvalid", "That value request is not open for this connection.");
        return {};
      }
      case "completeVaultOtpEnroll": {
        const taken = vault.completeOtpEnroll(this.provider, { requestId: command.requestId, issuer: command.issuer, account: command.account, errorCode: command.errorCode });
        if (!taken) throw new VaultError("vaultInvalid", "That enrollment request is not open for this connection.");
        return {};
      }
    }
  }
}

/** The two capabilities are still the Host's own when it has no Vault (a `picky.db` that would not open): a client that lists them is not turned away by a daemon. */
export function unservedVaultProtocols(): readonly HostProtocol[] {
  return [VAULT_CAPABILITY, VAULT_VALUES_CAPABILITY].map((capability) => ({
    capability,
    types: new Set<string>(),
    notRegisteredCode: "vaultNotRegistered",
    schema: VaultCommandSchema,
    served: false,
    handle: () => undefined,
  }));
}
