import { PICKLE_FOLDERS_CAPABILITY, PICKLE_FOLDERS_COMMAND_TYPES, PickleFoldersCommandSchema, type PickleFoldersCommand } from "./pickle-folders-protocol.js";
import { frequentFolders } from "./pickle-folders-policy.js";
import type { PickleFoldersClient, PickleFoldersService } from "./pickle-folders-service.js";
import type { HostProtocol } from "./session-relay.js";

/** One session connection's side of the Host's recent and pinned Pickle folders. */
export function pickleFoldersProtocol(service: PickleFoldersService | undefined, port: { send(body: Record<string, unknown>): void; sendError(commandId: string, code: string, message: string): void }): HostProtocol {
  const client: PickleFoldersClient = {
    sendPickleFoldersSnapshot: (snapshot, commandId) => port.send({
      type: "pickleFoldersSnapshot",
      ...(commandId ? { commandId } : {}),
      revision: snapshot.revision,
      seeded: snapshot.seeded,
      pinned: snapshot.folders.pinned,
      recent: snapshot.folders.recent,
      frequent: frequentFolders(snapshot.folders, Date.now()),
    }),
    ackPickleFoldersCommand: (commandId) => port.send({ type: "ack", commandId }),
    failPickleFoldersCommand: (commandId, code, message) => port.sendError(commandId, code, message),
  };
  return {
    capability: PICKLE_FOLDERS_CAPABILITY,
    types: PICKLE_FOLDERS_COMMAND_TYPES,
    notRegisteredCode: "pickleFoldersNotRegistered",
    schema: PickleFoldersCommandSchema,
    served: service !== undefined,
    attach: () => service?.attach(client),
    detach: () => service?.detach(client),
    handle: (command) => void service?.handle(client, command as PickleFoldersCommand),
  };
}
