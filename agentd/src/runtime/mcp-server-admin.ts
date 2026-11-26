/**
 * Manages the servers in Pi's global `mcp.json` for the Hub. Status and sign-in reuse Pi's own
 * `pi mcp list --json` and `pi mcp login` implementations, run in-process, so they stay in step
 * with how sessions connect.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { maskMcpServerConfig, restoreMaskedValues } from "../domain/mcp-server-config.js";
import { createPickyMcpCredentials } from "./picky-mcp-credentials.js";
import {
  PICKY_MCP_SCOPE_KEY,
  globalMcpConfigPath,
  loadPiMcpInternals,
  pickyMcpScope,
  type PiMcpInternals,
  type PickyMcpScope,
} from "./picky-mcp.js";

export type McpServerState = "disabled" | "connecting" | "connected" | "disconnected" | "needs-auth" | "failed" | "closed";

export interface McpServerSummary {
  name: string;
  pickyScope: PickyMcpScope;
  enabled: boolean;
  exposure: string;
  transport: string;
  state: McpServerState;
  tools: string[];
  error?: string;
  /** HTTP servers without an Authorization header sign in with OAuth. */
  usesOAuth: boolean;
  /** The entry as `mcp.json` holds it, secret-looking `env`/`headers` values masked, Picky's scope key left out. */
  configJson?: string;
}

export interface McpServerListing {
  configPath: string;
  servers: McpServerSummary[];
  configErrors: string[];
}

export type McpServerOperationErrorCode = "duplicate" | "invalid" | "notFound" | "cancelled";

export class McpServerOperationError extends Error {
  constructor(message: string, readonly code?: McpServerOperationErrorCode) {
    super(message);
  }
}

interface ListReport {
  name: string;
  scope: string;
  enabled: boolean;
  exposure: string;
  transport: string;
  state: McpServerState;
  tools: string[];
  error?: string;
}

const SERVER_STATES = new Set<McpServerState>(["disabled", "connecting", "connected", "disconnected", "needs-auth", "failed", "closed"]);

export interface McpServerAdminOptions {
  getAgentDir?: () => string;
  loadInternals?: () => Promise<PiMcpInternals>;
}

export class McpServerAdmin {
  private readonly agentDir: () => string;
  private readonly internals: () => Promise<PiMcpInternals>;
  /** The browser sign-in running for each server, so the Hub can cancel it. */
  private readonly signIns = new Map<string, AbortController>();

  constructor(options: McpServerAdminOptions = {}) {
    this.agentDir = options.getAgentDir ?? getAgentDir;
    this.internals = options.loadInternals ?? loadPiMcpInternals;
  }

  get configPath(): string {
    return globalMcpConfigPath(this.agentDir());
  }

  /** Connects to every enabled global server, like `pi mcp list`, and reports its state. */
  async list(): Promise<McpServerListing> {
    const internals = await this.internals();
    const agentDir = this.agentDir();
    const credentials = createPickyMcpCredentials(agentDir, internals);
    const output: string[] = [];
    const errors: string[] = [];
    // The agent directory is never a trusted project, so only the global mcp.json is read.
    await internals.runMcpCommand(["list", "--json"], { cwd: agentDir, agentDir, credentials, log: (line) => output.push(line), error: (line) => errors.push(line) });
    let parsed: { servers?: ListReport[]; errors?: string[] };
    try {
      parsed = JSON.parse(output.join("\n")) as typeof parsed;
    } catch {
      throw new Error(errors.join("\n") || "pi mcp list returned no JSON");
    }
    const raw = this.readServers();
    const servers = (parsed.servers ?? []).filter((report) => report.scope === "global").map((report): McpServerSummary => {
      const config = raw[report.name];
      return {
        name: report.name,
        pickyScope: pickyMcpScope(config),
        enabled: report.enabled,
        exposure: report.exposure,
        transport: report.transport,
        state: SERVER_STATES.has(report.state) ? report.state : "failed",
        tools: report.tools,
        ...(report.error ? { error: report.error } : {}),
        usesOAuth: usesOAuth(config),
        ...(isRecord(config) ? { configJson: maskedJson(config) } : {}),
      };
    });
    return { configPath: this.configPath, servers, configErrors: parsed.errors ?? [] };
  }

  async add(name: string, configJson: string, pickyScope: PickyMcpScope): Promise<void> {
    const { validateMcpServerConfig, addMcpServerConfig } = await this.internals();
    let value: unknown;
    try {
      value = JSON.parse(configJson);
    } catch (error) {
      throw new McpServerOperationError(`Server config is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, "invalid");
    }
    if (!isRecord(value)) throw new McpServerOperationError("Server config must be a JSON object", "invalid");
    const config: Record<string, unknown> = { ...value };
    delete config[PICKY_MCP_SCOPE_KEY];
    if (pickyScope === "main") config[PICKY_MCP_SCOPE_KEY] = "main";
    const validated = validateMcpServerConfig(name, config);
    if (typeof validated === "string") throw new McpServerOperationError(validated, "invalid");
    if (this.readServers()[name] !== undefined) throw new McpServerOperationError(`MCP server "${name}" already exists`, "duplicate");
    addMcpServerConfig(this.configPath, name, validated);
  }

  /**
   * Replaces a server's whole entry, as the Hub's edit form saves it. A value still masked keeps the
   * file's value; the scope stays as it was unless `pickyScope` is given.
   */
  async replace(name: string, configJson: string, pickyScope?: PickyMcpScope): Promise<void> {
    const current = this.readServers()[name];
    if (!isRecord(current)) throw new McpServerOperationError(`No MCP server named "${name}"`, "notFound");
    let value: unknown;
    try {
      value = JSON.parse(configJson);
    } catch (error) {
      throw new McpServerOperationError(`Server config is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, "invalid");
    }
    if (!isRecord(value)) throw new McpServerOperationError("Server config must be a JSON object", "invalid");
    const config = restoreMaskedValues(value, current);
    delete config[PICKY_MCP_SCOPE_KEY];
    if ((pickyScope ?? pickyMcpScope(current)) === "main") config[PICKY_MCP_SCOPE_KEY] = "main";
    const problem = await this.validate(name, config);
    if (problem) throw new McpServerOperationError(problem, "invalid");
    await this.writeConfig(name, config);
  }

  /** Every global entry as stored, secrets included. */
  readConfigs(): Record<string, Record<string, unknown>> {
    return Object.fromEntries(Object.entries(this.readServers()).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1])));
  }

  /** The entry as stored, secrets included. */
  readConfig(name: string): Record<string, unknown> | undefined {
    const config = this.readServers()[name];
    return isRecord(config) ? { ...config } : undefined;
  }

  /** Pi's own check for a server name and entry; returns the problem, or undefined. */
  async validate(name: string, config: Record<string, unknown>): Promise<string | undefined> {
    const { validateMcpServerConfig } = await this.internals();
    const validated = validateMcpServerConfig(name, config);
    return typeof validated === "string" ? validated : undefined;
  }

  /** Writes one entry, or removes it when `config` is undefined, keeping the file's other content and indentation. */
  async writeConfig(name: string, config: Record<string, unknown> | undefined): Promise<void> {
    const path = this.configPath;
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    const parsed = (text.trim() ? JSON.parse(text) : {}) as Record<string, unknown>;
    const servers = isRecord(parsed.mcpServers) ? parsed.mcpServers : {};
    if (config) servers[name] = config;
    else delete servers[name];
    parsed.mcpServers = servers;
    const indent = /^([ \t]+)\S/m.exec(text)?.[1] ?? "  ";
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(parsed, null, indent)}\n`);
  }

  /** Connects like `list` and reports one server. */
  async probe(name: string): Promise<{ state: string; tools: string[]; error?: string } | undefined> {
    const server = (await this.list()).servers.find((candidate) => candidate.name === name);
    return server ? { state: server.state, tools: server.tools, ...(server.error ? { error: server.error } : {}) } : undefined;
  }

  async remove(name: string): Promise<void> {
    const { removeMcpServerConfig } = await this.internals();
    if (!removeMcpServerConfig(this.configPath, name)) throw new McpServerOperationError(`No MCP server named "${name}"`, "notFound");
  }

  async update(name: string, patch: { enabled?: boolean; pickyScope?: PickyMcpScope }): Promise<void> {
    const { updateMcpServerConfig } = await this.internals();
    if (this.readServers()[name] === undefined) throw new McpServerOperationError(`No MCP server named "${name}"`, "notFound");
    if (patch.enabled !== undefined) updateMcpServerConfig(this.configPath, name, { enabled: patch.enabled });
    if (patch.pickyScope !== undefined) this.writeScope(name, patch.pickyScope);
  }

  /**
   * Opens the authorization page in the browser and waits for the callback, like `pi mcp login`.
   * A second sign-in to the same server replaces the first. Aborting `signal` or calling
   * `cancelSignIn` stops the wait and closes the callback listener.
   */
  async signIn(name: string, signal?: AbortSignal): Promise<void> {
    this.signIns.get(name)?.abort();
    const controller = new AbortController();
    this.signIns.set(name, controller);
    const forward = () => { controller.abort(); };
    signal?.addEventListener("abort", forward, { once: true });
    if (signal?.aborted) controller.abort();
    try {
      await this.runCommand(["login", name], controller.signal);
    } catch (error) {
      if (controller.signal.aborted) throw new McpServerOperationError(`Sign-in to MCP server "${name}" was cancelled.`, "cancelled");
      throw error;
    } finally {
      signal?.removeEventListener("abort", forward);
      if (this.signIns.get(name) === controller) this.signIns.delete(name);
    }
  }

  /** Stops the browser sign-in running for `name`; its `signIn` then fails with the `cancelled` code. */
  cancelSignIn(name: string): void {
    const controller = this.signIns.get(name);
    if (!controller) throw new McpServerOperationError(`No sign-in to MCP server "${name}" is in progress`, "notFound");
    controller.abort();
  }

  async signOut(name: string): Promise<void> {
    await this.runCommand(["logout", name]);
  }

  /** Lets a caller label a failure this admin raised without importing its error type. */
  operationErrorCode(error: unknown): McpServerOperationErrorCode | undefined {
    return error instanceof McpServerOperationError ? error.code : undefined;
  }

  private async runCommand(args: string[], signal?: AbortSignal): Promise<void> {
    const internals = await this.internals();
    const agentDir = this.agentDir();
    const credentials = createPickyMcpCredentials(agentDir, internals);
    const errors: string[] = [];
    const code = await internals.runMcpCommand(args, { cwd: agentDir, agentDir, credentials, ...(signal ? { signal } : {}), log: () => {}, error: (line) => errors.push(line) });
    if (code !== 0) throw new McpServerOperationError(errors.join("\n") || `pi mcp ${args[0]} failed`);
  }

  private readServers(): Record<string, unknown> {
    const path = this.configPath;
    if (!existsSync(path)) return {};
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
      return isRecord(parsed) && isRecord(parsed.mcpServers) ? parsed.mcpServers : {};
    } catch {
      return {};
    }
  }

  /** Pi's config writer only knows its own keys; keep the file's other content and indentation. */
  private writeScope(name: string, scope: PickyMcpScope): void {
    const path = this.configPath;
    const text = readFileSync(path, "utf8");
    const parsed = JSON.parse(text) as { mcpServers?: Record<string, Record<string, unknown>> };
    const server = parsed.mcpServers?.[name];
    if (!isRecord(server)) throw new McpServerOperationError(`No MCP server named "${name}"`, "notFound");
    if (scope === "main") server[PICKY_MCP_SCOPE_KEY] = "main";
    else delete server[PICKY_MCP_SCOPE_KEY];
    const indent = /^([ \t]+)\S/m.exec(text)?.[1] ?? "  ";
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(parsed, null, indent)}\n`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function maskedJson(config: Record<string, unknown>): string {
  const masked = maskMcpServerConfig(config);
  delete masked[PICKY_MCP_SCOPE_KEY];
  return JSON.stringify(masked, null, 2);
}

function usesOAuth(config: unknown): boolean {
  if (!isRecord(config) || typeof config.url !== "string") return false;
  const headers = isRecord(config.headers) ? Object.keys(config.headers) : [];
  return !headers.some((header) => header.toLowerCase() === "authorization");
}
