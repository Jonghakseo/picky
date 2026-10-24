import { describe, expect, it } from "vitest";
import { branchWebUrl, convertRemoteUrlToWeb, repositoryNameFromWebUrl } from "./remote-url.js";

describe("convertRemoteUrlToWeb", () => {
  it.each([
    ["git@github.com:example/product.git", "https://github.com/example/product"],
    ["git@github.com:example/product", "https://github.com/example/product"],
    ["git@gitlab.example.com:_group/sub/repo.git", "https://gitlab.example.com/_group/sub/repo"],
    ["https://github.com/o/r.git", "https://github.com/o/r"],
    ["https://github.com/o/r/", "https://github.com/o/r"],
    ["https://github.com/o/R.GIT", "https://github.com/o/R"],
    ["http://example.com/o/r", "http://example.com/o/r"],
    ["https://user@github.com/o/r.git", "https://user@github.com/o/r"],
    ["ssh://git@github.com/o/r.git", "https://github.com/o/r"],
    ["ssh://git@github.com:2222/o/r.git", "https://github.com:2222/o/r"],
    ["git://github.com/o/r.git", "https://github.com/o/r"],
  ])("turns %s into %s", (remote, web) => {
    expect(convertRemoteUrlToWeb(remote)).toBe(web);
  });

  it.each(["", "/Users/me/repo", "../repo.git", "file:///srv/repo.git", "ftp://example.com/o/r", "not a url"])(
    "has no web address for %j",
    (remote) => {
      expect(convertRemoteUrlToWeb(remote)).toBeUndefined();
    },
  );
});

describe("repositoryNameFromWebUrl", () => {
  it("names the repository from the last path component", () => {
    expect(repositoryNameFromWebUrl("https://github.com/example/product")).toBe("product");
    expect(repositoryNameFromWebUrl("https://github.com/example/product.git")).toBe("product");
    expect(repositoryNameFromWebUrl("https://github.com/example/product/")).toBe("product");
  });

  it("has no name without a path", () => {
    expect(repositoryNameFromWebUrl("https://github.com")).toBeUndefined();
  });

  it("drops anything after the last dot, as the Mac does today", () => {
    expect(repositoryNameFromWebUrl("https://github.com/o/repo.js")).toBe("repo");
  });
});

describe("branchWebUrl", () => {
  it("appends /tree/<branch> and keeps slashes in the branch name", () => {
    expect(branchWebUrl("https://github.com/example/product", "docs/sample-implementation-plan")).toBe(
      "https://github.com/example/product/tree/docs/sample-implementation-plan",
    );
    expect(branchWebUrl("https://github.com/example/product", " main \n")).toBe("https://github.com/example/product/tree/main");
  });

  it("percent-encodes what a path cannot hold", () => {
    expect(branchWebUrl("https://github.com/o/r", "fix/a b#c")).toBe("https://github.com/o/r/tree/fix/a%20b%23c");
    expect(branchWebUrl("https://github.com/o/r", "user@host:x+y")).toBe("https://github.com/o/r/tree/user@host:x+y");
  });

  it("has no URL for an empty branch name", () => {
    expect(branchWebUrl("https://github.com/o/r", "  ")).toBeUndefined();
  });
});
