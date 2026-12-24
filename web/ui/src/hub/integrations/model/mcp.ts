/** One MCP server in the list, and the plain words for what can go wrong (`PickyMcpServerRowPresentation`, `PickyMcpErrorPresentation`). */
import type { EventEnvelope } from "@src/protocol";
import type { SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { lastComponent } from "../../plugins/shared/text";

type McpList = Extract<EventEnvelope, { type: "mcpServerList" }>;
export type McpServer = McpList["servers"][number];
export type McpProposal = NonNullable<McpList["proposals"]>[number];
export type McpSecret = McpProposal["secrets"][number];
export type McpScope = McpServer["pickyScope"];
export const SCOPES: readonly McpScope[] = ["all", "main"];
export const scopeTitle = (scope: McpScope): string => (scope === "main" ? t("hub.mcp.scope.main") : t("hub.mcp.scope.all"));

export type Entry = Record<string, unknown>;
/** Undefined when the text is not one JSON object. */
export function parseEntry(json: string): Entry | undefined {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Entry) : undefined;
  } catch {
    return undefined;
  }
}
export const wordOf = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));
export const wordsOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(wordOf) : []);
export const isRemote = (entry: Entry): boolean => typeof entry.url === "string" && entry.command === undefined;

/** Notion's server has its card, whatever the server is called. */
export const isNotionServer = ({ transport }: McpServer): boolean => transport.trim().toLowerCase().replace(/\/+$/, "") === "https://mcp.notion.com/mcp";

function hostOf(text: string): string | undefined {
  if (!URL.canParse(text)) return undefined;
  const { protocol, hostname } = new URL(text);
  return protocol === "http:" || protocol === "https:" ? hostname : undefined;
}
/** `docker · github-mcp-server`: the command and its last argument that is no flag, without path and version. */
function commandSummary(command: string, args: readonly string[], fallback: string): string {
  if (command === "") return fallback;
  const last = args.filter((arg) => !arg.startsWith("-")).at(-1);
  const name = last === undefined ? "" : lastComponent(last).replace(/:.*$/, "").replace(/(?<=.)@.*$/, "");
  return ["", ".", ".."].includes(name) ? command : `${command} \u00b7 ${name}`;
}
/** How it runs, in one quiet line: its command, or the host of its address. */
export function runSummary({ configJson, transport }: McpServer): string {
  const entry = configJson === undefined ? undefined : parseEntry(configJson);
  if (entry) return (isRemote(entry) ? hostOf(entry.url as string) : undefined) ?? commandSummary(typeof entry.command === "string" ? entry.command : "", wordsOf(entry.args), transport);
  const [command = "", ...args] = transport.split(/\s+/).filter(Boolean);
  return hostOf(transport) ?? commandSummary(command, args, transport);
}

export type McpMenuItem = "viewTools" | "scope" | "signOut" | "edit" | "remove";
export interface McpRow {
  summary: string;
  /** Named only when it is not the usual one. */
  scope?: string;
  offersSignIn: boolean;
  /** Off: the switch and the faded row say so, not a badge. */
  isDimmed: boolean;
  menu: McpMenuItem[];
}
export function mcpRow(server: McpServer): McpRow {
  const { pickyScope, usesOAuth, state, enabled, tools, configJson } = server;
  const menu: (McpMenuItem | false)[] = [tools.length > 0 && "viewTools", "scope", usesOAuth && state === "connected" && "signOut", configJson !== undefined && "edit", "remove"];
  return { summary: runSummary(server), offersSignIn: usesOAuth && state === "needs-auth", isDimmed: !enabled || state === "disabled", menu: menu.filter((item): item is McpMenuItem => item !== false), ...(pickyScope === "all" ? {} : { scope: scopeTitle(pickyScope) }) };
}

export function mcpState({ state, tools }: Pick<McpServer, "state" | "tools">): { icon: SymbolName; tone: "success" | "warning" | "danger" | "tertiary"; text: string } {
  switch (state) {
    case "connected": return { icon: "checkmark.circle.fill", tone: "success", text: t("hub.mcp.state.connected", tools.length) };
    case "connecting": return { icon: "arrow.triangle.2.circlepath", tone: "tertiary", text: t("hub.mcp.state.connecting") };
    case "needs-auth": return { icon: "person.badge.key", tone: "warning", text: t("hub.mcp.state.needsAuth") };
    case "failed": return { icon: "exclamationmark.triangle.fill", tone: "danger", text: t("hub.mcp.state.failed") };
    case "disabled": return { icon: "pause.circle", tone: "tertiary", text: t("hub.mcp.state.disabled") };
    // Also a state that a newer daemon has.
    default: return { icon: "bolt.horizontal.circle", tone: "tertiary", text: t("hub.mcp.state.disconnected") };
  }
}

export interface PlainError {
  summary: string;
  /** The original, for a bug report. */
  details?: string;
}
export function connectionError(raw: string): PlainError {
  const missing = /spawn\s+(\S+)\s+ENOENT/.exec(raw)?.[1];
  const command = missing === undefined ? "" : lastComponent(missing);
  if (command !== "") return { summary: command === "npx" ? t("hub.mcp.error.npxMissing") : t("hub.mcp.error.commandMissing", command), details: raw };
  const isRejected = /(?<![0-9A-Za-z])401(?![0-9A-Za-z])|unauthorized/i.test(raw);
  return { summary: isRejected ? t("hub.mcp.error.unauthorized") : t("hub.mcp.error.generic"), details: raw };
}
/** A broken `mcp.json`. The parser's words differ by version; some hold the place. */
export function configFileError(raw: string): PlainError {
  const at = (/\bposition\s+(\d+)/i.exec(raw) ?? /\b(?:char(?:acter)?|offset)\s+(\d+)/i.exec(raw))?.[1];
  return { summary: at === undefined ? t("hub.mcp.configError.generic") : t("hub.mcp.configError.position", Number(at)), details: raw };
}
