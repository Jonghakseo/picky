import { describe, expect, it } from "vitest";
import { assertSupportedNodeVersion, isNodeVersionAtLeast } from "./node-version-guard.js";

describe("Node version guard", () => {
  it("compares versions numerically, ignoring a leading v and prerelease suffixes", () => {
    expect(isNodeVersionAtLeast("22.19.0", "22.19.0")).toBe(true);
    expect(isNodeVersionAtLeast("v24.1.0", "22.19.0")).toBe(true);
    expect(isNodeVersionAtLeast("22.9.0", "22.19.0")).toBe(false);
    expect(isNodeVersionAtLeast("22.19.0-rc.1", "22.19.0")).toBe(true);
    expect(isNodeVersionAtLeast("20.18.1", "22.19.0")).toBe(false);
  });

  it("reports an old Node with the line and exit code the Swift launcher recognises", () => {
    const written: string[] = [];
    const exits: number[] = [];
    assertSupportedNodeVersion({ version: "20.1.0", write: (line) => written.push(line), exit: (code) => exits.push(code) });
    expect(written).toEqual(["PICKY_UNSUPPORTED_NODE:20.1.0:required=22.19.0\n"]);
    expect(exits).toEqual([2]);
  });

  it("stays silent on a supported Node", () => {
    const written: string[] = [];
    const exits: number[] = [];
    assertSupportedNodeVersion({ version: "24.18.1", write: (line) => written.push(line), exit: (code) => exits.push(code) });
    expect(written).toEqual([]);
    expect(exits).toEqual([]);
  });
});
