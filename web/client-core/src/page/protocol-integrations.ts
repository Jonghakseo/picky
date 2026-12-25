/** The Integrations page's part of the page protocol: connectors, MCP servers, and the GitHub card. */
import type { GithubConnectorSnapshot } from "@src/host/github/protocol";
import type { GmailSetup } from "@src/host/plugin-catalog-protocol";
import type { EventEnvelope } from "@src/protocol";

type Event<T extends EventEnvelope["type"]> = Extract<EventEnvelope, { type: T }>;
export type { GithubConnectorSnapshot, GmailSetup };
export type ConnectorStatus = Event<"connectorList">["connectors"][number];
export type ConnectorId = ConnectorStatus["id"];
export type McpListing = Pick<Event<"mcpServerList">, "configPath" | "servers" | "configErrors"> & { proposals: McpProposal[] };
export type McpProposal = NonNullable<Event<"mcpServerList">["proposals"]>[number];
export type McpScope = McpListing["servers"][number]["pickyScope"];

export interface ConnectorsState {
  /** The last list, at first the one of an earlier run. Null when there is none. */
  connectors: ConnectorStatus[] | null;
  /** Grows when a connection may have changed, whoever changed it: ask for the list again. */
  changes: number;
}

export interface McpState {
  /** Servers the main agent proposes, each until the user applied or dismissed it. Secrets are named, never sent. */
  proposals: McpProposal[];
  /** Grows when `mcp.json` changed, whoever changed it. client-core tells the conversations; a page lists again. */
  changes: number;
}

export interface GithubConnectorState {
  /** Null until the Host sent it, and while there is no connection. */
  connector: GithubConnectorSnapshot | null;
}

type Done = null;
type OnServer<Extra = unknown> = { name: string } & Extra;

export interface IntegrationCommands {
  "connectors.list": { args: Record<string, never>; result: { connectors: ConnectorStatus[] } };
  /**
   * Answers when the sign-in in the browser ends: five minutes at most. client-core opens Google's page, the daemon Notion's. Refused with
   * the daemon's code (`cancelled`, `denied`, `timeout`, ...).
   */
  "connectors.connect": { args: { id: ConnectorId; googleServices?: Array<"calendar" | "docs" | "drive" | "gmail"> }; result: Done };
  /** Ends that wait. */
  "connectors.cancel": { args: { id: ConnectorId }; result: Done };
  "connectors.disconnect": { args: { id: ConnectorId }; result: Done };
  /** The text of Google's client file. `project`: the one it names. */
  "connectors.setGmailClient": { args: { clientJson: string }; result: { project?: string } };
  "connectors.confirmGmail": { args: { enabled: boolean }; result: Done };
  "connectors.gmailSetup": { args: Record<string, never>; result: GmailSetup };
  /** A Pickle that does the setup in the user's browser. Its card opens. */
  "connectors.startGmailPickle": { args: Record<string, never>; result: { sessionId: string } };
  /** Starts every server that is on, so it can take two minutes. */
  "mcp.list": { args: Record<string, never>; result: McpListing };
  "mcp.add": { args: OnServer<{ configJson: string; scope: McpScope }>; result: Done };
  "mcp.update": { args: OnServer<{ enabled?: boolean; scope?: McpScope; configJson?: string }>; result: Done };
  "mcp.remove": { args: OnServer; result: Done };
  /** Answers when the sign-in in the browser ends. */
  "mcp.signIn": { args: OnServer; result: Done };
  "mcp.cancelSignIn": { args: OnServer; result: Done };
  "mcp.signOut": { args: OnServer; result: Done };
  /** `secrets` by the paths the proposal names. */
  "mcp.applyProposal": { args: { proposalId: string; secrets: Record<string, string>; scope: McpScope }; result: { name: string; needsSignIn: boolean; toolCount: number } };
  "mcp.dismissProposal": { args: { proposalId: string }; result: Done };
  /** `mcp.json` as the last listing named it, in the user's editor. */
  "mcp.openConfig": { args: Record<string, never>; result: Done };
  /** Looks at `gh` and its login again. */
  "githubConnector.refresh": { args: Record<string, never>; result: Done };
  "githubConnector.install": { args: Record<string, never>; result: Done };
  "githubConnector.cancelInstall": { args: Record<string, never>; result: Done };
  "githubConnector.login": { args: Record<string, never>; result: Done };
  "githubConnector.cancelLogin": { args: Record<string, never>; result: Done };
  "githubConnector.addScopes": { args: Record<string, never>; result: Done };
  "githubConnector.setWatching": { args: { enabled: boolean }; result: Done };
  /** The changed list is in the `github` topic before the result. */
  "githubConnector.saveStyle": { args: { id?: string; name: string; instruction: string; makeDefault?: boolean }; result: Done };
  "githubConnector.deleteStyle": { args: { id: string }; result: Done };
  "githubConnector.resetStyle": { args: { id: string }; result: Done };
  "githubConnector.previewStyle": { args: { instruction: string }; result: { context: string; isExample: boolean } };
}
