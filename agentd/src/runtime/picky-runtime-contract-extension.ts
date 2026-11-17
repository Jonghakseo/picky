import type { BeforeAgentStartEvent, BeforeAgentStartEventResult, InlineExtension } from "@earendil-works/pi-coding-agent";
import { PICKY_MAIN_AGENT_SECTION, setPromptSection } from "./picky-prompt-sections.js";

export const PICKY_RUNTIME_CONTRACT_EXTENSION_NAME = "picky-runtime-contract";

/**
 * Puts Picky's standing runtime contract into Pi's system prompt, as the `picky_main_agent` section.
 *
 * The sections are rebuilt for each `before_agent_start`, so this never accumulates and never needs a duplicate
 * guard. Owning the contract here rather than in the session's first user message is the whole point: compaction
 * drops old messages but keeps the system prompt (its sections are stored with the compaction), so the rules
 * cannot fall out of context mid-session.
 *
 * Granularity is one `AgentSession.prompt()`, not one provider request. Retries, tool continuations, and mid-run
 * auto-compaction reuse the prompt the run started with, so a settings toggle lands on the next user turn rather
 * than interrupting an in-flight run. Pi then appends the changed section to the conversation instead of
 * rewriting the head (`picky-prompt-sections.ts`).
 */
export function createPickyRuntimeContractExtension(getContract: () => string): InlineExtension {
  return {
    name: PICKY_RUNTIME_CONTRACT_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.on("before_agent_start", (event) => applyContract(event, getContract()));
    },
  };
}

/** Exported for tests: what the extension's handler does to the prompt of the run, and what it returns. */
export function applyContract(event: Pick<BeforeAgentStartEvent, "systemPrompt" | "systemPromptOptions">, contract: string): BeforeAgentStartEventResult | undefined {
  return setPromptSection(event, PICKY_MAIN_AGENT_SECTION, contract);
}
