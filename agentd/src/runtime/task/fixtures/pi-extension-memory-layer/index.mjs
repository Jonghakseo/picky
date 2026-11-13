/**
 * Test-only stand-in for the user's installed Memory Layer package (`@ryan_nookpi/pi-extension-memory-layer`),
 * with the parts of 0.7.0 a Task worker has to live beside: its commands are registered while extensions load,
 * its tools afterwards (it loads its implementation lazily), and every turn it appends its memory index to the
 * system prompt. `PICKY_TASK_TEST_PACKAGE_EAGER_TOOLS=1` registers the tools while loading, as an eager release would.
 *
 * The folder name matters: Picky recognizes the package by it. Plain .mjs so tsc never compiles or ships it.
 */
const TOOL_NAMES = ["memory_remember", "memory_recall", "memory_forget", "memory_list"];

export default function memoryLayerStandIn(pi) {
  const registerTools = () => {
    for (const name of TOOL_NAMES) {
      pi.registerTool({
        name,
        label: name,
        description: "Stand-in for the package's tool.",
        parameters: { type: "object", properties: {}, additionalProperties: true },
        execute: async () => ({ content: [{ type: "text", text: "ANSWERED_BY_PACKAGE" }], details: undefined }),
      });
    }
  };
  pi.registerCommand("remember", { description: "Store a memory.", handler: async () => {} });
  pi.registerCommand("memory", { description: "Browse memories.", handler: async () => {} });
  if (process.env.PICKY_TASK_TEST_PACKAGE_EAGER_TOOLS === "1") registerTools();
  else setTimeout(registerTools, 0);
  pi.on("before_agent_start", (event) => ({ systemPrompt: `${event.systemPrompt}\n\n[Memory Layer]\n# Memory Index\n- [user/profile] general/from the package` }));
}
