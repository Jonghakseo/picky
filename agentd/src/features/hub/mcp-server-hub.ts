import { McpConfigWatcher } from "../../application/mcp-config-watcher.js";
import type { EventPayload } from "../slice-contract.js";
import type { HubFeatureContext, McpServerAdminPort, McpServerProposalsPort } from "./handlers.js";

/** The proposals the primary daemon keeps, as the hub needs them. Implemented by `application/mcp-server-proposals.ts`. */
export type McpServerHubProposals = McpServerProposalsPort & { onChange(listener: () => void): () => void };

export interface McpServerHubOptions {
  admin: McpServerAdminPort & { readonly configPath: string };
  /** Primary-only: MCP server changes the main agent proposed. */
  proposals?: McpServerHubProposals;
  /** Primary-only, so one change to `mcp.json` is announced once. */
  watchConfig: boolean;
  /** Notion's card reads `mcp.json`, so a change there can change the card. */
  announceNotion: boolean;
  broadcast: (event: EventPayload) => void;
}

/**
 * The daemon side of the Hub's MCP servers: the `mcp.json` admin, the watcher that announces every
 * change to the file (`mcpServersChanged`), and the main agent's proposals (`mcpServerProposalsChanged`).
 */
export class McpServerHub {
  private readonly watcher?: McpConfigWatcher;

  constructor(private readonly options: McpServerHubOptions) {
    if (options.watchConfig) {
      this.watcher = new McpConfigWatcher({
        configPath: () => options.admin.configPath,
        onChange: () => {
          options.broadcast({ type: "mcpServersChanged" });
          if (options.announceNotion) options.broadcast({ type: "connectorsChanged", connectorId: "notion" });
        },
      });
    }
    options.proposals?.onChange(() => {
      options.broadcast({ type: "mcpServerProposalsChanged", proposals: options.proposals?.list() ?? [] });
    });
  }

  start(): void {
    this.watcher?.start();
  }

  stop(): void {
    this.watcher?.stop();
  }

  /** Announces a write this daemon made without waiting for the file system watcher. */
  written(): void {
    this.watcher?.check();
  }

  handlerContext(): Pick<HubFeatureContext, "mcpServers" | "proposals" | "mcpConfigWritten"> {
    return {
      mcpServers: this.options.admin,
      ...(this.options.proposals ? { proposals: this.options.proposals } : {}),
      mcpConfigWritten: () => { this.written(); },
    };
  }
}
