import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  deleteSubagentRole, normalizeSubagentRolesState, restoreSubagentRole, saveSubagentRole, subagentRoleFiles, subagentsView,
  type BuiltinSubagentRole, type SaveSubagentRoleInput, type SubagentRolesState, type SubagentsView,
} from "../../domain/subagent-roles.js";
import { renameWithRetry } from "../../platform/atomic-file.js";
import { safeFileName } from "../../platform/paths.js";
import { logAgentd } from "../../local-log.js";
import type { SubagentRolesStore, TierModels } from "./store.js";

export interface SubagentRolesServiceOptions {
  store: SubagentRolesStore;
  builtins: readonly BuiltinSubagentRole[];
  /** Where the role files go (`subagentAgentsDir`). */
  agentsDir: string;
  /** The file whose presence turns the provider off (`subagentDisabledFile`). */
  disabledFile: string;
  /** The model and thinking level of each tier right now. Undefined until the main agent has started. */
  tierModels?: () => TierModels | undefined;
}

/**
 * The primary daemon's subagent roles: the user's choices, and the files every daemon's subagent provider reads. Each
 * change is saved and written out before it is answered. Role files name the model of the role's tier, so they are
 * written again whenever the tier models change (`refreshTierModels`).
 */
export class SubagentRolesService {
  readonly ready: Promise<void>;
  private state!: SubagentRolesState;
  private tierModels: TierModels = {};
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: SubagentRolesServiceOptions) {
    this.ready = this.enqueue(async () => {
      const loaded = await options.store.load();
      this.state = normalizeSubagentRolesState(loaded.state, options.builtins);
      this.tierModels = options.tierModels?.() ?? loaded.tierModels;
      await this.materialize();
    });
    // A daemon that cannot write the files still serves the roles it holds.
    this.ready.catch((error) => logAgentd("subagent roles setup failed", { error: error instanceof Error ? error.message : String(error) }));
  }

  async view(): Promise<SubagentsView> {
    await this.ready;
    return subagentsView(this.state, this.options.builtins);
  }

  setEnabled(enabled: boolean): Promise<SubagentsView> {
    return this.change((state) => ({ ...state, enabled }));
  }

  saveRole(input: SaveSubagentRoleInput): Promise<SubagentsView> {
    return this.change((state) => saveSubagentRole(state, this.options.builtins, input));
  }

  deleteRole(name: string): Promise<SubagentsView> {
    return this.change((state) => deleteSubagentRole(state, this.options.builtins, name));
  }

  restoreRole(name: string): Promise<SubagentsView> {
    return this.change((state) => restoreSubagentRole(state, this.options.builtins, name));
  }

  /** Called when the main model or the user's tier choices may have changed. Rewrites the role files only on a change. */
  refreshTierModels(): Promise<void> {
    return this.enqueue(async () => {
      const next = this.options.tierModels?.();
      if (!next || isDeepStrictEqual(next, this.tierModels)) return;
      this.tierModels = next;
      await this.options.store.save({ state: this.state, tierModels: next });
      await this.materialize();
      logAgentd("subagent role models updated", Object.fromEntries(Object.entries(next).map(([tier, selection]) => [tier, `${selection.provider}/${selection.model}`])));
    }).catch((error) => logAgentd("subagent role models update failed", { error: error instanceof Error ? error.message : String(error) }));
  }

  private change(reduce: (state: SubagentRolesState) => SubagentRolesState): Promise<SubagentsView> {
    return this.enqueue(async () => {
      await this.ready;
      const next = reduce(this.state);
      await this.options.store.save({ state: next, tierModels: this.tierModels });
      this.state = next;
      await this.materialize();
      return subagentsView(next, this.options.builtins);
    });
  }

  /** Writes the role files and the off marker to match the state, removing files of roles that are gone. */
  private async materialize(): Promise<void> {
    const { agentsDir, disabledFile } = this.options;
    await mkdir(agentsDir, { recursive: true });
    // A role called `con` or `nul` needs another file name on Windows; its own name is in the file.
    const files = Object.fromEntries(Object.entries(subagentRoleFiles(this.state, this.options.builtins, this.tierModels)).map(([name, content]) => [safeFileName(name), content]));
    for (const [name, content] of Object.entries(files)) {
      const temporary = join(agentsDir, `.${name}.${process.pid}.tmp`);
      await writeFile(temporary, content, "utf8");
      await renameWithRetry(temporary, join(agentsDir, name));
    }
    for (const name of await readdir(agentsDir)) {
      if (name.endsWith(".md") && !Object.hasOwn(files, name)) await rm(join(agentsDir, name), { force: true });
    }
    if (this.state.enabled) {
      await rm(disabledFile, { force: true });
    } else {
      await mkdir(dirname(disabledFile), { recursive: true });
      await writeFile(disabledFile, "", "utf8");
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
