import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { renameWithRetry } from "../../platform/atomic-file.js";
import { DEFAULT_SUBAGENT_ROLES_STATE, type SubagentRolesState } from "../../domain/subagent-roles.js";
import type { ModelSelection, TaskTier } from "../../domain/task-record.js";
import { logAgentd } from "../../local-log.js";

const TierSchema = z.enum(["fast", "balanced", "powerful"]);
const ModelSelectionSchema = z.object({ provider: z.string().min(1), model: z.string().min(1), thinking: z.string().min(1) });

const FileSchema = z.object({
  schemaVersion: z.literal(1),
  enabled: z.boolean().catch(true),
  overrides: z.record(z.string(), z.object({ tier: TierSchema.optional(), prompt: z.string().optional() })).catch({}),
  deletedBuiltins: z.array(z.string()).catch([]),
  custom: z.array(z.object({ name: z.string().min(1), description: z.string(), tier: TierSchema, prompt: z.string() })).catch([]),
  /** The tier models of the last time the main agent's model was known, so role files name a model right after a restart. */
  tierModels: z.record(z.string(), ModelSelectionSchema).catch({}),
});

export type TierModels = Partial<Record<TaskTier, ModelSelection>>;

export interface SubagentRolesFileContent {
  state: SubagentRolesState;
  tierModels: TierModels;
}

/**
 * `<app support>/Core/subagents.json`. Only the primary daemon writes it. A file that cannot be read starts over from
 * the defaults (subagents on, the shipped roles); the unreadable file is left where it is until the next write.
 */
export class SubagentRolesStore {
  constructor(private readonly file: string) {}

  async load(): Promise<SubagentRolesFileContent> {
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") logAgentd("subagent roles unreadable", { error: error instanceof Error ? error.message : String(error) });
      return { state: structuredClone(DEFAULT_SUBAGENT_ROLES_STATE), tierModels: {} };
    }
    try {
      const parsed = FileSchema.parse(JSON.parse(raw));
      return {
        state: { enabled: parsed.enabled, overrides: parsed.overrides, deletedBuiltins: parsed.deletedBuiltins, custom: parsed.custom },
        tierModels: parsed.tierModels as TierModels,
      };
    } catch (error) {
      logAgentd("subagent roles invalid", { error: error instanceof Error ? error.message : String(error) });
      return { state: structuredClone(DEFAULT_SUBAGENT_ROLES_STATE), tierModels: {} };
    }
  }

  /** Written through a temporary file and a rename, so a crash never leaves half a file. */
  async save(content: SubagentRolesFileContent): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, ...content.state, tierModels: content.tierModels }, null, 2)}\n`, "utf8");
    await renameWithRetry(temporary, this.file);
  }
}
