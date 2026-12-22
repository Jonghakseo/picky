/**
 * Pi's first-party MCP support, wired into Picky's SDK runtimes.
 *
 * SDK sessions do not load Pi's built-in extensions, so Picky adds the MCP, codemode, and
 * tool_search extensions itself. Servers come from Pi's own `mcp.json` (global, or a trusted
 * project), so a server configured for Pi works in Picky too.
 *
 * Picky adds one key of its own to a server entry: `"pickyScope": "main"` limits the server to
 * the main Picky agent and the Tasks it runs. Without it, the main agent, its Tasks, and every
 * Pickle connect to the server. Pi
 * validates server entries without rejecting unknown keys and keeps them when it edits the file.
 *
 * The config helpers and `pi mcp` command runner are not exported from the package root, so they
 * are loaded from the SDK's dist next to its entry point. `mcpNamespace` is a public export of
 * `@earendil-works/pi-mcp` since Pi 1.5.1; it is read from the copy the SDK itself resolves, so the
 * names always match the SDK's. `picky-mcp.test.ts` fails when an SDK update moves them.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  type ExtensionContext,
  type ExtensionFactory,
  type InlineExtension,
  type LoadedMcpConfig,
  type McpServerConfig,
} from "@earendil-works/pi-coding-agent";
import { logAgentd } from "../local-log.js";
import { mcpServerSummariesPath, rememberMcpServerSummaries, withRememberedSummaries, type ConnectedServerInstructions } from "./mcp-server-summaries.js";
import { createPickyMcpCredentials, type PickyMcpCredentials } from "./picky-mcp-credentials.js";

export const PICKY_MCP_SCOPE_KEY = "pickyScope";
/** `all`: the main agent and every Pickle. `main`: the main Picky agent only. */
export type PickyMcpScope = "all" | "main";
export type PickyMcpRuntimeTarget = "main" | "pickle";

export function pickyMcpScope(config: unknown): PickyMcpScope {
  return typeof config === "object" && config !== null && (config as Record<string, unknown>)[PICKY_MCP_SCOPE_KEY] === "main" ? "main" : "all";
}

/** Drops servers the target runtime must not connect to. The main agent keeps every server. */
export function filterMcpConfigForTarget(loaded: LoadedMcpConfig, target: PickyMcpRuntimeTarget): LoadedMcpConfig {
  if (target === "main") return loaded;
  return { ...loaded, servers: loaded.servers.filter((server) => pickyMcpScope(server.config) === "all") };
}

export interface PiMcpInternals {
  loadMcpConfig(options: { agentDir: string; cwd: string; projectTrusted: boolean }): LoadedMcpConfig;
  addMcpServerConfig(path: string, name: string, config: McpServerConfig): boolean;
  removeMcpServerConfig(path: string, name: string): boolean;
  updateMcpServerConfig(path: string, name: string, patch: { enabled?: boolean }): void;
  /** Returns the server config, or an error message. */
  validateMcpServerConfig(name: string, value: unknown): McpServerConfig | string;
  /** `mcp__<server>` with `-` replaced by `_`, as in tool names and `mcp-auth.json` keys. */
  mcpNamespace(server: string): string;
  /** The locked JSON file backend of `auth.json` and `mcp-auth.json`. */
  FileAuthStorageBackend: new (path: string) => FileAuthStorageBackend;
  // `credentials` is required: Pi 1.0's default store migrates URL keys and would sign an older CLI out.
  // `signal` cancels a `login`; it comes from Picky's patch to the SDK (patches/pi-coding-agent@1.11.0.patch).
  runMcpCommand(args: string[], options: { cwd: string; agentDir: string; credentials: PickyMcpCredentials; signal?: AbortSignal; log?: (line: string) => void; error?: (line: string) => void }): Promise<number>;
}

export interface FileAuthStorageBackend {
  withLock<T>(fn: (current: string | undefined) => { result: T; next?: string }): T;
}

let internals: Promise<PiMcpInternals> | undefined;

export function loadPiMcpInternals(): Promise<PiMcpInternals> {
  internals ??= (async () => {
    const sdkRoot = packageRoot("@earendil-works/pi-coding-agent", createRequire(import.meta.url));
    const dist = join(sdkRoot, "dist");
    const load = async (path: string) => await import(pathToFileURL(join(dist, path)).href) as Record<string, unknown>;
    const [config, servers, cli, auth, mcp] = await Promise.all([
      load("./extensions/mcp/config.js"),
      load("./core/mcp-servers.js"),
      load("./extensions/mcp/cli.js"),
      load("./core/auth-storage.js"),
      importPackageEntry(packageRoot("@earendil-works/pi-mcp", createRequire(join(sdkRoot, "package.json")))),
    ]);
    const loaded: Record<keyof PiMcpInternals, unknown> = {
      loadMcpConfig: config.loadMcpConfig,
      addMcpServerConfig: config.addMcpServerConfig,
      removeMcpServerConfig: config.removeMcpServerConfig,
      updateMcpServerConfig: config.updateMcpServerConfig,
      validateMcpServerConfig: servers.validateMcpServerConfig,
      mcpNamespace: mcp.mcpNamespace,
      FileAuthStorageBackend: auth.FileAuthStorageBackend,
      runMcpCommand: cli.runMcpCommand,
    };
    const missing = Object.entries(loaded).filter(([, value]) => typeof value !== "function").map(([name]) => name);
    if (missing.length > 0) throw new Error(`Pi SDK MCP internals moved: ${missing.join(", ")}`);
    // Every member is a function (checked above); their signatures are Pi internals that only
    // the TypeScript declarations above describe.
    return loaded as PiMcpInternals;
  })();
  internals.catch(() => { internals = undefined; });
  return internals;
}

/** A module of the SDK's dist that its package entry does not export, such as `./core/auth-storage.js`. */
export async function loadPiSdkDistModule(path: string): Promise<Record<string, unknown>> {
  const sdkRoot = packageRoot("@earendil-works/pi-coding-agent", createRequire(import.meta.url));
  return await import(pathToFileURL(join(sdkRoot, "dist", path)).href) as Record<string, unknown>;
}

/**
 * The package's `exports` hide its dist files, and `require.resolve` cannot resolve an import-only
 * package, so look the package up where Node would from `require`'s location.
 */
function packageRoot(name: string, require: NodeJS.Require): string {
  for (const dir of require.resolve.paths(name) ?? []) {
    const root = join(dir, name);
    if (existsSync(join(root, "package.json"))) return realpathSync(root);
  }
  throw new Error(`Cannot find ${name}`);
}

/** Imports the package's public `.` entry (its `import` condition). */
async function importPackageEntry(root: string): Promise<Record<string, unknown>> {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { exports?: { "."?: { import?: unknown } } };
  const entry = manifest.exports?.["."]?.import;
  if (typeof entry !== "string") throw new Error(`${root} has no import entry`);
  return await import(pathToFileURL(join(root, entry)).href) as Record<string, unknown>;
}

export function globalMcpConfigPath(agentDir: string): string {
  return join(agentDir, "mcp.json");
}

/**
 * The extensions the Pi CLI loads as built-ins for MCP. They are replaceable like the CLI's, so a
 * user extension that registers `/mcp` (for example `pi-mcp-adapter`) takes over instead of
 * conflicting. `codemode` and `tool_search` stay inactive until an MCP server needs them.
 */
export async function pickyMcpExtensions(target: PickyMcpRuntimeTarget, agentDir: string): Promise<InlineExtension[]> {
  return [
    { name: "codemode", factory: createCodemodeExtension(), replaceable: true, hidden: true },
    { name: "tool-search", factory: createToolSearchExtension(), replaceable: true, hidden: true },
    { name: "mcp", factory: await pickyMcpServerExtension(target, agentDir), replaceable: true, hidden: true },
  ];
}

/**
 * The MCP extension alone, with the target's server scope and Picky's credential store. Task workers
 * load it next to the Pi CLI's own codemode and tool_search, which it activates.
 */
export async function pickyMcpServerExtension(target: PickyMcpRuntimeTarget, agentDir: string): Promise<ExtensionFactory> {
  const internals = await loadPiMcpInternals();
  const { loadMcpConfig, mcpNamespace } = internals;
  const credentials = createPickyMcpCredentials(agentDir, internals);
  const summaries = mcpServerSummariesPath(agentDir);
  return (pi) => {
    /** The session's servers as `mcp.json` has them, to tell which summaries are the servers' own words. */
    let configured: LoadedMcpConfig["servers"] = [];
    const loadConfig = (ctx: ExtensionContext): LoadedMcpConfig => {
      const loaded = filterMcpConfigForTarget(loadMcpConfig({ agentDir, cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted() }), target);
      configured = loaded.servers;
      // A server's line in the system prompt is the same before and after it connects (`mcp-server-summaries.ts`).
      return withRememberedSummaries(loaded, summaries);
    };
    const result = createMcpExtension({ loadConfig, credentials })(pi);
    // Pi keeps a connected server's instructions on the namespace of its tools. Read them when a run starts and
    // ends, so what a server said is on disk before the next session loads its servers.
    const remember = () => {
      try {
        rememberMcpServerSummaries(summaries, configured, connectedServerInstructions(pi.getAllTools(), configured, mcpNamespace));
      } catch (error) {
        logAgentd("mcp server summaries not saved", { error: error instanceof Error ? error.message : String(error) });
      }
    };
    pi.on("before_agent_start", () => { remember(); return undefined; });
    pi.on("agent_end", remember);
    return result;
  };
}

/** The instructions of each configured server that has connected, read from the namespaces of the registered tools. */
export function connectedServerInstructions(
  tools: ReadonlyArray<{ namespace?: { name: string; instructions?: string } }>,
  servers: LoadedMcpConfig["servers"],
  mcpNamespace: (server: string) => string,
): ConnectedServerInstructions[] {
  const byNamespace = new Map<string, string>();
  for (const tool of tools) {
    if (tool.namespace?.instructions) byNamespace.set(tool.namespace.name, tool.namespace.instructions);
  }
  return servers.flatMap((server) => {
    const instructions = byNamespace.get(mcpNamespace(server.name));
    return instructions ? [{ name: server.name, instructions }] : [];
  });
}
