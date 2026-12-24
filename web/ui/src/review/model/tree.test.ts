import { describe, expect, it } from "vitest";
import { ancestorFolderIds, buildTree, collapsedFolders, filterPaths, flattenTree, folderIds, foldersWithout, INITIAL_FOLDERS, resetFileFolders, resetFilteredFolders, revealInFolders, toggleFolder, treePaths, withCollapsedFolders } from "./tree";

const nodes = buildTree(["agentd/src/domain/git-diff.ts", "Picky/HUD/Review/A.swift", "Picky/HUD/B.swift", "README.md"]);

describe("the file tree", () => {
  // parity: P06-147
  it("joins chains of single folders and puts folders before files", () => {
    expect(nodes.map((node) => node.name)).toEqual(["agentd/src/domain", "Picky/HUD", "README.md"]);
    expect(nodes[1]!.children.map((node) => node.name)).toEqual(["Review", "B.swift"]);
    expect(nodes[1]!.filePaths).toEqual(["Picky/HUD/Review/A.swift", "Picky/HUD/B.swift"]);
    expect(buildTree(["file10", "file2", "File1"]).map((node) => node.name)).toEqual(["File1", "file2", "file10"]);
    // A joined row acts on its deepest folder.
    expect(nodes[0]!.id).toBe("dir:agentd/src/domain");
  });

  // parity: P06-152, P07-094
  it("starts with every folder folded that holds no change", () => {
    const folded = foldersWithout(new Set(["Picky/HUD/B.swift"]), nodes);
    expect([...folded].sort()).toEqual(["dir:Picky/HUD/Review", "dir:agentd/src/domain"]);
    expect(flattenTree(nodes, folded).map(({ node, depth }) => `${depth}${node.name}`)).toEqual(["0agentd/src/domain", "0Picky/HUD", "1Review", "1B.swift", "0README.md"]);
    expect(folderIds(nodes).size).toBe(3);
  });

  // parity: P06-146, P07-093, P06-149
  it("lists the repository plus files the diff deleted", () => {
    const source = { diffPaths: ["gone.ts", "a.ts"], listed: ["a.ts", "b.ts"] };
    expect(treePaths({ ...source, mode: "files", changedOnly: false })).toEqual(["a.ts", "b.ts", "gone.ts"]);
    expect(treePaths({ ...source, mode: "files", changedOnly: true })).toEqual(["gone.ts", "a.ts"]);
    expect(treePaths({ ...source, mode: "changes", changedOnly: false })).toEqual(["gone.ts", "a.ts"]);
  });

  // parity: P06-148
  it("filters by any part of the path, without case", () => {
    expect(filterPaths(["src/Login.ts", "README.md"], " login")).toEqual(["src/Login.ts"]);
    expect(filterPaths(["a", "b"], "  ")).toEqual(["a", "b"]);
  });
});

describe("folded folders", () => {
  const defaults = (): Set<string> => new Set(["dir:docs"]);

  // parity: P06-151, P06-148
  it("come back after a filter is cleared, whatever was folded under it", () => {
    let state = toggleFolder(INITIAL_FOLDERS, "dir:src", "changes", false, defaults);
    expect(collapsedFolders(state, "changes", true, defaults).size).toBe(0);
    state = toggleFolder(state, "dir:web", "changes", true, defaults);
    expect([...collapsedFolders(state, "changes", true, defaults)]).toEqual(["dir:web"]);
    state = resetFilteredFolders(state);
    expect([...collapsedFolders(state, "changes", false, defaults)]).toEqual(["dir:src"]);
    expect(collapsedFolders(state, "changes", true, defaults).size).toBe(0);
  });

  // parity: P06-151, P06-152
  it("are kept apart for the changes, the repository and the changed files", () => {
    const state = toggleFolder(INITIAL_FOLDERS, "dir:src", "files", false, defaults);
    expect([...collapsedFolders(state, "files", false, defaults)].sort()).toEqual(["dir:docs", "dir:src"]);
    expect(collapsedFolders(state, "changedFiles", false, defaults).size).toBe(0);
    expect(collapsedFolders(state, "changes", false, defaults).size).toBe(0);
    // Another listing starts from the default again.
    expect([...collapsedFolders(resetFileFolders(state), "files", false, defaults)]).toEqual(["dir:docs"]);
  });

  // parity: P06-153
  it("open on the way to a file opened from elsewhere, in every list that can show it", () => {
    let state = withCollapsedFolders(INITIAL_FOLDERS, "files", false, new Set(["dir:a", "dir:a/b", "dir:c"]));
    state = withCollapsedFolders(state, "changedFiles", false, new Set(["dir:a/b"]));
    state = revealInFolders(state, "a/b/file.ts", defaults);
    expect([...state.files!]).toEqual(["dir:c"]);
    expect(state.changedFiles.size).toBe(0);
    expect([...ancestorFolderIds("a/b/file.ts")]).toEqual(["dir:a", "dir:a/b"]);
  });
});
