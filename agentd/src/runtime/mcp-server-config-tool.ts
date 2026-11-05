import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { McpServerProposal, McpServerProposalInput } from "../application/mcp-server-proposals.js";
import { MCP_SECRET_MASK } from "../domain/mcp-server-config.js";

/** What the tool needs. Implemented by `application/mcp-server-proposals.ts` with the server names from `mcp.json`. */
export interface McpServerConfigToolPort {
  /** Every global server's entry, secrets masked. */
  servers(): Record<string, Record<string, unknown>>;
  propose(input: McpServerProposalInput): Promise<McpServerProposal>;
}

// Must not start with `mcp_`: Anthropic bills a Claude subscription request whose tools include such a
// name as extra usage, so with no extra usage left every main turn failed with a 400 (2026-11-05,
// guarded in scripts/check-architecture-rules.js).
export const MANAGE_MCP_SERVERS_TOOL = "manage_mcp_servers";

type ToolText = { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown> };
const result = (text: string, details: Record<string, unknown> = {}): ToolText => ({ content: [{ type: "text", text }], details });

const Params = Type.Object({
  action: Type.Union([Type.Literal("get"), Type.Literal("propose")], {
    description: "get: read the configured servers (or one by name), secrets masked. propose: show the user a new or changed server entry to approve in Picky.",
  }),
  name: Type.Optional(Type.String({ description: "Server name: letters, digits, _ and -. For propose, an existing name changes that server; a new name adds one." })),
  config: Type.Optional(Type.Record(Type.String(), Type.Unknown(), {
    description: "propose: the whole mcp.json entry. stdio: { command, args, env? }. Remote: { url, headers? }. Do not put real credentials here; list them in secrets.",
  })),
  secrets: Type.Optional(Type.Array(Type.Object({
    path: Type.String({ description: "env.NAME or headers.NAME" }),
    hint: Type.Optional(Type.String({ description: "What the value is and where the user creates it, in the user's language, one sentence." })),
    template: Type.Optional(Type.String({ description: "Header text around the value, such as \"Bearer {secret}\". Omit for a bare value." })),
  }), { description: "propose: every credential the user must type. Picky asks for them in its own field and never sends them to you." })),
  summary: Type.Optional(Type.String({ description: "propose: one or two sentences in the user's language about what this connects or changes." })),
  source: Type.Optional(Type.String({ description: "propose: URL of the official documentation the entry follows." })),
});

/**
 * `manage_mcp_servers`: reads Pi's global MCP servers with their secrets masked and proposes a new or
 * changed entry. The proposal appears in Picky's Hub; nothing is written until the user approves it,
 * types any secrets there, and Picky has connected to the server.
 */
export function createMcpServerConfigTool(port: McpServerConfigToolPort): ToolDefinition {
  return defineTool({
    name: MANAGE_MCP_SERVERS_TOOL,
    label: "MCP server config",
    description:
      "Read the MCP servers Picky connects to, with secrets masked, or propose adding or changing one. A proposal is shown to the user in Picky for approval; Picky writes it, asks the user for credentials in its own field, and connects to check it. You cannot write mcp.json yourself.",
    promptSnippet: "manage_mcp_servers: read MCP servers (secrets masked) or propose adding/changing one for the user to approve.",
    promptGuidelines: [
      "Use manage_mcp_servers when the user asks to connect, add, or change an MCP server. Do not edit mcp.json with other tools.",
      "Before proposing a new server, find the service's official MCP documentation and follow it; put its URL in source. Prefer the service's remote server with browser sign-in (an url without an Authorization header) when it offers one.",
      `Never write a credential into config or ask for it in chat. List it in secrets; Picky asks the user for it. A value shown as ${MCP_SECRET_MASK} keeps the stored secret, so leave it as it is when changing other fields.`,
      "For a change, call get first and propose the whole entry with only the requested parts changed, under the same name.",
      "After proposing, tell the user in one short sentence that it is ready to review in Picky. When the user reports that a proposal failed to connect, read the error, fix the entry, and propose again under the same name.",
    ],
    parameters: Params,
    execute: async (_toolCallId, params) => {
      try {
        if (params.action === "get") {
          const servers = port.servers();
          if (params.name) {
            const config = servers[params.name];
            if (!config) return result(`No MCP server named "${params.name}". Servers: ${Object.keys(servers).join(", ") || "none"}.`);
            return result(JSON.stringify({ [params.name]: config }, null, 2), { name: params.name });
          }
          return result(Object.keys(servers).length > 0 ? JSON.stringify(servers, null, 2) : "No MCP servers are configured.", { count: Object.keys(servers).length });
        }
        if (!params.name?.trim()) throw new Error("name is required to propose");
        if (!params.config) throw new Error("config is required to propose");
        if (!params.summary?.trim()) throw new Error("summary is required to propose");
        const proposal = await port.propose({
          name: params.name.trim(),
          config: params.config,
          summary: params.summary,
          ...(params.secrets ? { secrets: params.secrets } : {}),
          ...(params.source ? { source: params.source } : {}),
        });
        const verb = proposal.kind === "update" ? "change to" : "new server";
        return result(
          `Proposed the ${verb} "${proposal.name}". The user reviews it in Picky's Hub, types any secrets there, and Picky connects to check it. Nothing is saved until then.`,
          { proposalId: proposal.id, name: proposal.name, kind: proposal.kind },
        );
      } catch (error) {
        return { ...result(error instanceof Error ? error.message : String(error), { error: true }), isError: true };
      }
    },
  });
}
