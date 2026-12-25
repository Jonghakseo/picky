/** The Integrations page's three models, for `host.shared`: they follow client-core from the first visit on, also while the page is hidden. */
import { effect } from "@preact/signals";
import type { GithubErrorCode } from "@src/host/github/protocol";
import { t } from "@ui/i18n";
import { createConnectors, type ConnectorsModel } from "@ui/hub/integrations/model/connector-store";
import type { ConnectorErrorCode } from "@ui/hub/integrations/model/connectors";
import { createGithub, type GithubModel } from "@ui/hub/integrations/model/github-store";
import { createMcp, type McpErrorCode, type McpModel } from "@ui/hub/integrations/model/mcp-store";
import type { HubHost } from "../host";
import { topicSignal } from "../../page/source";
import { ask, done, tell } from "./result";

export interface Integrations {
  connectors: ConnectorsModel;
  github: GithubModel;
  mcp: McpModel;
}

const WORKING: ReadonlySet<string> = new Set(["queued", "running", "waiting_for_input", "blocked"]);

/** Runs `act` with every new value of a counter client-core grows, and when the Host is back. */
function onChange(host: HubHost, count: () => number | undefined, act: () => void): void {
  let seen: number | undefined;
  let wasConnected = host.isConnected.peek();
  effect(() => {
    const [now, isConnected] = [count(), host.isConnected.value];
    const isNews = (now !== undefined && seen !== undefined && now !== seen) || (isConnected && !wasConnected);
    if (now !== undefined) seen = now;
    wasConnected = isConnected;
    if (isNews) act();
  });
}

function connectorsModel(host: HubHost): ConnectorsModel {
  const { source, shell } = host;
  const { value: topic } = topicSignal(source, "connectors");
  const { value: dock } = topicSignal(source, "dock");
  const model = createConnectors({
    async list() {
      const result = await ask(host, "connectors.list", {});
      return result.ok ? { ok: true, value: result.value.connectors } : result;
    },
    connect: (id, services) => done<"connectors.connect", ConnectorErrorCode>(host, "connectors.connect", { id, ...(services ? { googleServices: [...services] } : {}) }),
    cancel: (id) => void tell(host, "connectors.cancel", { id }),
    disconnect: (id) => done(host, "connectors.disconnect", { id }),
    setGmailClient: (clientJson) => ask<"connectors.setGmailClient", ConnectorErrorCode>(host, "connectors.setGmailClient", { clientJson }),
    confirmGmail: (enabled) => done(host, "connectors.confirmGmail", { enabled }),
    async listMcpServers() {
      const result = await ask(host, "mcp.list", {});
      return result.ok ? { ok: true, value: result.value.servers } : result;
    },
    async gmailSetup() {
      const result = await source.command("connectors.gmailSetup", {});
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    },
    async startGmailPickle() {
      const outcome = await source.command("connectors.startGmailPickle", {});
      if (outcome.ok) return outcome.value.sessionId;
      throw new Error(outcome.error.code === "notFound" ? t("hub.pickleLaunch.error.notProjected") : outcome.error.message);
    },
    isPickleWorking: (id) => WORKING.has(dock.value?.rows[id]?.status ?? ""),
    openPickle: (id) => void host.openPickle(id),
    openUrl: (url) => shell.openExternal(url),
  });
  effect(() => { const known = topic.value?.connectors; if (known) model.receive(known); });
  onChange(host, () => topic.value?.changes, model.changed);
  return model;
}

function githubModel(host: HubHost): GithubModel {
  const { source, shell } = host;
  const { value: topic } = topicSignal(source, "githubConnector");
  const { value: followed } = topicSignal(source, "github");
  const model = createGithub({
    refresh: () => done<"githubConnector.refresh", GithubErrorCode>(host, "githubConnector.refresh", {}),
    install: () => done<"githubConnector.install", GithubErrorCode>(host, "githubConnector.install", {}),
    cancelInstall: () => done<"githubConnector.cancelInstall", GithubErrorCode>(host, "githubConnector.cancelInstall", {}),
    login: () => done<"githubConnector.login", GithubErrorCode>(host, "githubConnector.login", {}),
    cancelLogin: () => done<"githubConnector.cancelLogin", GithubErrorCode>(host, "githubConnector.cancelLogin", {}),
    addScopes: () => done<"githubConnector.addScopes", GithubErrorCode>(host, "githubConnector.addScopes", {}),
    setWatching: (enabled) => done<"githubConnector.setWatching", GithubErrorCode>(host, "githubConnector.setWatching", { enabled }),
    saveStyle: (style) => done<"githubConnector.saveStyle", GithubErrorCode>(host, "githubConnector.saveStyle", style),
    deleteStyle: (id) => done<"githubConnector.deleteStyle", GithubErrorCode>(host, "githubConnector.deleteStyle", { id }),
    resetStyle: (id) => done<"githubConnector.resetStyle", GithubErrorCode>(host, "githubConnector.resetStyle", { id }),
    previewStyle: (instruction) => ask(host, "githubConnector.previewStyle", { instruction }),
    copy: (text) => void tell(host, "shell.writeClipboard", { text }),
    openUrl: (url) => shell.openExternal(url),
  });
  let revision = 0;
  effect(() => {
    const [state, styles] = [topic.value, followed.value?.styles];
    if (!state?.connector) return model.connectionChanged();
    model.receive(state.connector);
    if (styles) model.receiveStyles({ revision: (revision += 1), styles });
  });
  return model;
}

function mcpModel(host: HubHost): McpModel {
  const { source } = host;
  const { value: topic } = topicSignal(source, "mcp");
  const model = createMcp({
    list: () => ask<"mcp.list", McpErrorCode>(host, "mcp.list", {}),
    add: ({ name, configJson }, scope) => done<"mcp.add", McpErrorCode>(host, "mcp.add", { name, configJson, scope }),
    update: (name, { pickyScope, ...change }) => done<"mcp.update", McpErrorCode>(host, "mcp.update", { name, ...change, ...(pickyScope ? { scope: pickyScope } : {}) }),
    remove: (name) => done<"mcp.remove", McpErrorCode>(host, "mcp.remove", { name }),
    signIn: (name) => done<"mcp.signIn", McpErrorCode>(host, "mcp.signIn", { name }),
    cancelSignIn: (name) => void tell(host, "mcp.cancelSignIn", { name }),
    signOut: (name) => done<"mcp.signOut", McpErrorCode>(host, "mcp.signOut", { name }),
    apply: (proposalId, secrets, scope) => ask<"mcp.applyProposal", McpErrorCode>(host, "mcp.applyProposal", { proposalId, secrets: { ...secrets }, scope }),
    dismiss: (proposalId) => done<"mcp.dismissProposal", McpErrorCode>(host, "mcp.dismissProposal", { proposalId }),
    async ask(text) {
      const outcome = await source.command("main.send", { text });
      if (!outcome.ok) throw new Error(outcome.error.code === "notConnected" ? t("hub.mcp.ask.error.unavailable") : outcome.error.message);
    },
    openFile: () => void tell(host, "mcp.openConfig", {}),
  });
  effect(() => { const proposals = topic.value?.proposals; if (proposals) model.receiveProposals(proposals); });
  onChange(host, () => topic.value?.changes, model.changed);
  return model;
}

export const integrations = (host: HubHost): Integrations => ({ connectors: connectorsModel(host), github: githubModel(host), mcp: mcpModel(host) });
