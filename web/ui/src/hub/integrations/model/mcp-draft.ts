/** What the user types about a server: a pasted block, or the edit form (`PickyMcpServerDraft`, `PickyMcpServerEditorDraft`). */
import { t } from "../../../i18n";
import { isRemote, parseEntry, wordOf, wordsOf, type Entry } from "./mcp";

/** What the daemon shows for a stored secret, and reads as "keep it" (`MCP_SECRET_MASK` in agentd/src/domain/mcp-server-config.ts). */
export const SECRET_MASK = "\u2022".repeat(8);

const sorted = (value: unknown): unknown => (typeof value !== "object" || value === null || Array.isArray(value) ? value : Object.fromEntries(Object.entries(value).sort(([one], [other]) => (one < other ? -1 : 1)).map(([key, inner]) => [key, sorted(inner)])));
export const entryText = (entry: Entry): string => JSON.stringify(sorted(entry), null, 2);

export interface NamedEntry {
  name: string;
  configJson: string;
}
const isServer = (value: unknown): boolean => typeof value === "object" && value !== null && (typeof (value as Entry).command === "string" || typeof (value as Entry).url === "string");

/** One entry with a name, or a block copied from another app: `mcpServers`, VS Code's `servers`, or a map of names. */
export function parsePasted(typedName: string, text: string): { servers: NamedEntry[] } | { error: string } {
  const name = typedName.trim();
  if (text.trim() === "") return { error: t("hub.mcp.add.error.empty") };
  const block = parseEntry(text);
  if (!block) return { error: t("hub.mcp.add.error.json") };
  if (isServer(block)) return name === "" ? { error: t("hub.mcp.add.error.name") } : { servers: [{ name, configJson: entryText(block) }] };
  const named = [block.mcpServers, block.servers].find((value): value is Entry => typeof value === "object" && value !== null) ?? block;
  const servers = Object.entries(named).filter(([, value]) => isServer(value)).sort(([one], [other]) => (one < other ? -1 : 1)).map(([key, value]) => ({ name: key, configJson: entryText(value as Entry) }));
  if (servers.length === 0) return { error: t("hub.mcp.add.error.noServer") };
  // A typed name renames the only one.
  return { servers: servers.length === 1 && name !== "" ? [{ ...servers[0]!, name }] : servers };
}

export interface Pair {
  /** Which row it is, while names change. */
  id: number;
  key: string;
  value: string;
  /** The file has a secret here that the form does not know. Left empty, it stays. */
  isStored: boolean;
}
export interface EntryForm {
  isRemote: boolean;
  command: string;
  /** One per line. */
  args: string;
  env: Pair[];
  url: string;
  headers: Pair[];
  /** Settings the form does not show go back as they came. */
  original: Entry;
}

const pairsOf = (value: unknown): Pair[] => (typeof value === "object" && value !== null && !Array.isArray(value) ? Object.entries(value) : []).sort(([one], [other]) => (one < other ? -1 : 1))
  .map(([key, inner], id) => (inner === SECRET_MASK ? { id, key, value: "", isStored: true } : { id, key, value: wordOf(inner), isStored: false }));
export const addedPair = (pairs: readonly Pair[]): Pair[] => [...pairs, { id: Math.max(-1, ...pairs.map(({ id }) => id)) + 1, key: "", value: "", isStored: false }];

export function readForm(json: string): EntryForm | undefined {
  const entry = parseEntry(json);
  return entry && {
    isRemote: isRemote(entry), command: typeof entry.command === "string" ? entry.command : "", args: wordsOf(entry.args).join("\n"), env: pairsOf(entry.env),
    url: typeof entry.url === "string" ? entry.url : "", headers: pairsOf(entry.headers), original: entry,
  };
}

const written = (pairs: readonly Pair[]): Entry | undefined => {
  const values = Object.fromEntries(pairs.map(({ key, value, isStored }) => [key.trim(), value === "" && isStored ? SECRET_MASK : value]).filter(([key]) => key !== ""));
  return Object.keys(values).length > 0 ? values : undefined;
};
/** The whole entry to save. */
export function formText({ isRemote: isHttp, command, args, env, url, headers, original }: EntryForm): string {
  const list = args.split("\n").map((arg) => arg.trim()).filter(Boolean);
  // A key without a value is left out of the text.
  return entryText(isHttp ? { ...original, url: url.trim(), headers: written(headers) } : { ...original, command: command.trim(), args: list.length > 0 ? list : undefined, env: written(env) });
}
