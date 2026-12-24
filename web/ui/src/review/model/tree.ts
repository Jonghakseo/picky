/**
 * The sidebar's folder tree and which of its folders are folded.
 * Ports `PickyReviewTreeBuilder` (PickyReviewPolicies.swift) and PickyReviewSidebarFolderState.swift.
 */

export interface TreeNode {
  /** `dir:<path>` or `file:<path>`. A joined chain of folders carries its deepest folder's id. */
  id: string;
  name: string;
  readonly path?: string;
  children: TreeNode[];
  /** Every file below, in the shown order. */
  filePaths: string[];
}

export interface TreeRow {
  readonly node: TreeNode;
  readonly depth: number;
}

const collators = new Map<string, Intl.Collator>();

/** `localizedStandardCompare`: file2 before file10, letters without case first. */
function collator(locale = "en"): Intl.Collator {
  let known = collators.get(locale);
  if (!known) collators.set(locale, (known = new Intl.Collator(locale, { numeric: true })));
  return known;
}

export function isFolder(node: TreeNode): boolean {
  return node.path === undefined;
}

export function buildTree(paths: readonly string[], locale?: string): TreeNode[] {
  const root: TreeNode = { id: "dir:", name: "", children: [], filePaths: [] };
  const folders = new Map<string, TreeNode>();
  for (const path of paths) {
    let node = root;
    let prefix = "";
    const components = path.split("/").filter((component) => component !== "");
    for (const component of components.slice(0, -1)) {
      prefix += (prefix === "" ? "" : "/") + component;
      let folder = folders.get(prefix);
      if (!folder) {
        folder = { id: `dir:${prefix}`, name: component, children: [], filePaths: [] };
        node.children.push(folder);
        folders.set(prefix, folder);
      }
      node = folder;
    }
    node.children.push({ id: `file:${path}`, name: components.at(-1) ?? path, path, children: [], filePaths: [path] });
  }
  finish(root, true, collator(locale));
  return root.children;
}

function finish(node: TreeNode, isRoot: boolean, order: Intl.Collator): void {
  for (const child of node.children) finish(child, false, order);
  if (node.path !== undefined) return;
  // A folder holding only one folder is drawn as one row: agentd/src/domain.
  while (!isRoot && node.children.length === 1 && isFolder(node.children[0]!)) {
    const only = node.children[0]!;
    node.name += `/${only.name}`;
    node.id = only.id;
    node.children = only.children;
  }
  node.children.sort((a, b) => (isFolder(a) === isFolder(b) ? order.compare(a.name, b.name) : isFolder(a) ? -1 : 1));
  const files: string[] = [];
  for (const child of node.children) for (const path of child.filePaths) files.push(path);
  node.filePaths = files;
}

/** The rows a tree shows while the folders in `collapsed` are folded. */
export function flattenTree(nodes: readonly TreeNode[], collapsed: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const visit = (list: readonly TreeNode[], depth: number): void => {
    for (const node of list) {
      rows.push({ node, depth });
      if (isFolder(node) && !collapsed.has(node.id)) visit(node.children, depth + 1);
    }
  };
  visit(nodes, 0);
  return rows;
}

export function folderIds(nodes: readonly TreeNode[]): Set<string> {
  const ids = new Set<string>();
  const visit = (node: TreeNode): void => {
    if (!isFolder(node)) return;
    ids.add(node.id);
    node.children.forEach(visit);
  };
  nodes.forEach(visit);
  return ids;
}

/** Every folder id on the way to `path`, joined into a chain or not. */
export function ancestorFolderIds(path: string): Set<string> {
  const ids = new Set<string>();
  let prefix = "";
  for (const component of path.split("/").filter((part) => part !== "").slice(0, -1)) {
    prefix += (prefix === "" ? "" : "/") + component;
    ids.add(`dir:${prefix}`);
  }
  return ids;
}

/** Folders with none of `paths` below them: where a large repository tree starts folded. */
export function foldersWithout(paths: ReadonlySet<string>, nodes: readonly TreeNode[]): Set<string> {
  const result = new Set<string>();
  const holds = (node: TreeNode): boolean => {
    if (node.path !== undefined) return paths.has(node.path);
    let found = false;
    for (const child of node.children) if (holds(child)) found = true;
    if (!found) result.add(node.id);
    return found;
  };
  for (const node of nodes) holds(node);
  return result;
}

/** The paths a sidebar lists before the filter: the changed files, or the repository plus files the diff deleted. */
export function treePaths(source: { mode: "changes" | "files"; changedOnly: boolean; diffPaths: readonly string[]; listed: readonly string[] }): string[] {
  if (source.mode === "changes" || source.changedOnly) return [...source.diffPaths];
  const listed = new Set(source.listed);
  return [...source.listed, ...source.diffPaths.filter((path) => !listed.has(path))];
}

/** A filter matches any part of the path, without case; a blank one is no filter. */
export function filterPaths(paths: readonly string[], query: string): readonly string[] {
  const needle = query.trim().toLowerCase();
  return needle === "" ? paths : paths.filter((path) => path.toLowerCase().includes(needle));
}

/** The trees whose folded folders are kept apart. */
export type FolderTree = "changes" | "files" | "changedFiles";

/** `files` is undefined until the reviewer touches that tree: its default applies. `filtered` lasts for one query. */
export interface FolderState {
  readonly changes: ReadonlySet<string>;
  readonly files?: ReadonlySet<string>;
  readonly changedFiles: ReadonlySet<string>;
  readonly filtered: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();
export const INITIAL_FOLDERS: FolderState = { changes: NONE, changedFiles: NONE, filtered: NONE };

export function collapsedFolders(state: FolderState, tree: FolderTree, isFiltering: boolean, defaultFiles: () => ReadonlySet<string>): ReadonlySet<string> {
  if (isFiltering) return state.filtered;
  return tree === "files" ? (state.files ?? defaultFiles()) : state[tree];
}

export function withCollapsedFolders(state: FolderState, tree: FolderTree, isFiltering: boolean, folders: ReadonlySet<string>): FolderState {
  return { ...state, [isFiltering ? "filtered" : tree]: folders };
}

export function toggleFolder(state: FolderState, id: string, tree: FolderTree, isFiltering: boolean, defaultFiles: () => ReadonlySet<string>): FolderState {
  const next = new Set(collapsedFolders(state, tree, isFiltering, defaultFiles));
  if (!next.delete(id)) next.add(id);
  return withCollapsedFolders(state, tree, isFiltering, next);
}

/** Opens the folders on the way to `path` in every list that can show it. */
export function revealInFolders(state: FolderState, path: string, defaultFiles: () => ReadonlySet<string>): FolderState {
  const ancestors = ancestorFolderIds(path);
  const without = (folders: ReadonlySet<string>): Set<string> => new Set([...folders].filter((id) => !ancestors.has(id)));
  return { ...state, files: without(state.files ?? defaultFiles()), changedFiles: without(state.changedFiles), filtered: without(state.filtered) };
}

/** Another listing starts the full tree from its default again. */
export function resetFileFolders({ files: _files, ...rest }: FolderState): FolderState {
  return rest;
}

/** Another query or viewer: choices made under the filter no longer apply. */
export function resetFilteredFolders(state: FolderState): FolderState {
  return { ...state, filtered: NONE };
}
