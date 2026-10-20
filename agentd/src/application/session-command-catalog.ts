import { normalizeSlashCommands } from "../domain/slash-commands.js";
import { logAgentd } from "../local-log.js";
import type { PickyAgentSession } from "../protocol.js";
import type { RuntimeAutocompleteApplyRequest, RuntimeAutocompleteCapabilities, RuntimeAutocompleteCompletion, RuntimeAutocompleteQuery, RuntimeAutocompleteSuggestions, RuntimeSessionHandle, RuntimeSlashCommand } from "../runtime/types.js";

interface Dependencies {
  session(sessionId: string): PickyAgentSession;
  attachedHandle(sessionId: string): RuntimeSessionHandle | undefined;
  pendingHandle(sessionId: string, action: string): Promise<RuntimeSessionHandle | undefined>;
  /** Resumes the Pickle's own runtime; undefined when it cannot start. */
  resumeHandle(session: PickyAgentSession): Promise<RuntimeSessionHandle | undefined>;
  /** The main agent's runtime, whose catalog stands in when the Pickle's runtime is unavailable. */
  mainHandle(cwd: string): Promise<RuntimeSessionHandle | undefined>;
}

/**
 * Slash commands and autocomplete for a Pickle's composer. Both come from the Pickle's own Pi
 * runtime (attached, still starting, or resumed on demand); when none can start, the main
 * agent's runtime supplies the shared catalog so the composer still completes commands.
 */
export class SessionCommandCatalog {
  constructor(private readonly deps: Dependencies) {}

  async listSlashCommands(sessionId: string): Promise<RuntimeSlashCommand[]> {
    const session = this.deps.session(sessionId);
    const attachedCommands = await this.listFromHandle(sessionId, this.deps.attachedHandle(sessionId), "attached");
    if (attachedCommands) return attachedCommands;

    const pendingHandle = await this.deps.pendingHandle(sessionId, "pending runtime");
    const pendingCommands = await this.listFromHandle(sessionId, pendingHandle, "pending");
    if (pendingCommands) return pendingCommands;

    const resumedHandle = await this.deps.resumeHandle(session);
    const resumedCommands = await this.listFromHandle(sessionId, resumedHandle, "resumed");
    if (resumedCommands) return resumedCommands;

    const fallbackCommands = await this.listFromHandle(sessionId, await this.fallbackHandle(session), "main");
    return fallbackCommands ?? [];
  }

  async getAutocompleteCapabilities(sessionId: string): Promise<RuntimeAutocompleteCapabilities> {
    const handle = await this.autocompleteHandle(sessionId);
    return handle?.getAutocompleteCapabilities?.() ?? { generation: 0, triggerCharacters: [] };
  }

  async queryAutocomplete(sessionId: string, query: RuntimeAutocompleteQuery): Promise<RuntimeAutocompleteSuggestions> {
    const handle = await this.autocompleteHandle(sessionId);
    if (!handle?.queryAutocomplete) throw new Error(`Autocomplete is unavailable for session: ${sessionId}`);
    return handle.queryAutocomplete(query);
  }

  async applyAutocomplete(sessionId: string, request: RuntimeAutocompleteApplyRequest): Promise<RuntimeAutocompleteCompletion> {
    const handle = await this.autocompleteHandle(sessionId);
    if (!handle?.applyAutocomplete) throw new Error(`Autocomplete is unavailable for session: ${sessionId}`);
    return handle.applyAutocomplete(request);
  }

  private async autocompleteHandle(sessionId: string): Promise<RuntimeSessionHandle | undefined> {
    const session = this.deps.session(sessionId);
    const attached = this.deps.attachedHandle(sessionId);
    if (attached) return attached;
    const pending = await this.deps.pendingHandle(sessionId, "autocomplete");
    if (pending) return pending;
    const resumed = await this.deps.resumeHandle(session);
    if (resumed) return resumed;
    return this.fallbackHandle(session);
  }

  private async listFromHandle(sessionId: string, handle: RuntimeSessionHandle | undefined, source: "attached" | "pending" | "resumed" | "main"): Promise<RuntimeSlashCommand[] | undefined> {
    if (!handle?.listSlashCommands) {
      logAgentd("slash commands unavailable", { sessionId, source, reason: handle ? "runtime handle unsupported" : "runtime handle missing" });
      return undefined;
    }
    try {
      return normalizeSlashCommands(await handle.listSlashCommands());
    } catch (error) {
      logAgentd("slash commands failed", { sessionId, source, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }

  private async fallbackHandle(session: PickyAgentSession): Promise<RuntimeSessionHandle | undefined> {
    try {
      return await this.deps.mainHandle(session.cwd?.trim() || process.cwd());
    } catch (error) {
      logAgentd("slash commands fallback failed", { sessionId: session.id, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }
}
