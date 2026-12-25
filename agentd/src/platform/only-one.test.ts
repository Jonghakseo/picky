import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { claimName } from "./only-one.js";

describe.runIf(process.platform === "win32")("claimName on Windows", () => {
  it("gives a name to one holder at a time", async () => {
    const name = `picky-test-${randomUUID()}`;
    const release = await claimName(name);
    expect(release).toBeTypeOf("function");
    expect(await claimName(name)).toBeUndefined();
    release!();
    await expect.poll(() => claimName(name)).toBeTypeOf("function");
  });
});
