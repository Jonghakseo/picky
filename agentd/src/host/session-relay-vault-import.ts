import { HiddenText } from "./vault-import-hidden.js";
import { VAULT_IMPORT_CAPABILITY, VAULT_IMPORT_COMMAND_TYPES, VaultImportCommandSchema, type VaultImportCommand } from "./vault-import-protocol.js";
import { VaultImport, VaultImportError } from "./vault-import-service.js";
import type { VaultService } from "./vault-service.js";
import { isRemoteRegistration } from "./session-relay-meetings.js";
import type { LogField } from "../local-log.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

export interface RelayVaultImportPort {
  send(body: Frame): void;
  sendError(commandId: string, code: string, message: string): void;
  log?: ((event: string, fields?: Record<string, LogField>) => void) | undefined;
}

/**
 * One session connection's side of importing logins from a file. A phone's connection cannot run one: it would name a file of this
 * computer. Every command is answered with its `ack` once it was taken; how the import goes on comes as `vaultImportUpdated`.
 */
export function vaultImportProtocol(vault: VaultService | undefined, port: RelayVaultImportPort): HostProtocol {
  let isLocal = false;
  const current = vault && new VaultImport({
    vault: {
      items: () => vault.snapshot().items,
      createItems: (drafts) => vault.createItems(drafts),
      removeItems: (itemIds) => vault.removeItems(itemIds),
      readPassword: async (itemId) => new HiddenText(await vault.readLoginPassword(itemId)),
      keepPassword: (itemId, password) => vault.keepLoginPassword(itemId, password.reveal()),
      canKeepValues: () => vault.canKeepValues,
    },
    send: (state) => port.send({ type: "vaultImportUpdated", state }),
    log: port.log,
  });

  const run = (command: VaultImportCommand): void => {
    if (!isLocal) throw new VaultImportError("vaultImportNotRegistered", "Logins are imported on the computer that holds the file.");
    switch (command.type) {
      case "readVaultImportFile": return current?.read(command.path);
      case "startVaultImport": return current?.start(command);
      case "resetVaultImport": return current?.reset();
      case "closeVaultImport": return current?.close();
    }
  };
  return {
    capability: VAULT_IMPORT_CAPABILITY,
    types: VAULT_IMPORT_COMMAND_TYPES,
    notRegisteredCode: "vaultImportNotRegistered",
    schema: VaultImportCommandSchema,
    served: vault !== undefined,
    attach: (registration) => { isLocal = !isRemoteRegistration(registration); },
    detach: () => current?.close(),
    handle: (parsed) => {
      const command = parsed as VaultImportCommand;
      try {
        run(command);
      } catch (error) {
        const refusal = error instanceof VaultImportError ? error : new VaultImportError("vaultInvalid", "The import could not go on.");
        port.sendError(command.id, refusal.code, refusal.message);
        return;
      }
      port.send({ type: "ack", commandId: command.id });
    },
  };
}
