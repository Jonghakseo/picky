/** The Integrations page: service connections, MCP servers, and the GitHub card. */
import { z } from "zod";
import { GithubBuiltInStyleIdSchema, GITHUB_STYLE_INSTRUCTION_MAX, GITHUB_STYLE_NAME_MAX, type GithubResponsePreviewEvent } from "@src/host/github/protocol";
import { HostCommandError } from "../host/errors";
import type { HostCommand, HostFrame } from "../host/host-client";
import { requestReply } from "../host/request-reply";
import type { CommandArgs, CommandName, CommandValue } from "../page/protocol";
import type { ConnectorId, ConnectorStatus, McpListing } from "../page/protocol-integrations";
import { CommandRefusal, Id, MAX_TEXT_CHARS, Nothing, sendToHost, type CommandContext, type Rows } from "./context";
import { operate } from "./daemon-answer";

// The Mac's limits (P09-216).
const CONNECTOR_TIMEOUT_MS = 60_000;
/** The daemon gives a browser sign-in five minutes. */
const SIGN_IN_TIMEOUT_MS = 330_000;
const MCP_LIST_TIMEOUT_MS = 120_000;
const MCP_APPLY_TIMEOUT_MS = 150_000;
const GITHUB_TIMEOUT_MS = 120_000;

const Connector = z.object({ id: z.enum(["notion", "google", "gmail"]) });
const ServerName = z.string().min(1).max(200);
const Server = z.object({ name: ServerName });
const Scope = z.enum(["all", "main"]);
const ConfigJson = z.string().min(1).max(MAX_TEXT_CHARS);
const StyleId = z.object({ id: z.string().min(1).max(100) });

type CreatePickle = (args: CommandArgs<"pickle.create">, context: CommandContext) => Promise<CommandValue<"pickle.create">>;

export function integrationRows(createPickle: CreatePickle): Rows<Extract<CommandName, `connectors.${string}` | `mcp.${string}` | `githubConnector.${string}`>> {
  return {
    "connectors.list": {
      args: Nothing,
      run: async (_args, context, signal) => ({ connectors: (await operate(context, { type: "listConnectors" }, { reply: "connectorList", timeoutMs: CONNECTOR_TIMEOUT_MS, signal })).connectors as ConnectorStatus[] }),
    },
    "connectors.connect": {
      args: Connector.extend({ googleServices: z.array(z.enum(["calendar", "docs", "drive", "gmail"])).optional() }),
      run: ({ id, googleServices }, context) => signIn(context, id, { type: "connectConnector", connectorId: id, ...(googleServices ? { googleServices } : {}) }),
    },
    "connectors.cancel": { args: Connector, run: ({ id }, context) => sendToHost(context, { type: "cancelConnectorSignIn", connectorId: id }) },
    "connectors.disconnect": { args: Connector, run: ({ id }, context) => onConnector(context, { type: "disconnectConnector", connectorId: id }) },
    "connectors.setGmailClient": {
      args: z.object({ clientJson: z.string().min(1).max(20_000) }),
      run: async (args, context) => {
        const { connector } = await operate(context, { type: "setGmailClient", ...args }, { reply: "connectorOperationCompleted", timeoutMs: CONNECTOR_TIMEOUT_MS });
        const project = (connector as ConnectorStatus | undefined)?.clientProjectId;
        return project === undefined ? {} : { project };
      },
    },
    "connectors.confirmGmail": {
      args: z.object({ enabled: z.boolean() }),
      run: async ({ enabled }, context) => done(operate(context, { type: "updateConnectorSettings", connectorId: "gmail", confirmGmail: enabled }, { reply: "connectorList", timeoutMs: CONNECTOR_TIMEOUT_MS })),
    },
    "connectors.gmailSetup": { args: Nothing, run: async (_args, context) => await gmailSetup(context) },
    "connectors.startGmailPickle": {
      args: Nothing,
      run: async (_args, context) => {
        const { instruction } = await gmailSetup(context);
        const { sessionId, firstMessage } = await createPickle({ text: instruction }, context);
        // The Pickle is there either way; without its task it is of no use to the card.
        if (typeof firstMessage === "object") throw new CommandRefusal(firstMessage.code, firstMessage.message);
        context.ui.openCard(sessionId, { active: true });
        context.touch("ui");
        return { sessionId };
      },
    },

    "mcp.list": {
      args: Nothing,
      run: async (_args, context, signal) => {
        const { configPath, servers, configErrors, proposals = [] } = await operate(context, { type: "listMcpServers" }, { reply: "mcpServerList", timeoutMs: MCP_LIST_TIMEOUT_MS, signal }) as HostFrame & McpListing;
        return { ...(configPath === undefined ? {} : { configPath }), servers, configErrors, proposals };
      },
    },
    "mcp.add": { args: Server.extend({ configJson: ConfigJson, scope: Scope }), run: ({ scope, ...server }, context) => onServer(context, { type: "addMcpServer", ...server, pickyScope: scope }) },
    "mcp.update": {
      args: Server.extend({ enabled: z.boolean().optional(), scope: Scope.optional(), configJson: ConfigJson.optional() }),
      run: ({ scope, ...change }, context) => onServer(context, { type: "updateMcpServer", ...change, ...(scope ? { pickyScope: scope } : {}) }),
    },
    "mcp.remove": { args: Server, run: (args, context) => onServer(context, { type: "removeMcpServer", ...args }) },
    "mcp.signIn": { args: Server, run: (args, context) => onServer(context, { type: "signInMcpServer", ...args }, SIGN_IN_TIMEOUT_MS) },
    "mcp.cancelSignIn": { args: Server, run: (args, context) => sendToHost(context, { type: "cancelMcpServerSignIn", ...args }) },
    "mcp.signOut": { args: Server, run: (args, context) => onServer(context, { type: "signOutMcpServer", ...args }) },
    "mcp.applyProposal": {
      args: z.object({ proposalId: Id, secrets: z.record(z.string(), z.string().max(MAX_TEXT_CHARS)), scope: Scope }),
      run: async ({ scope, ...args }, context) => {
        const { name, state, toolCount } = await operate(context, { type: "applyMcpServerProposal", ...args, pickyScope: scope }, { reply: "mcpServerOperationCompleted", timeoutMs: MCP_APPLY_TIMEOUT_MS });
        return { name: String(name), needsSignIn: state === "needs-auth", toolCount: typeof toolCount === "number" ? toolCount : 0 };
      },
    },
    "mcp.dismissProposal": { args: z.object({ proposalId: Id }), run: (args, context) => onServer(context, { type: "dismissMcpServerProposal", ...args }) },
    "mcp.openConfig": {
      args: Nothing,
      run: async (_args, { extensions, shell }) => {
        if (!shell) throw new CommandRefusal("noShell", "This needs the Picky app.");
        if (extensions.mcpConfigPath === undefined) throw new CommandRefusal("notFound", "There is no mcp.json yet.");
        await shell.openFile(extensions.mcpConfigPath);
        return null;
      },
    },

    "githubConnector.refresh": { args: Nothing, run: (_args, context) => toGithub(context, { type: "githubStatus", refresh: true }) },
    "githubConnector.install": { args: Nothing, run: (_args, context) => toGithub(context, { type: "githubInstall" }) },
    "githubConnector.cancelInstall": { args: Nothing, run: (_args, context) => toGithub(context, { type: "githubCancelInstall" }) },
    "githubConnector.login": { args: Nothing, run: (_args, context) => toGithub(context, { type: "githubLogin" }) },
    "githubConnector.cancelLogin": { args: Nothing, run: (_args, context) => toGithub(context, { type: "githubCancelLogin" }) },
    "githubConnector.addScopes": { args: Nothing, run: (_args, context) => toGithub(context, { type: "githubAddScopes" }) },
    "githubConnector.setWatching": { args: z.object({ enabled: z.boolean() }), run: (args, context) => toGithub(context, { type: "githubSetWatching", ...args }) },
    "githubConnector.saveStyle": {
      args: z.object({ id: StyleId.shape.id.optional(), name: z.string().min(1).max(GITHUB_STYLE_NAME_MAX), instruction: z.string().min(1).max(GITHUB_STYLE_INSTRUCTION_MAX), makeDefault: z.boolean().optional() }),
      run: ({ id, ...style }, context) => toGithub(context, { type: "githubSaveResponseStyle", ...style, ...(id === undefined ? {} : { styleId: id }) }),
    },
    "githubConnector.deleteStyle": { args: StyleId, run: ({ id }, context) => toGithub(context, { type: "githubDeleteResponseStyle", styleId: id }) },
    "githubConnector.resetStyle": { args: z.object({ id: GithubBuiltInStyleIdSchema }), run: ({ id }, context) => toGithub(context, { type: "githubResetResponseStyle", styleId: id }) },
    "githubConnector.previewStyle": {
      args: z.object({ instruction: z.string().max(GITHUB_STYLE_INSTRUCTION_MAX) }),
      run: async (args, context) => {
        const preview = await requestReply(context.host, { type: "githubResponsePreview", ...args }, "githubResponsePreview", CONNECTOR_TIMEOUT_MS) as HostFrame & GithubResponsePreviewEvent;
        return { context: preview.context, isExample: preview.example };
      },
    },
  };
}

async function signIn(context: CommandContext, id: ConnectorId, command: HostCommand): Promise<null> {
  const { signingIn } = context.extensions;
  if (signingIn.has(id)) throw new HostCommandError("This connection is being made already.", "alreadyConnecting");
  signingIn.add(id);
  try {
    return await onConnector(context, command, SIGN_IN_TIMEOUT_MS);
  } finally {
    signingIn.delete(id);
  }
}

function onConnector(context: CommandContext, command: HostCommand, timeoutMs = CONNECTOR_TIMEOUT_MS): Promise<null> {
  return done(operate(context, command, { reply: "connectorOperationCompleted", timeoutMs }));
}

function onServer(context: CommandContext, command: HostCommand, timeoutMs?: number): Promise<null> {
  return done(operate(context, command, { reply: "mcpServerOperationCompleted", ...(timeoutMs === undefined ? {} : { timeoutMs }) }));
}

function toGithub(context: CommandContext, command: HostCommand): Promise<null> {
  return sendToHost(context, command, GITHUB_TIMEOUT_MS);
}

async function gmailSetup({ extensions, settings }: CommandContext) {
  return (await extensions.plugins.ask({ type: "getGmailSetup", language: settings.language }, "gmailSetup")).setup;
}

async function done(work: Promise<unknown>): Promise<null> {
  await work;
  return null;
}
