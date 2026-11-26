import { Option, type Command } from "commander";
import type { EventEnvelope } from "../protocol.js";
import type { CliDeps } from "./cli-deps.js";
import { refuseRemoteCaller } from "./mac-origin.js";
import { PickyCliServerError } from "./ws-client.js";

/** `picky mcp-*`: the MCP servers in Pi's global mcp.json, as Hub > Integrations manages them. */

type McpServerListEvent = Extract<EventEnvelope, { type: "mcpServerList" }>;
type McpOperationEvent = Extract<EventEnvelope, { type: "mcpServerOperationCompleted" }>;

/** Signing in waits for the user to finish in the browser. */
const MCP_SIGN_IN_TIMEOUT_MS = 300_000;
const MCP_OPERATION_TIMEOUT_MS = 30_000;

export function formatMcpServerList(event: McpServerListEvent): string {
  const lines = [`# config=${event.configPath ?? "unknown"} servers=${event.servers.length}`];
  for (const server of event.servers) {
    const state = server.enabled ? server.state : "disabled";
    lines.push(`${server.name}\tstate=${state}\tscope=${server.pickyScope}\ttools=${server.tools.length}\t${server.transport}`);
    if (server.error && server.state !== "connected") lines.push(`  error: ${server.error}`);
  }
  for (const error of event.configErrors) lines.push(`# config error: ${error}`);
  return `${lines.join("\n")}\n`;
}

function matchOperation(event: EventEnvelope, commandId: string): McpOperationEvent | null {
  return event.type === "mcpServerOperationCompleted" && event.requestId === commandId ? event : null;
}

export function registerMcpCommands(program: Command, deps: CliDeps): void {
  const run = deps.run;

  const listServers = async (): Promise<McpServerListEvent> => {
    const event = await deps.send({ type: "listMcpServers" }, (candidate, id) => (candidate.type === "mcpServerList" && candidate.commandId === id ? candidate : null), { timeoutMs: 120_000 });
    if (!event.ok) throw new PickyCliServerError("mcp_list_failed", event.errorMessage ?? "Could not list MCP servers");
    return event;
  };

  /**
   * Sends one server operation and prints the result; a refused operation exits 1 after printing it with --json. The JSON is the
   * daemon's event with `schemaVersion: 1` first, except for `mcp-add`, which has always printed the event as it came.
   */
  const operate = async (command: { type: string; name: string; [key: string]: unknown }, json: boolean | undefined, fallbackCode: string, fallbackMessage: string, done: string, timeoutMs = MCP_OPERATION_TIMEOUT_MS): Promise<void> => {
    const event = await deps.send(command, matchOperation, { timeoutMs });
    if (json) deps.write(`${JSON.stringify(command.type === "addMcpServer" ? event : { schemaVersion: 1, ...event }, null, 2)}\n`);
    if (!event.ok) throw new PickyCliServerError(event.errorCode ?? fallbackCode, event.errorMessage ?? fallbackMessage);
    if (!json) deps.write(`${done}\n`);
  };

  program
    .command("mcp-list")
    .description("List the MCP servers in Pi's global mcp.json with their connection state. Connecting to every server can take a while.")
    .option("--json", "Emit the raw listing JSON to stdout")
    .action(async (options: { json?: boolean }) => {
      await run(async () => {
        const event = await listServers();
        if (options.json) {
          deps.write(`${JSON.stringify({ configPath: event.configPath, servers: event.servers, configErrors: event.configErrors }, null, 2)}\n`);
          return;
        }
        deps.write(formatMcpServerList(event));
      });
    });

  program
    .command("mcp-add <name> <config-json>")
    .description("Add one MCP server to Pi's global mcp.json. <config-json> is the server's own entry, such as {\"url\":\"https://...\"} or {\"command\":\"npx\",\"args\":[...]}. Running Picky sessions pick it up automatically.")
    .addOption(new Option("--scope <scope>", "Who may use the server: all (the main agent and every Pickle) or main (the main agent only)").choices(["all", "main"]).default("all"))
    .option("--json", "Emit the raw result JSON to stdout")
    .addHelpText("after", `
Examples:
  $ picky mcp-add sentry '{"url":"https://mcp.sentry.dev/mcp"}'
  $ picky mcp-add context7 '{"command":"npx","args":["-y","@upstash/context7-mcp"]}'
  $ picky mcp-add notes '{"url":"https://notes.example/mcp"}' --scope main
`)
    .action(async (name: string, configJson: string, options: { json?: boolean; scope: "all" | "main" }) => {
      await run(() => operate(
        { type: "addMcpServer", name, configJson, pickyScope: options.scope },
        options.json,
        "mcp_add_failed",
        `Could not add MCP server "${name}"`,
        `Added MCP server "${name}" (scope=${options.scope}). Running sessions reload it automatically; run \`picky mcp-list\` to check the connection.`,
      ));
    });

  program
    .command("mcp-remove <name>")
    .description("Remove one MCP server from Pi's global mcp.json. Without --yes it only says what it would remove.")
    .option("--yes", "Remove it")
    .option("--json", "Emit { schemaVersion: 1, ...the daemon's result } to stdout")
    .addHelpText("after", `
mcp.json is Pi's own file: the server goes away for Pi in the terminal too, not only for Picky.
To keep it but stop using it, use \`picky mcp-disable <name>\`.
`)
    .action(async (name: string, options: { yes?: boolean; json?: boolean }) => {
      await run(async () => {
        if (!options.yes) {
          if (!(await listServers()).servers.some((server) => server.name === name)) {
            const errorMessage = `No MCP server named "${name}" in mcp.json`;
            if (options.json) deps.write(`${JSON.stringify({ schemaVersion: 1, name, removed: false, errorCode: "notFound", errorMessage }, null, 2)}\n`);
            deps.fail(errorMessage, 1);
          }
          if (options.json) deps.write(`${JSON.stringify({ schemaVersion: 1, name, removed: false, needsConfirmation: true }, null, 2)}\n`);
          else deps.write(`Would remove MCP server "${name}" from Pi's shared mcp.json (Pi in the terminal uses it too). Run again with --yes to remove it.\n`);
          return;
        }
        await operate({ type: "removeMcpServer", name }, options.json, "mcp_remove_failed", `Could not remove MCP server "${name}"`, `Removed MCP server "${name}" from mcp.json.`);
      });
    });

  for (const [command, enabled] of [["mcp-enable", true], ["mcp-disable", false]] as const) {
    program
      .command(`${command} <name>`)
      .description(enabled
        ? "Turn an MCP server in mcp.json on again, so Picky sessions connect to it."
        : "Turn an MCP server in mcp.json off without removing it: Picky sessions stop using it.")
      .option("--json", "Emit { schemaVersion: 1, ...the daemon's result } to stdout")
      .action(async (name: string, options: { json?: boolean }) => {
        await run(() => operate(
          { type: "updateMcpServer", name, enabled },
          options.json,
          "mcp_update_failed",
          `Could not ${enabled ? "enable" : "disable"} MCP server "${name}"`,
          `${enabled ? "Enabled" : "Disabled"} MCP server "${name}". Running sessions reload it automatically.`,
        ));
      });
  }

  program
    .command("mcp-scope <name> <scope>")
    .description("Choose who may use an MCP server: all (the main agent and every Pickle) or main (the main agent only).")
    .option("--json", "Emit { schemaVersion: 1, ...the daemon's result } to stdout")
    .action(async (name: string, scope: string, options: { json?: boolean }) => {
      await run(async () => {
        if (scope !== "all" && scope !== "main") deps.fail("<scope> must be all or main", 64);
        await operate({ type: "updateMcpServer", name, pickyScope: scope }, options.json, "mcp_update_failed", `Could not change the scope of MCP server "${name}"`, `MCP server "${name}" scope=${scope}.`);
      });
    });

  program
    .command("mcp-login <name>")
    .description("Sign in to an MCP server that asks for it. Picky opens the server's authorization page in the browser and waits up to 5 minutes for the sign-in to finish. Refused for a request that began on the phone, and inside a Picky session with no binding to ask with.")
    .option("--json", "Emit { schemaVersion: 1, ...the daemon's result } to stdout")
    .action(async (name: string, options: { json?: boolean }) => {
      await run(async () => {
        await refuseRemoteCaller(deps, "the sign-in page was not opened");
        process.stderr.write(`picky: opening the sign-in page of "${name}" in the browser; finish it there (waiting up to 5 minutes)\n`);
        await operate({ type: "signInMcpServer", name }, options.json, "mcp_sign_in_failed", `Could not sign in to MCP server "${name}"`, `Signed in to MCP server "${name}".`, MCP_SIGN_IN_TIMEOUT_MS);
      });
    });

  program
    .command("mcp-logout <name>")
    .description("Sign out of an MCP server: Picky forgets its stored sign-in.")
    .option("--json", "Emit { schemaVersion: 1, ...the daemon's result } to stdout")
    .action(async (name: string, options: { json?: boolean }) => {
      await run(() => operate({ type: "signOutMcpServer", name }, options.json, "mcp_sign_out_failed", `Could not sign out of MCP server "${name}"`, `Signed out of MCP server "${name}".`));
    });
}
