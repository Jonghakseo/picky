/** What a service card shows for its connector (`PickyConnectorCardPresentation`). Every state has a sign and words. */
import type { EventEnvelope } from "@src/protocol";
import { hubTokens } from "../../../desktop/tokens/hub";
import type { MarkName } from "../../../icon/Mark";
import type { SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import type { StatusTone } from "../../components/states";

type Listed = Extract<EventEnvelope, { type: "connectorList" }>["connectors"][number];
export type ConnectorId = Listed["id"];
export type GoogleService = "calendar" | "docs" | "drive" | "gmail";
export type ConnectorErrorCode = NonNullable<Extract<EventEnvelope, { type: "connectorOperationCompleted" }>["errorCode"]>;
export type ConnectorStatus = Listed;

export const CONNECTORS: readonly ConnectorId[] = ["notion", "google", "gmail"];
/** A daemon newer than this page may list others, or states without a name here: those are left out, the rest stays. */
const STATES: readonly ConnectorStatus["state"][] = ["disconnected", "connecting", "connected", "needsReauth", "partial", "unavailable"];
export const knownConnectors = (listed: readonly ConnectorStatus[]): ConnectorStatus[] => CONNECTORS.flatMap((id) => listed.filter((status) => status.id === id && STATES.includes(status.state)).slice(0, 1));
export const statusOf = (connectors: readonly ConnectorStatus[], id: ConnectorId): ConnectorStatus => connectors.find((status) => status.id === id) ?? { id, state: "disconnected" };
export const isLive = ({ state }: ConnectorStatus): boolean => state === "connected" || state === "partial";

/** Product names are not translated. */
export const CONNECTOR_TITLE: Record<ConnectorId, string> = { notion: "Notion", google: "Google Workspace", gmail: "Gmail" };
export const CONNECTOR_MARK: Record<ConnectorId, MarkName> = { notion: "notion-logo", google: "google-logo", gmail: "gmail-logo" };
export const connectorSummary = (id: ConnectorId): string => ({ notion: t("hub.connectors.notion.summary"), google: t("hub.connectors.google.summary"), gmail: t("hub.connectors.gmail.summary") })[id];

export const WORKSPACE: readonly GoogleService[] = ["calendar", "docs", "drive"];
const services = (names: readonly string[] | undefined): GoogleService[] => (names ?? []).filter((name): name is GoogleService => name === "gmail" || (WORKSPACE as readonly string[]).includes(name));
export const workspace = (names: readonly string[] | undefined): GoogleService[] => services(names).filter((name) => name !== "gmail");
export const serviceTitle = (service: GoogleService): string => ({ calendar: t("hub.connectors.google.service.calendar"), docs: t("hub.connectors.google.service.docs"), drive: t("hub.connectors.google.service.drive"), gmail: t("hub.connectors.google.service.gmail") })[service];
export const serviceDetail = (service: GoogleService): string => ({ calendar: t("hub.connectors.google.service.calendar.detail"), docs: t("hub.connectors.google.service.docs.detail"), drive: t("hub.connectors.google.service.drive.detail"), gmail: t("hub.connectors.google.service.gmail.detail") })[service];
/** Mirrors agentd/src/features/connectors/google-tools.ts; only shown. */
export const SERVICE_TOOLS: Record<GoogleService, readonly string[]> = {
  calendar: ["google_calendar_list_calendars", "google_calendar_list_events", "google_calendar_create_event", "google_calendar_update_event"],
  docs: ["google_docs_read", "google_docs_append_text", "google_sheets_read_range", "google_sheets_update_range"],
  drive: ["google_drive_create_file", "google_drive_list_app_files"], gmail: ["google_gmail_search", "google_gmail_read_thread", "google_gmail_create_draft"],
};

/** What Google allows now. An older Workspace sign-in may still allow Gmail, which connecting again gives up. */
export const connectedServices = (google: ConnectorStatus): GoogleService[] => (isLive(google) ? [...services(google.grantedServices), ...(google.legacyGmailGrant ? ["gmail" as const] : [])] : []);

/** Why connecting ends the connection first: Google keeps what an earlier sign-in allowed. Removing an item is the user's own choice, so it wins. */
export function endingNotice(connected: readonly GoogleService[], chosen: ReadonlySet<GoogleService>): string | undefined {
  if (workspace(connected).some((service) => !chosen.has(service))) return t("hub.connectors.google.dialog.narrowNotice");
  return connected.includes("gmail") ? t("hub.connectors.google.dialog.legacyGmailNotice") : undefined;
}
/** What the Google dialog opens with. The first connect has the defaults, a repeated one what was asked for last, a change what is allowed. */
export function openingChoice(action: "connect" | "reconnect" | "requestAgain" | "changeServices", google: ConnectorStatus): GoogleService[] {
  const known = action === "changeServices" ? workspace(google.grantedServices) : action === "connect" ? [] : workspace(google.requestedServices);
  return known.length > 0 ? known : [...WORKSPACE];
}

interface Example {
  key: string;
  /** Google items it needs. */
  needs?: readonly GoogleService[];
}
/** In order of preference. */
const EXAMPLES: Record<ConnectorId, readonly Example[]> = {
  notion: [{ key: "hub.connectors.example.notion.meetingTasks" }, { key: "hub.connectors.example.notion.newPage" }],
  google: [
    { key: "hub.connectors.example.google.calendarDocs", needs: ["calendar", "docs"] }, { key: "hub.connectors.example.google.sheetReport", needs: ["docs"] }, { key: "hub.connectors.example.google.freeTime", needs: ["calendar"] },
    { key: "hub.connectors.example.google.createEvent", needs: ["calendar"] }, { key: "hub.connectors.example.google.driveSave", needs: ["drive"] },
  ],
  gmail: [{ key: "hub.connectors.example.google.gmailReplies" }, { key: "hub.connectors.example.gmail.findInvoice" }],
};

export interface Examples {
  /** Pressable only while the sign-in works; else they say what connecting adds. */
  when: "now" | "afterConnecting" | "afterReconnecting";
  texts: string[];
}
function examplesOf(status: ConnectorStatus, isConnecting: boolean): Examples | undefined {
  const { id, state, grantedServices } = status;
  if (!isConnecting && state === "unavailable") return undefined;
  const isUsable = !isConnecting && isLive(status) && !(id === "gmail" && state === "partial");
  const granted = services(grantedServices);
  // A request that the allowed items cannot serve is never suggested.
  const fitting = EXAMPLES[id].filter(({ needs }) => !(isUsable && id === "google") || needs!.every((service) => granted.includes(service)));
  if (fitting.length === 0) return undefined;
  const isAgain = !isConnecting && (state === "needsReauth" || state === "partial");
  return { when: isUsable ? "now" : isAgain ? "afterReconnecting" : "afterConnecting", texts: fitting.slice(0, hubTokens.connectorExample.maximumShown).map(({ key }) => t(key)) };
}

export type ConnectorAction = "connect" | "reconnect" | "requestAgain" | "cancel" | "viewTools" | "changeServices" | "disconnect" | "setUp" | "changeClient" | "openSetupPickle";
export function actionTitle(action: ConnectorAction): string {
  return {
    connect: t("hub.connectors.action.connect"), reconnect: t("hub.connectors.action.reconnect"), requestAgain: t("hub.connectors.action.requestAgain"), cancel: t("common.cancel"), viewTools: t("hub.mcp.tools.view"),
    changeServices: t("hub.connectors.action.changeServices"), disconnect: t("hub.connectors.action.disconnect"), setUp: t("hub.connectors.gmail.action.setUp"), changeClient: t("hub.connectors.gmail.action.changeClient"), openSetupPickle: t("hub.connectors.gmail.action.openPickle"),
  }[action];
}
export const actionRole = (action: ConnectorAction): "primary" | "secondary" | "danger" => (action === "disconnect" ? "danger" : ["connect", "reconnect", "requestAgain", "setUp"].includes(action) ? "primary" : "secondary");

export interface CardLabel {
  icon: SymbolName;
  tone: "success" | "warning" | "tertiary";
  text: string;
  /** For a screen reader, when the text is only a detail such as the account. */
  spoken?: string;
}
export interface CardLine {
  tone: StatusTone;
  text: string;
}
export interface ConnectorCard {
  /** In the place of the line that says what the service is. */
  label?: CardLabel;
  meta: string;
  line?: CardLine;
  actions: ConnectorAction[];
  isConnecting: boolean;
  /** Off: the buttons stay and do nothing, also when this build cannot connect it. */
  isUsable: boolean;
  services: GoogleService[];
  /** Gmail: whether Picky asks before each use. */
  confirmsGmail?: boolean;
  examples?: Examples;
  /** Gmail before its setup: why it is connected another way. */
  note?: string;
}

export interface CardActivity {
  isConnecting: boolean;
  isBusy?: boolean;
  /** The last action's failure. */
  error?: string;
  /** A Pickle this page started is setting Gmail up. */
  isPickleWorking?: boolean;
}

type Parts = Pick<ConnectorCard, "actions"> & Partial<ConnectorCard>;
const warning = (text: string): CardLine => ({ tone: "warning", text });
const waiting = (text: string): CardLabel => ({ icon: "arrow.triangle.2.circlepath", tone: "tertiary", text });

function connectedLabel({ id, account, toolCount }: ConnectorStatus): CardLabel {
  const label = (text: string, spoken?: string): CardLabel => ({ icon: "checkmark.circle.fill", tone: "success", text, ...(spoken ? { spoken } : {}) });
  if (id === "notion") return label(toolCount === undefined ? t("hub.connectors.state.connected") : t("hub.mcp.state.connected", toolCount));
  return account ? label(account, t("hub.connectors.state.connected.account", account)) : label(t("hub.connectors.state.connected"));
}

/** Gmail's own states. Undefined leaves a state to the rules of the others. */
function gmailParts(status: ConnectorStatus, isConnecting: boolean, error: CardLine | undefined, isPickleWorking: boolean): Parts | undefined {
  const { state, account, clientProjectId: project, clientConfigured, needsReauthReason: reason } = status;
  // The Pickle asks for what it needs in its own conversation.
  if (isPickleWorking && !isConnecting && state !== "connected") return { label: waiting(t("hub.connectors.gmail.state.pickle")), line: error ?? { tone: "neutral", text: t("hub.connectors.gmail.status.pickle") }, actions: ["openSetupPickle"], isUsable: true };
  if (isConnecting) return { label: waiting(t("hub.mcp.state.connecting")), line: { tone: "neutral", text: project ? t("hub.connectors.gmail.status.connecting.project", project) : t("hub.connectors.gmail.status.connecting") }, actions: ["connect", "cancel"], isConnecting: true, isUsable: true };
  const again = (text: string, spoken?: string): CardLabel => ({ icon: "exclamationmark.triangle.fill", tone: "warning", text, ...(spoken ? { spoken } : {}) });
  switch (state) {
    // Its tools need both of Google's Gmail items.
    case "partial": return { label: account ? again(account, t("hub.connectors.gmail.state.partial.account", account)) : again(t("hub.connectors.gmail.state.partial")), line: error ?? warning(t("hub.connectors.gmail.status.partial")), actions: ["requestAgain", "disconnect"] };
    case "connected": return { label: connectedLabel(status), line: error, actions: ["viewTools", "disconnect"], confirmsGmail: status.confirmGmail ?? true };
    case "needsReauth": {
      if (reason !== "connectionMoved" && reason !== "clientRejected") return undefined;
      const isMoved = reason === "connectionMoved";
      return { label: again(t("hub.connectors.gmail.state.setUpAgain")), line: error ?? warning(isMoved ? t("hub.connectors.gmail.status.moved") : t("hub.connectors.gmail.status.clientRejected")), actions: isMoved ? ["setUp"] : ["setUp", "disconnect"], ...(isMoved ? { note: t("hub.connectors.gmail.note") } : {}) };
    }
    case "disconnected": {
      const line = error ?? (status.error ? { tone: "error" as const, text: status.error } : undefined);
      return clientConfigured ? { line, actions: ["connect", "changeClient"] } : { line, actions: ["setUp"], note: t("hub.connectors.gmail.note") };
    }
    default: return undefined;
  }
}

function sharedParts(status: ConnectorStatus, isConnecting: boolean, error: CardLine | undefined): Parts {
  const { id, state, unavailableReason, needsReauthReason } = status;
  if (isConnecting) return { label: waiting(t("hub.mcp.state.connecting")), line: { tone: "neutral", text: t("hub.mcp.signingIn") }, actions: ["connect", "cancel"], isConnecting: true, isUsable: true };
  const granted = workspace(status.grantedServices);
  const pills = id === "google" ? granted : [];
  switch (state) {
    case "connected": return { label: connectedLabel(status), line: error, actions: id === "google" ? ["viewTools", "changeServices", "disconnect"] : ["viewTools", "disconnect"], services: pills };
    case "partial": {
      const missing = workspace(status.requestedServices).filter((service) => !granted.includes(service));
      return { label: connectedLabel(status), line: error ?? (missing.length > 0 ? warning(t("hub.connectors.status.partial", missing.map(serviceTitle).join(", "))) : undefined), actions: ["requestAgain", "disconnect"], services: pills };
    }
    case "needsReauth": return {
      label: { icon: "person.badge.key", tone: "warning", text: t("hub.connectors.state.needsReauth") }, actions: ["reconnect", "disconnect"],
      line: error ?? warning(needsReauthReason === "servicesChanged" ? t("hub.connectors.status.needsReauth.servicesChanged") : t("hub.connectors.status.needsReauth", CONNECTOR_TITLE[id])),
    };
    case "unavailable": {
      const reason = unavailableReason === "clientNotConfigured" ? t("hub.connectors.status.unavailable.client") : unavailableReason === "secretStoreUnavailable" ? t("hub.connectors.status.unavailable.secretStore") : t("hub.connectors.status.unavailable.generic");
      return { line: warning(reason), actions: ["connect"], isUsable: false };
    }
    default: return { line: error ?? (status.error ? { tone: "error", text: status.error } : undefined), actions: ["connect"] };
  }
}

export function connectorCard(status: ConnectorStatus, { isConnecting: isWaiting, isBusy = false, error: failure, isPickleWorking = false }: CardActivity): ConnectorCard {
  const { id, clientProjectId } = status;
  const isConnecting = isWaiting || status.state === "connecting";
  const error: CardLine | undefined = failure === undefined ? undefined : { tone: "error", text: failure };
  const parts = (id === "gmail" ? gmailParts(status, isConnecting, error, isPickleWorking) : undefined) ?? sharedParts(status, isConnecting, error);
  const meta = { notion: t("hub.connectors.notion.meta"), google: t("hub.connectors.google.meta"), gmail: clientProjectId ? t("hub.connectors.gmail.meta.project", clientProjectId) : t("hub.connectors.gmail.meta") }[id];
  return { meta, isConnecting: false, isUsable: !isBusy, services: [], examples: examplesOf(status, isConnecting), ...parts };
}

/** On the "Services" heading: what works now. An expired sign-in does not count; GitHub does. */
export const connectedCount = (connectors: readonly ConnectorStatus[], isGithubConnected: boolean): number => connectors.filter(isLive).length + Number(isGithubConnected);
