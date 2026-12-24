/** What web/ui asks its page (`picky:` modules, web/ui/src/standalone/), answered for the harness pages. */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const toolsDir = dirname(fileURLToPath(import.meta.url));

export const pageAnswers = {
  name: "page-answers",
  setup(builder) {
    builder.onResolve({ filter: /^picky:(layout|navigation)$/ }, ({ path }) => ({ path: join(toolsDir, "../src/standalone", `${path.slice("picky:".length)}.ts`) }));
    builder.onResolve({ filter: /^picky:platform$/ }, () => ({ path: join(toolsDir, "platform.ts") }));
  },
};
