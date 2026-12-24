/** What the main agent proposes, before anything is saved (`PickyMcpServerProposalPresentation`). */
import { t } from "../../../i18n";
import { isRemote, parseEntry, wordOf, wordsOf, type Entry, type McpProposal } from "./mcp";
import { entryText, SECRET_MASK } from "./mcp-draft";

export interface FieldChange {
  /** `command`, `args`, `env.NAME`, `headers.NAME`, or another key. */
  field: string;
  before?: string;
  after?: string;
}
export interface ProposalView {
  badge: string;
  hasFailed: boolean;
  isRemote: boolean;
  /** The command line, or the address. */
  target: string;
  /** Remote and without an Authorization header. */
  signsInWithBrowser: boolean;
  /** Per key, behind "Show JSON". */
  changes: FieldChange[];
  /** What an update changes, a line each. */
  lines: string[];
}

const inner = (value: unknown): Entry => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Entry) : {});
const commandLine = (entry: Entry): string | undefined => (typeof entry.command === "string" && entry.command !== "" ? [entry.command, ...wordsOf(entry.args)].join(" ") : undefined);
const keysOf = (...records: Entry[]): string[] => [...new Set(records.flatMap(Object.keys))].sort();

function flat(entry: Entry): Record<string, string> {
  return Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "pickyScope").flatMap(([key, value]) => {
    if (key === "env" || key === "headers") return Object.entries(inner(value)).map(([name, text]) => [`${key}.${name}`, wordOf(text)]);
    return [[key, Array.isArray(value) ? wordsOf(value).join(" ") : typeof value === "object" && value !== null ? entryText(value as Entry) : wordOf(value)]];
  }));
}
function fieldChanges(before: Entry, after: Entry): FieldChange[] {
  const [old, next] = [flat(before), flat(after)];
  return keysOf(old, next).filter((field) => old[field] !== next[field]).map((field) => ({ field, before: old[field], after: next[field] }));
}

/** A secret says that it changes, never to what. */
function changeLine(label: string, before: string | undefined, after: string | undefined, isSecret = false): string[] {
  if (before === after) return [];
  if (before === undefined) return [isSecret ? t("hub.mcp.review.change.added", label) : t("hub.mcp.review.change.addedValue", label, after!)];
  if (after === undefined) return [isSecret ? t("hub.mcp.review.change.removed", label) : t("hub.mcp.review.change.removedValue", label, before)];
  return [t("hub.mcp.review.change.changed", label, isSecret ? SECRET_MASK : before, isSecret ? SECRET_MASK : after)];
}
const kindName = (entry: Entry): string => (isRemote(entry) ? t("hub.mcp.edit.meta.http") : t("hub.mcp.edit.meta.stdio"));
const SHOWN = ["url", "command", "args", "env", "headers", "pickyScope"];

function changeLines(before: Entry, after: Entry, secrets: ReadonlySet<string>): string[] {
  const named = (section: "env" | "headers", label: (name: string) => string): string[] => {
    const [old, next] = [inner(before[section]), inner(after[section])];
    return keysOf(old, next).flatMap((name) => {
      const [was, is] = [old, next].map((values) => (name in values ? wordOf(values[name]) : undefined));
      return changeLine(label(name), was, is, secrets.has(`${section}.${name}`) || was === SECRET_MASK || is === SECRET_MASK);
    });
  };
  const rest = (entry: Entry): Entry => Object.fromEntries(Object.entries(entry).filter(([key]) => !SHOWN.includes(key)));
  const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
  return [
    ...(isRemote(before) === isRemote(after) ? [] : [t("hub.mcp.review.change.transport", kindName(before), kindName(after))]),
    ...changeLine(t("hub.mcp.review.url"), text(before.url), text(after.url)), ...changeLine(t("hub.mcp.edit.command"), commandLine(before), commandLine(after)),
    ...named("env", (name) => t("hub.mcp.review.change.env", name)), ...named("headers", (name) => t("hub.mcp.review.change.header", name)),
    ...fieldChanges(rest(before), rest(after)).flatMap(({ field, before: was, after: is }) => changeLine(field, was, is)),
  ];
}

export function proposalView({ kind, configJson, previousConfigJson, secrets, error }: McpProposal): ProposalView {
  const entry = parseEntry(configJson) ?? {};
  const before = previousConfigJson === undefined ? undefined : (parseEntry(previousConfigJson) ?? {});
  const isHttp = isRemote(entry);
  return {
    badge: error !== undefined ? t("hub.mcp.proposal.failed") : kind === "add" ? t("hub.mcp.proposal.pending") : t("hub.mcp.proposal.pendingUpdate"), hasFailed: error !== undefined,
    isRemote: isHttp, target: isHttp ? (entry.url as string) : [typeof entry.command === "string" ? entry.command : "", ...wordsOf(entry.args)].join(" "),
    signsInWithBrowser: isHttp && !Object.keys(inner(entry.headers)).some((name) => name.toLowerCase() === "authorization"),
    changes: before ? fieldChanges(before, entry) : [], lines: before && kind === "update" ? changeLines(before, entry, new Set(secrets.map(({ path }) => path))) : [],
  };
}

/** The key's own name: `env.SENTRY_TOKEN` is `SENTRY_TOKEN`. */
export const secretKey = (path: string): string => path.slice(path.indexOf(".") + 1);
/** An addition has no saved value to fall back on. */
export const lacksSecret = ({ kind, secrets }: McpProposal, typed: Readonly<Record<string, string>>): boolean => kind === "add" && secrets.some(({ path }) => (typed[path] ?? "").trim() === "");

/**
 * The entry as text to go on with by hand, with the typed secrets in place. What nobody typed for an addition shows the agent's
 * template, since the mask would be saved as it stands; for an update the mask keeps the stored value.
 */
export function manualText({ kind, configJson, secrets }: McpProposal, typed: Readonly<Record<string, string>>): string {
  const entry = { ...(parseEntry(configJson) ?? {}) };
  for (const { path, template } of secrets) {
    const [section, name] = [path.slice(0, path.indexOf(".")), secretKey(path)];
    if (typeof entry[section] !== "object" || entry[section] === null) continue;
    const value = (typed[path] ?? "").trim();
    if (value !== "") entry[section] = { ...inner(entry[section]), [name]: template?.replaceAll("{secret}", value) ?? value };
    else if (kind === "add") entry[section] = { ...inner(entry[section]), [name]: template ?? "" };
  }
  return entryText(entry);
}
