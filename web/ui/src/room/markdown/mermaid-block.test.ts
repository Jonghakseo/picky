import { describe, expect, it, vi } from "vitest";
import { cachedLayout } from "./MermaidBlock";

describe("the layouts of diagrams", () => {
  // parity: P07-220
  it("are made once for a source, also for one that cannot be drawn, and the newest 64 are kept", () => {
    const layoutMermaid = vi.fn((source: string) => (source === "bad" ? null : { kind: null, columns: 1, rows: [] }));
    const engine = { layoutMermaid };
    const first = cachedLayout(engine, "a");
    expect(cachedLayout(engine, "a")).toBe(first);
    expect([cachedLayout(engine, "bad"), cachedLayout(engine, "bad")]).toEqual([null, null]);
    expect(layoutMermaid).toHaveBeenCalledTimes(2);
    for (let index = 0; index < 62; index += 1) cachedLayout(engine, `other ${index}`);
    cachedLayout(engine, "a");
    expect(layoutMermaid).toHaveBeenCalledTimes(64);
    cachedLayout(engine, "one more");
    cachedLayout(engine, "a");
    expect(layoutMermaid).toHaveBeenCalledTimes(66);
  });
});
