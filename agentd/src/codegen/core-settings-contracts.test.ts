import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderCoreSettingContracts } from "./core-settings-contracts.js";

const repoRoot = join(process.cwd(), "..");

describe("core setting contracts", () => {
  // parity: P20-018, P20-021, P20-027, P20-028
  it("keeps the committed Swift key list in sync with the core settings schema", () => {
    for (const file of renderCoreSettingContracts()) {
      const committed = readFileSync(join(repoRoot, file.path), "utf8");
      expect(committed, `${file.path} is stale; run \`pnpm run gen:contracts\``).toBe(file.content);
    }
  });
});
