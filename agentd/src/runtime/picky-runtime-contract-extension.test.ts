import { describe, expect, it } from "vitest";
import { buildPickyRuntimeContract } from "../domain/picky-runtime-contract.js";
import { PICKY_MAIN_AGENT_SECTION } from "./picky-prompt-sections.js";
import { applyContract, createPickyRuntimeContractExtension, PICKY_RUNTIME_CONTRACT_EXTENSION_NAME } from "./picky-runtime-contract-extension.js";

type Event = { systemPromptOptions: { sections: Record<string, string> } };
type BeforeAgentStartHandler = (event: Event) => unknown;

/** Runs the handler as Pi does for one run and returns what it did: the sections, and what it returned. */
async function startRun(getContract: () => string): Promise<(sections?: Record<string, string>) => { sections: Record<string, string>; returned: unknown }> {
  const extension = createPickyRuntimeContractExtension(getContract);
  const factory = typeof extension === "function" ? extension : extension.factory;
  let handler: BeforeAgentStartHandler | undefined;
  await factory({
    on: (event: string, registered: BeforeAgentStartHandler) => {
      if (event === "before_agent_start") handler = registered;
    },
  } as never);
  if (!handler) throw new Error("before_agent_start handler was not registered");
  const registered = handler;
  return (sections = {}) => {
    const event: Event = { systemPromptOptions: { sections: { ...sections } } };
    return { returned: registered(event), sections: event.systemPromptOptions.sections };
  };
}

describe("createPickyRuntimeContractExtension", () => {
  it("registers a hidden inline extension under a stable name", () => {
    const extension = createPickyRuntimeContractExtension(() => "contract");
    expect(extension).toMatchObject({ name: PICKY_RUNTIME_CONTRACT_EXTENSION_NAME, hidden: true });
  });

  it("adds the contract as a section of its own and leaves the prompt Pi built in place", async () => {
    const run = await startRun(() => "## Picky runtime contract\n[RECT: x=<number>");

    const { sections, returned } = run({ docs: "Pi docs" });

    expect(sections).toEqual({ docs: "Pi docs", [PICKY_MAIN_AGENT_SECTION]: "## Picky runtime contract\n[RECT: x=<number>" });
    // Returning a prompt would replace Pi's, and every later section change would rewrite the prompt cache.
    expect(returned).toBeUndefined();
  });

  it("reads the contract per turn so a settings toggle lands without a new session", async () => {
    let disabled = false;
    const run = await startRun(() => buildPickyRuntimeContract(disabled ? new Set(["picky_screen_overlay"]) : new Set()));

    expect(run().sections[PICKY_MAIN_AGENT_SECTION]).toContain("[RECT: x=<number>");
    disabled = true;
    expect(run().sections[PICKY_MAIN_AGENT_SECTION]).not.toContain("[RECT: x=<number>");
  });

  it("takes the section out when there is no contract to add", async () => {
    const run = await startRun(() => "   ");
    expect(run({ [PICKY_MAIN_AGENT_SECTION]: "left from an earlier build" }).sections).toEqual({});
  });

  it("appends the contract to a prompt another extension already replaced, where a section would be dropped", () => {
    const event = { systemPrompt: "A prompt of the user's own.", systemPromptOptions: { sections: {}, forceSystemPrompt: "A prompt of the user's own." } };

    expect(applyContract(event as never, "## Picky runtime contract")).toEqual({
      systemPrompt: "A prompt of the user's own.\n\n<picky_main_agent>\n## Picky runtime contract\n</picky_main_agent>",
    });
  });

  it("gives every run the same section text, so nothing is appended to the conversation between turns", () => {
    const contract = buildPickyRuntimeContract(new Set());
    const first: Event = { systemPromptOptions: { sections: {} } };
    const second: Event = { systemPromptOptions: { sections: {} } };

    applyContract(first as never, contract);
    applyContract(second as never, contract);

    expect(first.systemPromptOptions.sections[PICKY_MAIN_AGENT_SECTION]).toContain("[RECT: x=<number>");
    expect(second.systemPromptOptions.sections).toEqual(first.systemPromptOptions.sections);
  });
});
