import { PLUGIN_CATALOG_CAPABILITY, PLUGIN_CATALOG_COMMAND_TYPES, PluginCatalogCommandSchema, type PluginCatalogCommand } from "./plugin-catalog-protocol.js";
import type { PluginCatalogClient, PluginCatalogService } from "./plugin-catalog-service.js";
import type { HostProtocol } from "./session-relay.js";

/** One session connection's side of the Host's plugin catalog. */
export function pluginCatalogProtocol(service: PluginCatalogService | undefined, port: { send(body: Record<string, unknown>): void; sendError(commandId: string, code: string, message: string): void }): HostProtocol {
  const client: PluginCatalogClient = {
    sendPluginCatalogSnapshot: (snapshot, commandId) => port.send({ type: "pluginCatalogSnapshot", ...(commandId ? { commandId } : {}), ...snapshot }),
    sendPluginCatalogResult: (commandId, result) => port.send({ type: "pluginCatalogResult", commandId, result }),
    sendPluginFilesChanged: (names) => port.send({ type: "pluginFilesChanged", names }),
    ackPluginCatalogCommand: (commandId) => port.send({ type: "ack", commandId }),
    failPluginCatalogCommand: (commandId, code, message) => port.sendError(commandId, code, message),
  };
  return {
    capability: PLUGIN_CATALOG_CAPABILITY,
    types: PLUGIN_CATALOG_COMMAND_TYPES,
    notRegisteredCode: "pluginCatalogNotRegistered",
    schema: PluginCatalogCommandSchema,
    served: service !== undefined,
    attach: () => service?.attach(client),
    detach: () => service?.detach(client),
    handle: (command) => void service?.handle(client, command as PluginCatalogCommand),
  };
}
