import { joinPathList, splitPathList } from "../../platform/env.js";
import { describe, expect, it } from "vitest";
import { exposePickyGh } from "./gh-environment.js";
import { ghLinkDirectory } from "./gh-paths.js";

describe("the downloaded gh on the runtimes' PATH", () => {
  const support = "/Users/me/Library/Application Support/Picky";

  it("goes after the user's own tools, once, and never into anything but this process's environment", () => {
    const env: NodeJS.ProcessEnv = { PATH: joinPathList(["/opt/homebrew/bin", "/usr/bin"]) };
    exposePickyGh(support, env);
    exposePickyGh(support, env);
    expect(splitPathList(env.PATH)).toEqual(["/opt/homebrew/bin", "/usr/bin", ghLinkDirectory(support)]);
  });

  it("extends the `Path` of a Windows environment instead of adding a second variable", () => {
    const env: NodeJS.ProcessEnv = { Path: "C:\\Windows;C:\\Program Files\\GitHub CLI" };
    exposePickyGh(support, env, "win32");
    exposePickyGh(support, env, "win32");
    expect(env).toEqual({ PATH: `C:\\Windows;C:\\Program Files\\GitHub CLI;${ghLinkDirectory(support)}` });
  });
});
