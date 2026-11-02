import path from "node:path";
import { describe, expect, it } from "vitest";
import { exposePickyGh } from "./gh-environment.js";
import { ghLinkDirectory } from "./gh-paths.js";

describe("the downloaded gh on the runtimes' PATH", () => {
  const support = "/Users/me/Library/Application Support/Picky";

  it("goes after the user's own tools, once, and never into anything but this process's environment", () => {
    const env: NodeJS.ProcessEnv = { PATH: "/opt/homebrew/bin:/usr/bin" };
    exposePickyGh(support, env);
    exposePickyGh(support, env);
    expect(env.PATH?.split(path.delimiter)).toEqual(["/opt/homebrew/bin", "/usr/bin", ghLinkDirectory(support)]);
  });
});
