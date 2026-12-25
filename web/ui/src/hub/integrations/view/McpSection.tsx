/** The MCP servers of Pi's `mcp.json` (`PickyHubMcpServersSection`). */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubTextLink, Spinner } from "../../components/buttons";
import { classes, useHub } from "../../components/environment";
import { HubMiddleCut } from "../../components/fit";
import { confirm } from "../../components/modal";
import { HubEmptyState, HubInlineStatus, HubLoadingRow } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { StateLabel } from "../../plugins/shared/parts";
import { configFileError, connectionError, isNotionServer, mcpRow, mcpState, type McpMenuItem, type McpProposal, type McpServer } from "../model/mcp";
import { proposalView } from "../model/mcp-proposal";
import { isLate, type McpModel } from "../model/mcp-store";
import { ToolsDialog } from "./GoogleDialogs";
import { AddDialog, EditDialog, ReviewDialog } from "./McpDialogs";
import { ErrorLine } from "./mcp-parts";
import { ServerMenu } from "./ServerMenu";

const WIDTH = { dialog: 560, tools: 480, removal: 390 } as const;
const LOOK_EVERY_MS = 10_000;

/** From the request until its proposal, which appears in the same place. */
function WaitingRow({ since, onOpenConversation, onStop }: { since: number; onOpenConversation: () => void; onStop: () => void }): JSX.Element {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, []);
  const late = isLate(since, now);
  return <div class={classes("hb-card hi-waiting", late && "hi-waiting-late")} role="status">{late ? <Icon name="info.circle" size={15} /> : <Spinner size={16} />}<span class="hb-selectable">{late ? t("hub.mcp.waiting.late") : t("hub.mcp.flow.waiting.list")}</span><HubTextLink title={t("hub.mcp.waiting.openChat")} onPress={onOpenConversation} /><HubTextLink title={t("hub.mcp.waiting.stop")} isQuiet onPress={onStop} /></div>;
}

function ProposalCard({ proposal, onDismiss, onReview }: { proposal: McpProposal; onDismiss: () => void; onReview: () => void }): JSX.Element {
  const { badge, hasFailed, target } = proposalView(proposal);
  const { name, error } = proposal;
  return (
    <article class="hb-card hi-server hi-proposal" aria-label={name} data-proposal={proposal.id}>
      <div class="hi-server-row"><div class="hi-server-name"><strong class="hb-cut">{name}</strong><StateLabel icon={hasFailed ? "exclamationmark.triangle.fill" : "sparkles"} tone={hasFailed ? "warning" : "action"} text={badge} /></div><HubButton title={t("hub.mcp.proposal.dismiss")} role="secondary" onPress={onDismiss} /><HubButton title={t("hub.mcp.proposal.review")} onPress={onReview} /></div>
      <div class="hi-target"><HubMiddleCut text={target} /></div>
      {error !== undefined && <p class="hi-proposal-error">{connectionError(error).summary}</p>}
    </article>
  );
}

function ServerCard({ server, model, onSelect }: { server: McpServer; model: McpModel; onSelect: (item: Exclude<McpMenuItem, "scope">) => void }): JSX.Element {
  const { name, enabled, error, pickyScope } = server;
  const { busy, signingIn } = model.state.value;
  const isBusy = busy.includes(name);
  const isSigningIn = signingIn === name;
  const row = mcpRow(server);
  const state = mcpState(server);
  return (
    <article class={classes("hb-card hi-server", row.isDimmed && "hi-server-off")} aria-label={`${name}, ${state.text}`} data-server={name}>
      <div class="hi-server-row">
        <div class="hi-server-name"><strong class="hb-cut hb-selectable">{name}</strong>{!row.isDimmed && <StateLabel {...state} />}</div>
        {isSigningIn ? <HubButton title={t("common.cancel")} label={t("hub.connectors.action.accessibility", name, t("common.cancel"))} role="secondary" onPress={() => model.cancelSignIn(name)} />
          : row.offersSignIn && <span title={t("hub.mcp.needsAuth")}><HubButton title={t("settings.oauth.signIn")} label={t("hub.connectors.action.accessibility", name, t("settings.oauth.signIn"))} isEnabled={!isBusy} onPress={() => void model.signIn(name)} /></span>}
        <span title={t("hub.mcp.enabled.help")}><HubSwitch label={t("hub.mcp.enabled.accessibility", name)} isOn={enabled} isEnabled={!isBusy} onChange={(isOn) => void model.setEnabled(server, isOn)} /></span>
        <ServerMenu items={row.menu} scope={pickyScope} isEnabled={!isBusy} onSelect={onSelect} onScope={(scope) => void model.setScope(server, scope)} />
      </div>
      <div class="hi-server-run"><div class="hi-target"><HubMiddleCut text={row.summary} /></div>{row.scope && <span>{row.scope}</span>}</div>
      {isSigningIn ? <HubInlineStatus tone="neutral" message={t("hub.mcp.signingIn")} /> : error !== undefined && server.state !== "connected" && <ErrorLine error={connectionError(error)} />}
    </article>
  );
}

export function McpSection({ model, onOpenConversation }: { model: McpModel; onOpenConversation: () => void }): JSX.Element {
  const { modals } = useHub();
  const { servers, proposals, configErrors, configPath, isLoading, hasLoaded, loadError, waitingSince, feedback } = model.state.value;
  const shown = servers.filter((server) => !isNotionServer(server));
  const close = (): void => modals.dismiss();
  const add = (): void => void modals.present({ width: WIDTH.dialog, label: t("hub.mcp.add.title"), content: () => <AddDialog model={model} onClose={close} /> });
  const openFile = configPath === undefined ? undefined : (): void => model.port.openFile(configPath);
  const select = (server: McpServer, item: Exclude<McpMenuItem, "scope">): void => {
    const { name } = server;
    switch (item) {
      case "viewTools": modals.present({ width: WIDTH.tools, label: t("hub.mcp.tools.title", name), content: () => <ToolsDialog title={t("hub.mcp.tools.title", name)} meta={server.transport} groups={[{ tools: server.tools }]} onClose={close} /> }); break;
      case "edit": modals.present({ width: WIDTH.dialog, label: t("hub.mcp.edit.title", name), content: () => <EditDialog model={model} server={server} onClose={close} /> }); break;
      case "signOut": void model.signOut(name); break;
      case "remove": confirm(modals, { width: WIDTH.removal, title: t("hub.mcp.remove.confirm.title"), message: t("hub.mcp.remove.confirm.message", name), confirmTitle: t("hub.plugins.card.remove"), onConfirm: () => void model.remove(server) });
    }
  };
  const isEmpty = hasLoaded && shown.length === 0 && proposals.length === 0 && loadError === undefined;
  return (
    <div class="hi-section">
      <div class="hb-card hi-intro">
        <p class="hb-selectable">{t("hub.mcp.intro")}</p>
        <div><HubButton title={t("hub.mcp.add")} icon="plus" onPress={add} /><HubButton title={t("hub.stats.refresh")} icon="arrow.clockwise" role="secondary" isBusy={isLoading} onPress={() => void model.refresh()} />{openFile && <HubTextLink title={t("hub.mcp.openConfig")} onPress={openFile} />}</div>
      </div>
      {configErrors.map((error) => <ErrorLine key={error} error={configFileError(error)} showsIcon onOpenFile={openFile} />)}
      {loadError !== undefined && <HubInlineStatus tone="error" message={t("hub.mcp.loadError", loadError)} action={{ title: t("hub.plugins.feedback.retry"), onPress: () => void model.refresh() }} />}
      {waitingSince !== undefined && <WaitingRow key={waitingSince} since={waitingSince} onOpenConversation={onOpenConversation} onStop={model.stopWaiting} />}
      {isLoading && !hasLoaded ? <HubLoadingRow message={t("hub.mcp.loading")} /> : isEmpty ? <HubEmptyState icon="server.rack" title={t("hub.mcp.empty.title")} message={t("hub.mcp.empty.message")} action={{ title: t("hub.mcp.add"), icon: "plus", onPress: add }} /> : (
        <>
          {proposals.length > 0 && <div class="hi-proposals"><h3>{t("hub.mcp.proposals.caption")}</h3>{proposals.map((proposal) => <ProposalCard key={proposal.id} proposal={proposal} onDismiss={() => void model.dismiss(proposal)} onReview={() => void modals.present({ width: WIDTH.dialog, label: t("hub.mcp.add.title"), content: () => <ReviewDialog model={model} proposal={proposal} onClose={close} /> })} />)}</div>}
          {shown.map((server) => <ServerCard key={server.name} server={server} model={model} onSelect={(item) => select(server, item)} />)}
        </>
      )}
      {feedback && <HubInlineStatus tone={feedback.isError ? "error" : "success"} message={feedback.text} />}
    </div>
  );
}
