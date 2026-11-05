/**
 * MCP server changes the main agent proposes and the user approves in the Hub.
 *
 * The main agent's `manage_mcp_servers` tool puts a proposal here; nothing is written to `mcp.json`
 * until the user applies it. Applying fills in the secrets the user typed (they never pass through
 * the model), writes the entry, connects to it, and puts the old entry back when the connection
 * fails, so a bad proposal does not leave a broken server behind. Proposals live in the primary
 * daemon's memory: a restart drops them, and the user asks again.
 */
import { randomUUID } from "node:crypto";
import {
  fillSecretValues,
  maskMcpServerConfig,
  parseSecretPath,
  restoreMaskedValues,
  type McpSecretSlot,
} from "../domain/mcp-server-config.js";

export type McpScope = "all" | "main";

export interface McpServerProposalSecret {
  /** `env.NAME` or `headers.NAME`. */
  path: string;
  /** What the value is and where to get it, in the user's language. */
  hint?: string;
  /** The header's text around the value, such as `Bearer {secret}`. */
  template?: string;
}

export interface McpServerProposal {
  id: string;
  name: string;
  /** `update` when a server with this name already exists. */
  kind: "add" | "update";
  /** The entry as it will be written, secrets masked. */
  configJson: string;
  secrets: McpServerProposalSecret[];
  /** One or two sentences for the user. */
  summary: string;
  /** The documentation the proposal follows. */
  source?: string;
  /** What this proposal replaces: the server's current entry, or the earlier proposal for the name. Masked. */
  previousConfigJson?: string;
  createdAt: string;
  /** Why the last apply failed. A proposal that failed stays until the user dismisses it or a new one replaces it. */
  error?: string;
}

export interface McpServerProposalInput {
  name: string;
  config: Record<string, unknown>;
  secrets?: McpServerProposalSecret[];
  summary: string;
  source?: string;
}

/** The `mcp.json` operations applying needs. Implemented by `runtime/mcp-server-admin.ts`. */
export interface McpServerProposalAdminPort {
  /** Every global entry as stored, secrets included. */
  readConfigs(): Record<string, Record<string, unknown>>;
  /** The server's entry as stored, secrets included, or undefined. */
  readConfig(name: string): Record<string, unknown> | undefined;
  /** Returns an error message when Pi would reject the entry. */
  validate(name: string, config: Record<string, unknown>): Promise<string | undefined>;
  /** Writes the entry, or removes it when `config` is undefined, keeping the rest of the file. */
  writeConfig(name: string, config: Record<string, unknown> | undefined): Promise<void>;
  /** Connects to every enabled server and reports this one's state. */
  probe(name: string): Promise<{ state: string; tools: string[]; error?: string } | undefined>;
}

export type McpProposalApplyResult =
  | { ok: true; name: string; state: string; toolCount: number }
  | { ok: false; name: string; errorMessage: string; errorCode?: "invalid" | "notFound" };

const SCOPE_KEY = "pickyScope";

function pretty(config: Record<string, unknown>): string {
  return JSON.stringify(config, null, 2);
}

function slotsOf(secrets: readonly McpServerProposalSecret[]): (McpSecretSlot & { template?: string })[] {
  return secrets.flatMap((secret) => {
    const slot = parseSecretPath(secret.path);
    return slot ? [{ ...slot, ...(secret.template ? { template: secret.template } : {}) }] : [];
  });
}

export class McpServerProposalStore {
  private readonly proposals = new Map<string, McpServerProposal>();
  /** The entries as the agent wrote them, values the user did not have to type included. Never sent out. */
  private readonly raw = new Map<string, Record<string, unknown>>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly admin: McpServerProposalAdminPort, private readonly now: () => Date = () => new Date()) {}

  list(): McpServerProposal[] {
    return [...this.proposals.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Every server's entry with its secrets masked, as the agent sees them. Picky's scope key is left out. */
  servers(): Record<string, Record<string, unknown>> {
    return Object.fromEntries(Object.entries(this.admin.readConfigs()).map(([name, config]) => {
      const masked = maskMcpServerConfig(config);
      delete masked[SCOPE_KEY];
      return [name, masked];
    }));
  }

  /**
   * Checks the entry with Pi's rules and keeps it for the user. A proposal for a name that already
   * has one replaces it, so the user always reviews the newest.
   */
  async propose(input: McpServerProposalInput): Promise<McpServerProposal> {
    const secrets = (input.secrets ?? []).filter((secret) => parseSecretPath(secret.path));
    const invalidPaths = (input.secrets ?? []).filter((secret) => !parseSecretPath(secret.path)).map((secret) => secret.path);
    if (invalidPaths.length > 0) throw new Error(`Secret paths must look like env.NAME or headers.NAME: ${invalidPaths.join(", ")}`);
    const config: Record<string, unknown> = { ...input.config };
    delete config[SCOPE_KEY];
    // The user's values go in at apply time; until then each slot holds the mask.
    const raw = fillSecretValues(config, slotsOf(secrets), {});
    const masked = maskMcpServerConfig(raw);
    const sample = fillSecretValues(raw, slotsOf(secrets), Object.fromEntries(secrets.map((secret) => [secret.path, "placeholder"])));
    const current = this.admin.readConfig(input.name);
    const problem = await this.admin.validate(input.name, restoreMaskedValues(sample, current ?? {}));
    if (problem) throw new Error(problem);

    const earlier = [...this.proposals.values()].find((proposal) => proposal.name === input.name);
    if (earlier) this.forget(earlier.id);
    const currentMasked = current ? maskMcpServerConfig(current) : undefined;
    if (currentMasked) delete currentMasked[SCOPE_KEY];
    const proposal: McpServerProposal = {
      id: randomUUID(),
      name: input.name,
      kind: current ? "update" : "add",
      configJson: pretty(masked),
      secrets,
      summary: input.summary.trim(),
      ...(input.source?.trim() ? { source: input.source.trim() } : {}),
      ...(earlier ? { previousConfigJson: earlier.configJson } : currentMasked ? { previousConfigJson: pretty(currentMasked) } : {}),
      createdAt: this.now().toISOString(),
    };
    this.proposals.set(proposal.id, proposal);
    this.raw.set(proposal.id, raw);
    this.changed();
    return proposal;
  }

  dismiss(id: string): boolean {
    const removed = this.forget(id);
    if (removed) this.changed();
    return removed;
  }

  /**
   * Writes the proposal with the user's secrets and scope, then connects. A server that fails to
   * connect is put back as it was (or removed when it is new), and the proposal keeps the error.
   */
  async apply(id: string, secretValues: Readonly<Record<string, string>>, scope: McpScope): Promise<McpProposalApplyResult> {
    const proposal = this.proposals.get(id);
    if (!proposal) return { ok: false, name: "", errorMessage: "This proposal is no longer available", errorCode: "notFound" };
    const previous = this.admin.readConfig(proposal.name);
    const missing = proposal.secrets.filter((secret) => {
      if (secretValues[secret.path]?.trim()) return false;
      const slot = parseSecretPath(secret.path)!;
      const existing = previous?.[slot.section];
      return !(typeof existing === "object" && existing !== null && typeof (existing as Record<string, unknown>)[slot.key] === "string");
    });
    if (missing.length > 0) {
      return { ok: false, name: proposal.name, errorMessage: `Missing values: ${missing.map((secret) => secret.path).join(", ")}`, errorCode: "invalid" };
    }

    const filled = restoreMaskedValues(fillSecretValues(this.raw.get(proposal.id) ?? {}, slotsOf(proposal.secrets), secretValues), previous);
    if (scope === "main") filled[SCOPE_KEY] = "main";
    else delete filled[SCOPE_KEY];
    const problem = await this.admin.validate(proposal.name, filled);
    if (problem) return this.failed(proposal, problem, "invalid");

    await this.admin.writeConfig(proposal.name, filled);
    let report: Awaited<ReturnType<McpServerProposalAdminPort["probe"]>>;
    try {
      report = await this.admin.probe(proposal.name);
    } catch (error) {
      report = { state: "failed", tools: [], error: error instanceof Error ? error.message : String(error) };
    }
    const state = report?.state ?? "failed";
    if (state === "connected" || state === "needs-auth" || state === "disabled") {
      this.forget(proposal.id);
      this.changed();
      return { ok: true, name: proposal.name, state, toolCount: report?.tools.length ?? 0 };
    }
    await this.admin.writeConfig(proposal.name, previous);
    return this.failed(proposal, report?.error ?? `The server did not connect (${state})`);
  }

  private failed(proposal: McpServerProposal, message: string, errorCode?: "invalid"): McpProposalApplyResult {
    this.proposals.set(proposal.id, { ...proposal, error: message });
    this.changed();
    return { ok: false, name: proposal.name, errorMessage: message, ...(errorCode ? { errorCode } : {}) };
  }

  private forget(id: string): boolean {
    this.raw.delete(id);
    return this.proposals.delete(id);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
