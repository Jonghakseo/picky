/** Hub > Integrations (`PickyHubIntegrationsPage`): services with an account of their own, then every MCP server. */
import type { JSX } from "preact";
import { useEffect } from "preact/hooks";
import { t } from "../../i18n";
import { useHub } from "../components/environment";
import { confirm } from "../components/modal";
import { HubColumn, HubInlineStatus, HubLoadingRow, HubPageHeader } from "../components/states";
import { CardGrid, CountHeading } from "../plugins/shared/parts";
import { countText } from "../plugins/shared/text";
import type { HubPageProps } from "../shell/registry";
import { connectedCount, connectedServices, CONNECTORS, CONNECTOR_TITLE, openingChoice, workspace, type ConnectorAction, type ConnectorId } from "./model/connectors";
import type { ConnectorsModel } from "./model/connector-store";
import type { GithubModel } from "./model/github-store";
import type { ClientFile } from "./model/gmail-setup";
import { isNotionServer } from "./model/mcp";
import type { McpModel } from "./model/mcp-store";
import { ConnectorCard, UnlistedCard } from "./view/ConnectorCards";
import { GithubCard } from "./view/GithubCard";
import { GmailDialog } from "./view/GmailDialog";
import { GoogleDialog, googleToolGroups, ToolsDialog } from "./view/GoogleDialogs";
import { McpSection } from "./view/McpSection";
import { presentStyle } from "./view/StyleDialog";

const WIDTH = { google: 480, gmail: 500, tools: 480, disconnect: 390 } as const;

export interface IntegrationsPageProps extends HubPageProps {
  connectors: ConnectorsModel;
  github: GithubModel;
  mcp: McpModel;
  /** Writes the text into the main conversation's field, under what is there, and opens that page. Nothing is sent. */
  onUseExample: (text: string) => void;
  onChooseClientFile: () => Promise<ClientFile | undefined>;
}

function useConnectorActions({ connectors, onChooseClientFile }: Pick<IntegrationsPageProps, "connectors" | "onChooseClientFile">): (id: ConnectorId, action: ConnectorAction) => void {
  const { modals } = useHub();
  const { port } = connectors;
  const close = (): void => modals.dismiss();
  const showGoogle = (action: Parameters<typeof openingChoice>[0]): void => {
    const google = connectors.status("google");
    modals.present({
      width: WIDTH.google, label: t("hub.connectors.google.dialog.title"),
      content: () => <GoogleDialog initial={openingChoice(action, google)} connected={connectedServices(google)} onOpenUrl={port.openUrl} onClose={close} onConfirm={(services) => { close(); void connectors.connect("google", services); }} />,
    });
  };
  const showGmail = (startsWithSteps: boolean): void => void modals.present({
    width: WIDTH.gmail, label: t("hub.connectors.gmail.setup.title"),
    content: () => <GmailDialog startsWithSteps={startsWithSteps} onClose={close} onDelegate={() => { close(); void connectors.startGmailPickle(); }} onSubmit={connectors.setGmailClient} onConnect={() => { close(); void connectors.connect("gmail"); }} onChooseFile={onChooseClientFile} onOpenUrl={port.openUrl} loadSetup={port.gmailSetup} />,
  });
  const showTools = async (id: ConnectorId): Promise<void> => {
    const server = id === "notion" ? await connectors.notionServer() : undefined;
    if (id === "notion" && !server) return;
    const title = t("hub.mcp.tools.title", server?.name ?? CONNECTOR_TITLE[id]);
    const groups = server ? [{ tools: server.tools }] : googleToolGroups(id === "gmail" ? ["gmail"] : workspace(connectors.status("google").grantedServices));
    modals.present({ width: WIDTH.tools, label: title, content: () => <ToolsDialog title={title} meta={server?.transport} groups={groups} onClose={close} /> });
  };
  return (id, action) => {
    switch (action) {
      case "connect": case "reconnect": case "requestAgain": return id === "google" ? showGoogle(action) : void connectors.connect(id);
      case "changeServices": return showGoogle(action);
      case "cancel": return connectors.cancel(id);
      case "viewTools": return void showTools(id);
      case "setUp": return showGmail(connectors.status("gmail").needsReauthReason === "clientRejected");
      case "changeClient": return showGmail(true);
      case "openSetupPickle": { const { setupPickle } = connectors.state.peek(); return setupPickle === undefined ? undefined : port.openPickle(setupPickle); }
      case "disconnect": confirm(modals, {
        width: WIDTH.disconnect, title: t("hub.connectors.disconnect.confirm.title", CONNECTOR_TITLE[id]), confirmTitle: t("hub.connectors.action.disconnect"), onConfirm: () => void connectors.disconnect(id),
        message: { notion: t("hub.connectors.disconnect.confirm.notion"), google: t("hub.connectors.disconnect.confirm.google"), gmail: t("hub.connectors.disconnect.confirm.gmail") }[id],
      });
    }
  };
}

/** The editor another window asked for opens once, as soon as the page shows and the styles are known. A style deleted meanwhile opens nothing. */
function useRequestedStyle({ isActive, navigator, github }: Pick<IntegrationsPageProps, "isActive" | "navigator" | "github">): void {
  const { modals } = useHub();
  const request = navigator.state.value.requests.integrations;
  const { styles } = github.state.value;
  useEffect(() => {
    if (!isActive || !request || styles.length === 0) return;
    navigator.send({ type: "consume", page: "integrations", id: request.id });
    if (styles.some(({ id }) => id === request.styleId)) presentStyle(modals, github, request.styleId);
  }, [isActive, request?.id, styles]);
}

function Services({ isActive, connectors, github, onUseExample, onChooseClientFile }: Omit<IntegrationsPageProps, "mcp" | "navigator">): JSX.Element {
  const { modals } = useHub();
  const act = useConnectorActions({ connectors, onChooseClientFile });
  const { hasLoaded, loadError, connectors: known } = connectors.state.value;
  // GitHub does not hang on the daemon's list, so its card stays when that list did not come.
  const hasCards = loadError === undefined || known.length > 0;
  return (
    <div class="hi-section">
      <p class="hi-intro-text hb-selectable">{t("hub.connectors.intro")}</p>
      {loadError !== undefined && <HubInlineStatus tone="error" message={t("hub.connectors.loadError", loadError).trim()} action={{ title: t("hub.plugins.feedback.retry"), onPress: () => void connectors.refresh() }} />}
      {!hasLoaded ? <HubLoadingRow message={t("hub.connectors.loading")} /> : (
        <CardGrid most={2} itemCount={CONNECTORS.length + 1}>
          {hasCards && CONNECTORS.map((id) => <ConnectorCard key={id} id={id} card={connectors.card(id)} onAction={(action) => act(id, action)} onConfirmGmail={(isOn) => void connectors.confirmGmail(isOn)} onExample={onUseExample} />)}
          <GithubCard model={github} isActive={isActive} onEditStyle={(style) => presentStyle(modals, github, style)} />
        </CardGrid>
      )}
      <UnlistedCard />
    </div>
  );
}

export function IntegrationsPage({ isActive, navigator, connectors, github, mcp, ...actions }: IntegrationsPageProps): JSX.Element {
  useEffect(() => {
    if (!isActive) return;
    connectors.open();
    mcp.open();
  }, [isActive]);
  useRequestedStyle({ isActive, navigator, github });
  const connected = connectedCount(connectors.state.value.connectors, github.state.value.update?.state === "connected" && github.state.value.update.login !== undefined);
  const { servers, hasLoaded } = mcp.state.value;
  const count = hasLoaded ? servers.filter((server) => !isNotionServer(server)).length : 0;
  return (
    <HubColumn>
      <HubPageHeader title={t("hub.nav.integrations")} subtitle={t("hub.page.integrations.subtitle")} />
      <section class="hi-part"><CountHeading title={t("hub.integrations.section.services")} {...(connected > 0 ? { count: t("hub.integrations.services.connectedCount", connected) } : {})} /><Services isActive={isActive} connectors={connectors} github={github} {...actions} /></section>
      <section class="hi-part"><CountHeading title={t("hub.integrations.section.mcp")} {...(count > 0 ? { count: countText(count) } : {})} /><McpSection model={mcp} onOpenConversation={() => navigator.send({ type: "select", page: "conversation" })} /></section>
    </HubColumn>
  );
}
