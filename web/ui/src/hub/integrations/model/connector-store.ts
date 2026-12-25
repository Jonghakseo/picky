/** The service cards' state (`PickyHubConnectorsViewModel`). The daemon keeps the connections; this page starts from the last list it saw. */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { GmailSetup } from "@src/host/plugin-catalog-protocol";
import { t } from "../../../i18n";
import { failureText, settled, type Failure, type Result } from "../../plugins/shared/result";
import { connectorCard, knownConnectors, statusOf, type ConnectorCard, type ConnectorErrorCode, type ConnectorId, type ConnectorStatus, type GoogleService } from "./connectors";
import { isNotionServer, type McpServer } from "./mcp";

export interface ConnectorsPort {
  list(): Promise<Result<readonly ConnectorStatus[]>>;
  /** Answers when the sign-in in the browser, which client-core opens, ends: five minutes at most. */
  connect(id: ConnectorId, services?: readonly GoogleService[]): Promise<Result<void, ConnectorErrorCode>>;
  /** Ends that wait; the `connect` then answers `cancelled`. */
  cancel(id: ConnectorId): void;
  disconnect(id: ConnectorId): Promise<Result>;
  /** The project the file names, if any. */
  setGmailClient(text: string): Promise<Result<{ project?: string }, ConnectorErrorCode>>;
  confirmGmail(isOn: boolean): Promise<Result>;
  listMcpServers(): Promise<Result<readonly McpServer[]>>;
  /** The console pages of the manual steps. */
  gmailSetup(): Promise<Pick<GmailSetup, "pages">>;
  /** The new Pickle's id, once it has its task. Rejects with words for the user. */
  startGmailPickle(): Promise<string>;
  isPickleWorking(id: string): boolean;
  openPickle(id: string): void;
  openUrl(url: string): void;
}

export interface ConnectorsState {
  connectors: readonly ConnectorStatus[];
  hasLoaded: boolean;
  loadError?: string;
  connecting: readonly ConnectorId[];
  busy: readonly ConnectorId[];
  errors: Partial<Record<ConnectorId, string>>;
  /** Kept in memory only: after a restart the card shows Gmail's own state. */
  setupPickle?: string;
}

export type ClientOutcome = { kind: "saved"; project?: string } | { kind: "rejected"; text: string };

export interface ConnectorsModel {
  state: ReadonlySignal<ConnectorsState>;
  port: ConnectorsPort;
  status(id: ConnectorId): ConnectorStatus;
  card(id: ConnectorId): ConnectorCard;
  /** The page was opened. */
  open(): void;
  refresh(): Promise<void>;
  connect(id: ConnectorId, services?: readonly GoogleService[]): Promise<void>;
  cancel(id: ConnectorId): void;
  disconnect(id: ConnectorId): Promise<void>;
  confirmGmail(isOn: boolean): Promise<void>;
  setGmailClient(text: string): Promise<ClientOutcome>;
  startGmailPickle(): Promise<void>;
  /** The server behind Notion's card, for its tools; a failure is on the card. */
  notionServer(): Promise<McpServer | undefined>;
  /** A list this page did not ask for: the one of an earlier run, or another page's. */
  receive(connectors: readonly ConnectorStatus[]): void;
  /** The daemon says that a connection may have changed. */
  changed(): void;
}

/** Undefined for a cancel, which is the user's own choice. The daemon's words are English and for the log. */
function connectFailure(failure: Failure<ConnectorErrorCode>): string | undefined {
  if (failure.kind === "timedOut" || failure.kind === "disconnected") return t("hub.connectors.error.connect.reason", failureText(failure));
  switch (failure.kind === "rejected" ? failure.code : undefined) {
    case "cancelled": return undefined;
    case "timeout": return t("hub.connectors.error.timeout");
    case "denied": return t("hub.connectors.error.denied");
    case "alreadyConnecting": return t("hub.connectors.error.alreadyConnecting");
    case "clientNotConfigured": return t("hub.connectors.status.unavailable.client");
    case "secretStoreUnavailable": return t("hub.connectors.status.unavailable.secretStore");
    case "invalidClientFile": return t("hub.connectors.gmail.file.invalid");
    case "wrongClientType": return t("hub.connectors.gmail.file.wrongType");
    default: return t("hub.connectors.error.connect");
  }
}

export function createConnectors(port: ConnectorsPort, remembered: readonly ConnectorStatus[] = []): ConnectorsModel {
  const start = knownConnectors(remembered);
  const state = signal<ConnectorsState>({ connectors: start, hasLoaded: start.length > 0, connecting: [], busy: [], errors: {} });
  const set = (part: Partial<ConnectorsState>): void => { state.value = { ...state.peek(), ...part }; };
  const setError = (id: ConnectorId, text?: string): void => set({ errors: { ...state.peek().errors, [id]: text } });
  let turn = 0;
  let hasAsked = false;

  const refresh = async (): Promise<void> => {
    const own = ++turn;
    hasAsked = true;
    set({ loadError: undefined });
    const result = await settled(port.list());
    // A later refresh owns the cards.
    if (own !== turn) return;
    if (!result.ok) return set({ hasLoaded: true, loadError: failureText(result.failure) });
    const connectors = knownConnectors(result.value);
    set({ hasLoaded: true, connectors, ...(statusOf(connectors, "gmail").state === "connected" ? { setupPickle: undefined } : {}) });
  };
  const setConfirmation = (confirmGmail: boolean | undefined): void => set({ connectors: state.peek().connectors.map((status) => (status.id === "gmail" ? { ...status, confirmGmail } : status)) });

  return {
    state, port, refresh,
    status: (id) => statusOf(state.value.connectors, id),
    card(id) {
      const { connectors, connecting, busy, errors, setupPickle } = state.value;
      return connectorCard(statusOf(connectors, id), { isConnecting: connecting.includes(id), isBusy: busy.includes(id), error: errors[id], isPickleWorking: id === "gmail" && setupPickle !== undefined && port.isPickleWorking(setupPickle) });
    },
    open: () => { if (!hasAsked) void refresh(); },
    receive(listed) {
      const connectors = knownConnectors(listed);
      if (connectors.length > 0) set({ hasLoaded: true, connectors });
    },
    changed: () => { if (hasAsked) void refresh(); },
    async connect(id, services) {
      if (state.peek().connecting.includes(id)) return;
      set({ connecting: [...state.peek().connecting, id] });
      setError(id);
      const result = await settled(id === "google" ? port.connect(id, services) : port.connect(id));
      set({ connecting: state.peek().connecting.filter((other) => other !== id) });
      if (!result.ok) setError(id, connectFailure(result.failure));
      await refresh();
    },
    cancel: (id) => { if (state.peek().connecting.includes(id)) port.cancel(id); },
    async disconnect(id) {
      set({ busy: [...state.peek().busy, id] });
      setError(id);
      const result = await settled(port.disconnect(id));
      set({ busy: state.peek().busy.filter((other) => other !== id) });
      if (!result.ok) setError(id, t("hub.connectors.error.disconnect", failureText(result.failure)).trim());
      await refresh();
    },
    async confirmGmail(isOn) {
      const before = statusOf(state.peek().connectors, "gmail").confirmGmail;
      setError("gmail");
      setConfirmation(isOn);
      const result = await settled(port.confirmGmail(isOn));
      if (result.ok) return refresh();
      setConfirmation(before);
      setError("gmail", t("hub.connectors.error.confirmGmail", failureText(result.failure)).trim());
    },
    async setGmailClient(text) {
      setError("gmail");
      const result = await settled(port.setGmailClient(text));
      await refresh();
      if (result.ok) return { kind: "saved", project: result.value.project ?? statusOf(state.peek().connectors, "gmail").clientProjectId };
      const code = result.failure.kind === "rejected" ? result.failure.code : undefined;
      if (code === "wrongClientType") return { kind: "rejected", text: t("hub.connectors.gmail.file.wrongType") };
      return { kind: "rejected", text: code === "invalidClientFile" ? t("hub.connectors.gmail.file.invalid") : t("hub.connectors.gmail.file.failed", failureText(result.failure)).trim() };
    },
    async startGmailPickle() {
      setError("gmail");
      try {
        set({ setupPickle: await port.startGmailPickle() });
      } catch (cause) {
        setError("gmail", t("hub.connectors.gmail.error.pickle", cause instanceof Error ? cause.message : String(cause)).trim());
      }
    },
    async notionServer() {
      const result = await settled(port.listMcpServers());
      const server = result.ok ? result.value.find(isNotionServer) : undefined;
      if (!server) setError("notion", t("hub.connectors.error.tools"));
      return server;
    },
  };
}
