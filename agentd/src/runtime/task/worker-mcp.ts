/**
 * Private extension loaded into every Picky Task worker process: MCP with the main agent's server
 * scope and Picky's credential store.
 *
 * Workers start the bundled Pi CLI with `--no-mcp`, because the CLI's built-in MCP would use Pi's
 * default credential store, which moves OAuth entries and signs an older Pi CLI out (see
 * `picky-mcp-credentials.ts`). The CLI's codemode and tool_search stay loaded and inactive; this
 * extension activates them when a server's tools need them, as the built-in would.
 *
 * A Task is the main agent's own work shown in its conversation, so it reaches every server the main
 * agent reaches, including servers limited to the main agent.
 */
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { pickyMcpServerExtension } from "../picky-mcp.js";

export default async function pickyTaskWorkerMcp(pi: ExtensionAPI): Promise<void> {
  const mcp = await pickyMcpServerExtension("main", getAgentDir());
  await mcp(pi);
}
