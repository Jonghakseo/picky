import type { VaultItem } from "../domain/vault.js";
import type { LogField } from "../local-log.js";
import {
  VAULT_HOST_VALUES_CAPABILITY,
  VAULT_HOST_VALUES_COMMAND_TYPES,
  VAULT_REVEAL_CAPABILITY,
  VAULT_REVEAL_COMMAND_TYPES,
  VaultHostValuesCommandSchema,
  type VaultHostValuesCommand,
  type VaultHostValuesErrorCode,
} from "./vault-host-values-protocol.js";
import { vaultOtpHandover } from "./vault-otp-handover.js";
import { VaultError, type VaultHostHolder, type VaultService } from "./vault-service.js";
import { parseVaultTotp, vaultTotpLink, type VaultTotpProblem } from "./vault-totp.js";
import { isRemoteRegistration } from "./session-relay-meetings.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

export interface RelayVaultHostValuesPort {
  send(body: Frame): void;
  sendError(commandId: string, code: string, message: string): void;
  stopped(): boolean;
  log?: ((event: string, fields?: Record<string, LogField>) => void) | undefined;
}

class Refusal extends Error {
  constructor(readonly code: VaultHostValuesErrorCode, message: string) {
    super(message);
  }
}

const KEY_PROBLEMS: Record<VaultTotpProblem, [code: VaultHostValuesErrorCode, message: string]> = {
  notAKey: ["vaultOtpNotAKey", "That is neither a setup key nor an otpauth link."],
  notTimeBased: ["vaultOtpNotTimeBased", "That key makes counter-based codes, which Picky does not make."],
  migrationExport: ["vaultOtpMigrationExport", "That is an export of several accounts, not the key of one."],
  unsupported: ["vaultOtpUnsupported", "Picky does not make codes with that key's settings."],
  invalidSecret: ["vaultOtpInvalidSecret", "The key's secret is missing or cannot be read."],
};

/**
 * One session connection's side of the values the Host keeps (`vault-host-values-protocol.ts`). Two capabilities: a page's commands, none
 * of which gives a value back, and `revealVaultItemValue`, which does. That one needs the shell's own registration and its word that the
 * system just verified the user. The word is not proof: whoever has the endpoint's token can give it, as it can read the files.
 */
export function vaultHostValuesProtocols(vault: VaultService | undefined, port: RelayVaultHostValuesPort): HostProtocol[] {
  const registered = new Set<string>();

  const holder = (): VaultHostHolder => {
    const own = vault?.hostHolder;
    if (!own) throw new Refusal("vaultAppUnavailable", "Another app keeps the values now.");
    return own;
  };
  const itemOf = (itemId: string): VaultItem => {
    const item = vault?.snapshot().items.find(({ id }) => id === itemId);
    if (!item) throw new Refusal("vaultNotFound", "There is no such item.");
    return item;
  };
  const loginOf = (itemId: string): Extract<VaultItem, { kind: "login" }> => {
    const item = itemOf(itemId);
    if (item.kind !== "login") throw new Refusal("vaultInvalid", "Only a web login has one-time codes.");
    return item;
  };

  const run = async (service: VaultService, command: VaultHostValuesCommand): Promise<Frame> => {
    const result = { type: "vaultHostValuesResult", commandId: command.id };
    switch (command.type) {
      case "replaceVaultItemValue":
        await service.replaceItemValue(command.itemId, command.value);
        return result;
      case "getVaultValuePresence": {
        await holder().lookAgain();
        const presence = holder().presence(service.snapshot().items);
        if (!presence) throw new Refusal("vaultKeychainFailed", "The secret store could not be looked at.");
        return { ...result, ...presence };
      }
      case "registerVaultOtp": {
        const { id, otp } = loginOf(command.itemId);
        const totp = parseVaultTotp(command.key);
        if (typeof totp === "string") throw new Refusal(...KEY_PROBLEMS[totp]);
        // A login whose key was lost keeps the settings it has.
        const isKept = await holder().keepOtpKey(id, vaultTotpLink(totp), () => { if (!otp) service.updateItem(id, { otp: {} }); });
        if (!isKept) throw new Refusal("vaultKeychainFailed", "Picky could not keep the one-time code's key.");
        return result;
      }
      case "getVaultOtpHandover": {
        const { name, target } = loginOf(command.itemId);
        return { ...result, text: vaultOtpHandover({ itemName: name, hosts: target.hosts, language: command.language }) };
      }
      case "revealVaultItemValue": {
        const item = itemOf(command.itemId);
        if (!command.isUserVerified) throw new Refusal("vaultUserCheckRequired", "The user has to be verified before a value is shown.");
        const read = await holder().readForUser(item);
        if (!read) throw new Refusal("vaultKeychainFailed", "The value could not be read.");
        port.log?.("vault value given to the user", { itemId: item.id, purpose: command.purpose });
        return { type: "vaultItemValue", commandId: command.id, itemId: item.id, ...read };
      }
    }
  };

  const handle = async (command: VaultHostValuesCommand, capability: string): Promise<void> => {
    try {
      if (!vault || !registered.has(capability)) throw new Refusal("vaultHostValuesNotRegistered", "The Vault's values are managed on the computer that keeps them.");
      const answer = await run(vault, command);
      if (port.stopped()) return;
      // It may have registered as another kind of client meanwhile.
      if (!registered.has(capability)) throw new Refusal("vaultHostValuesNotRegistered", "The Vault's values are managed on the computer that keeps them.");
      port.send(answer);
      port.send({ type: "ack", commandId: command.id });
    } catch (error) {
      if (port.stopped()) return;
      // Never another error's own text: it could hold a part of the value.
      const { code, message } = error instanceof Refusal || error instanceof VaultError ? error : new Refusal("vaultWriteFailed", "The Vault could not apply the command.");
      port.sendError(command.id, code, message);
    }
  };

  const protocol = (capability: string, types: ReadonlySet<string>, notRegisteredCode: VaultHostValuesErrorCode): HostProtocol => ({
    capability,
    types,
    notRegisteredCode,
    schema: VaultHostValuesCommandSchema,
    served: vault?.hasHostHolder === true,
    attach: (registration) => {
      if (isRemoteRegistration(registration)) registered.delete(capability);
      else registered.add(capability);
    },
    detach: () => { registered.delete(capability); },
    handle: (command) => void handle(command as VaultHostValuesCommand, capability),
  });
  return [
    protocol(VAULT_HOST_VALUES_CAPABILITY, VAULT_HOST_VALUES_COMMAND_TYPES, "vaultHostValuesNotRegistered"),
    protocol(VAULT_REVEAL_CAPABILITY, VAULT_REVEAL_COMMAND_TYPES, "vaultRevealNotRegistered"),
  ];
}
