import type { BeforeAgentStartEvent, BeforeAgentStartEventResult } from "@earendil-works/pi-coding-agent";

/**
 * How Picky adds its own text to the system prompt: as a named section, never as a replaced prompt.
 *
 * Pi keeps the system prompt as named sections. When a section changes between two turns, Pi leaves the head of
 * the conversation as it was and appends the changed section as a system message in the conversation (or, for a
 * model that takes no such message, rebuilds the head). A `before_agent_start` handler that returns `systemPrompt`
 * turns this off: Pi then treats the prompt as one opaque text, rebuilds it every turn, and sends it as the head.
 * Any change in any section (an MCP server that connected, a skill that was installed, an edited AGENTS.md) then
 * changes the head, and the session pays for its whole conversation again, because the provider's prompt cache is
 * keyed on the head. Until 2026-11-17 Picky's memory, Vault, and main-agent rules were all added that way, so
 * every Picky session ran with a replaced prompt: 26 `system_changed` cache misses in 28 hours of log came from
 * the MCP server list alone.
 *
 * A section name is shown to the model when the section changes ("Updated system prompt section ..."), so it
 * reads as what the section holds.
 *
 * One case still returns a prompt, and only this file may (`scripts/check-architecture-rules.js`): another
 * extension already replaced the prompt of this run (a user's extension that writes its own, or the subagent
 * persona of a switched-into session). Pi ignores sections from then on, so a section set now would be dropped
 * without a trace and the session would run without its memory index or its rules. The text is appended to the
 * replaced prompt instead, as it was before. Such a session is back to a rebuilt head, by that extension's choice.
 */

/** The main agent's standing rules (`domain/picky-runtime-contract.ts`). */
export const PICKY_MAIN_AGENT_SECTION = "picky_main_agent";
/** The Vault items that carry the user's note (`domain/vault-index.ts`). */
export const VAULT_SECTION = "vault";
/** The memory title index a session was given (`features/memory/memory-index.ts`). */
export const MEMORY_SECTION = "memory_layer";

type PromptEvent = Pick<BeforeAgentStartEvent, "systemPrompt" | "systemPromptOptions">;

/**
 * Sets a section of the prompt of the run that is about to start, or takes it out when there is no text. Returns
 * what the handler must return: nothing, or the replaced prompt with the text appended (see above).
 */
export function setPromptSection(event: PromptEvent, name: string, text: string | undefined): Pick<BeforeAgentStartEventResult, "systemPrompt"> | undefined {
  const options = event.systemPromptOptions;
  const trimmed = text?.trim();
  if (trimmed) options.sections[name] = trimmed;
  else delete options.sections[name];
  if (options.forceSystemPrompt === undefined || !trimmed) return undefined;
  // The same framing a section has, so the text reads the same either way.
  return { systemPrompt: `${event.systemPrompt}\n\n<${name}>\n${trimmed}\n</${name}>` };
}
