/** Waiting for the agent, the review of what it proposes, connecting, and how that ended (`PickyHubMcpProposalFlow`). */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubTextLink } from "../../components/buttons";
import { HubInlineStatus } from "../../components/states";
import { connectionError, scopeTitle, type McpProposal, type McpScope, type PlainError } from "../model/mcp";
import { lacksSecret, manualText, proposalView } from "../model/mcp-proposal";
import { proposalSince, type McpModel } from "../model/mcp-store";
import { CodeText, ErrorLine, KeyChange, ScopeRow, SecretField, Steps, SummaryBox, SummaryRow, type Step } from "./mcp-parts";

export type FlowPhase =
  /** The agent was asked at `since`; `fixing` is the connection error it was asked to fix. */
  | { kind: "waiting"; since: number; server?: string; fixing?: string }
  | { kind: "review"; proposal: string; wasFixed?: boolean }
  | { kind: "applying"; name: string }
  | { kind: "connected"; name: string; toolCount: number }
  | { kind: "needsSignIn"; name: string };

export interface FlowProps {
  model: McpModel;
  start: FlowPhase;
  /** The user's words, shown while waiting. */
  request?: string;
  /** Back to the request's field, where there is one. */
  onAskAgain?: () => void;
  /** Goes on with the entry as text. */
  onOpenAsJson: (proposal: McpProposal, text: string) => void;
  onClose: () => void;
}

const MOST_TOOLS = 8;
const steps = (at: 0 | 2, detail: string): Step[] => [t("hub.mcp.flow.step.prepare"), t("hub.mcp.flow.step.review"), t("hub.mcp.flow.step.connect")].map((title, index) => ({ title, state: index < at ? "done" : index === at ? "running" : "pending", ...(index === at ? { detail } : {}) }));

interface ReviewProps {
  proposal: McpProposal;
  model: McpModel;
  wasFixed: boolean;
  secrets: Readonly<Record<string, string>>;
  scope: McpScope;
  error?: PlainError;
  /** The agent had its one try. */
  isUpToUser: boolean;
  onSecret: (path: string, value: string) => void;
  onScope: (scope: McpScope) => void;
  onApply: () => void;
  onAskAgain?: () => void;
  onOpenAsJson: () => void;
  onClose: () => void;
}
function Review({ proposal, model, wasFixed, secrets, scope, error, isUpToUser, onSecret, onScope, onApply, onAskAgain, onOpenAsJson, onClose }: ReviewProps): JSX.Element {
  const [showsJson, setShowsJson] = useState(false);
  const [isDiscarding, setDiscarding] = useState(false);
  const view = proposalView(proposal);
  const isAddition = proposal.kind === "add";
  return (
    <>
      {wasFixed ? <HubInlineStatus tone="warning" message={t("hub.mcp.flow.fixed")} /> : !error && proposal.error !== undefined && <HubInlineStatus tone="error" message={t("hub.mcp.flow.failedBefore", connectionError(proposal.error).summary)} />}
      <div class="hi-review-title"><strong>{isAddition ? t("hub.mcp.review.title.add") : t("hub.mcp.review.title.update")}</strong><small>{t("hub.mcp.review.notSaved")}</small></div>
      <div class="hi-review">
        <SummaryBox>
          <SummaryRow label={t("hub.mcp.review.name")} value={proposal.name} />
          {isAddition && <SummaryRow label={t("hub.mcp.review.transport")} isMono={false} value={!view.isRemote ? t("hub.mcp.review.transport.local") : view.signsInWithBrowser ? t("hub.mcp.review.transport.remoteSignIn") : t("hub.mcp.review.transport.remote")} />}
          {isAddition && <SummaryRow label={view.isRemote ? t("hub.mcp.review.url") : t("hub.mcp.review.command")} value={view.target} />}
          {proposal.source && <SummaryRow label={t("hub.mcp.review.source")} value={proposal.source} isMono={false} />}
          {proposal.summary && <p class="hb-selectable">{proposal.summary}</p>}
          {view.lines.length > 0 && <div class="hi-lines"><small>{t("hub.mcp.review.changes")}</small>{view.lines.map((line) => <p key={line} class="hb-selectable">{line}</p>)}</div>}
        </SummaryBox>
        <div><HubTextLink title={showsJson ? t("hub.mcp.review.hideJSON") : t("hub.mcp.review.showJSON")} onPress={() => setShowsJson(!showsJson)} /></div>
        {showsJson && <><CodeText text={proposal.configJson} />{view.changes.map((change) => <KeyChange key={change.field} change={change} />)}</>}
      </div>
      {proposal.secrets.map((secret) => <SecretField key={secret.path} secret={secret} isUpdate={!isAddition} value={secrets[secret.path] ?? ""} onInput={(value) => onSecret(secret.path, value)} />)}
      {isAddition && view.signsInWithBrowser && <HubInlineStatus tone="neutral" message={t("hub.mcp.review.signInNote")} />}
      <ScopeRow scope={scope} onChange={onScope} />
      {error && <div class="hi-review"><ErrorLine error={error} showsIcon />{isUpToUser && <div class="hi-by-hand"><span>{t("hub.mcp.review.retryHint")}</span><HubTextLink title={t("hub.mcp.review.openManual")} onPress={onOpenAsJson} /></div>}</div>}
      {isDiscarding ? (
        <div class="hp-dialog-buttons"><span class="hi-discard">{t("hub.mcp.proposal.dismiss.confirm")}</span><span class="hp-space" /><HubButton title={t("common.cancel")} role="secondary" onPress={() => setDiscarding(false)} /><HubButton title={t("hub.mcp.proposal.dismiss")} role="danger" onPress={() => { void model.dismiss(proposal); onClose(); }} /></div>
      ) : (
        <div class="hp-dialog-buttons">
          <HubTextLink title={t("hub.mcp.proposal.dismiss")} onPress={() => setDiscarding(true)} /><span class="hp-space" />
          {onAskAgain && <HubButton title={t("hub.mcp.review.askAgain")} role="secondary" onPress={onAskAgain} />}
          <HubButton title={isAddition ? t("hub.mcp.review.connect") : t("hub.mcp.review.saveAndConnect")} isEnabled={!lacksSecret(proposal, secrets)} onPress={onApply} />
        </div>
      )}
    </>
  );
}

export function ProposalFlow({ model, start, request, onAskAgain, onOpenAsJson, onClose }: FlowProps): JSX.Element {
  const [phase, setPhase] = useState(start);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [chosenScope, setScope] = useState<McpScope>();
  const [error, setError] = useState<PlainError>();
  const [isUpToUser, setUpToUser] = useState(false);
  /** One fix per dialog is asked for by itself. */
  const hasAskedForFix = useRef(false);
  const { proposals, servers, signingIn } = model.state.value;
  const closeButton = <HubButton title={t("common.close")} onPress={onClose} />;
  const cancelButton = (name: string): JSX.Element => <HubButton title={t("common.cancel")} role="secondary" onPress={() => model.cancelSignIn(name)} />;

  const arrived = phase.kind === "waiting" ? proposalSince(proposals, phase.since, phase.server) : undefined;
  useEffect(() => {
    if (phase.kind !== "waiting" || !arrived) return;
    setSecrets({});
    setPhase({ kind: "review", proposal: arrived.id, wasFixed: phase.fixing !== undefined });
  }, [arrived?.id]);

  const recover = async (proposal: McpProposal, message: string): Promise<void> => {
    if (!hasAskedForFix.current && model.canAsk) {
      hasAskedForFix.current = true;
      const since = Date.now();
      const refusal = await model.ask({ kind: "fix", server: proposal.name, error: message });
      if (refusal === undefined) return setPhase({ kind: "waiting", since, server: proposal.name, fixing: message });
      // Asking failed, which is no connection error.
      setError({ summary: refusal });
    } else {
      setError(connectionError(message));
      setUpToUser(true);
    }
    setPhase({ kind: "review", proposal: proposal.id });
  };
  const apply = async (proposal: McpProposal, scope: McpScope): Promise<void> => {
    setError(undefined);
    setUpToUser(false);
    setPhase({ kind: "applying", name: proposal.name });
    const outcome = await model.apply(proposal, secrets, scope);
    if (outcome.kind === "failed") await recover(proposal, outcome.message);
    else setPhase(outcome.kind === "connected" ? outcome : { kind: "needsSignIn", name: outcome.name });
  };
  const signInAgain = async (name: string): Promise<void> => {
    setError(undefined);
    const outcome = await model.signInAgain(name);
    if (outcome.kind === "connected") setPhase(outcome);
    else if (outcome.message !== undefined) setError({ summary: outcome.message });
  };

  switch (phase.kind) {
    case "waiting": return (
      <>
        {phase.fixing !== undefined ? <><HubInlineStatus tone="warning" message={t("hub.mcp.flow.fixing")} /><CodeText text={phase.fixing} /></> : request && <p class="hi-request">{`\u201c${request}\u201d`}</p>}
        <Steps steps={steps(0, t("hub.mcp.flow.step.prepare.detail"))} />
        <HubInlineStatus tone="neutral" message={t("hub.mcp.flow.waiting.hint")} />
        <div class="hp-buttons hp-end">{closeButton}</div>
      </>
    );
    case "review": {
      const proposal = proposals.find(({ id }) => id === phase.proposal);
      if (!proposal) return <><HubInlineStatus tone="neutral" message={t("hub.mcp.flow.gone")} /><div class="hp-buttons hp-end">{closeButton}</div></>;
      const scope = chosenScope ?? servers.find(({ name }) => name === proposal.name)?.pickyScope ?? "all";
      return (
        <Review
          proposal={proposal} model={model} wasFixed={phase.wasFixed === true} secrets={secrets} scope={scope} error={error} isUpToUser={isUpToUser} onAskAgain={onAskAgain} onClose={onClose}
          onSecret={(path, value) => setSecrets({ ...secrets, [path]: value })} onScope={setScope} onApply={() => void apply(proposal, scope)} onOpenAsJson={() => onOpenAsJson(proposal, manualText(proposal, secrets))}
        />
      );
    }
    case "applying": {
      const isSigningIn = signingIn === phase.name;
      return <><Steps steps={steps(2, isSigningIn ? t("hub.mcp.flow.signingIn") : t("hub.mcp.flow.connecting", phase.name))} /><div class="hp-buttons hp-end">{isSigningIn && cancelButton(phase.name)}{closeButton}</div></>;
    }
    case "connected": {
      const { name, toolCount } = phase;
      const server = servers.find((candidate) => candidate.name === name);
      const tools = server?.tools ?? [];
      return (
        <>
          <div class="hi-connected" role="status"><Icon name="checkmark.circle.fill" size={24} class="hb-tone-success" /><div><strong>{t("hub.mcp.flow.connected.title", name)}</strong><small>{t("hub.mcp.flow.connected.detail", toolCount, scopeTitle(server?.pickyScope ?? "all"))}</small></div></div>
          {tools.length > 0 && <SummaryBox><p class="hi-tool-names">{tools.slice(0, MOST_TOOLS).join(" \u00b7 ")}{tools.length > MOST_TOOLS && ` ${t("hub.mcp.flow.connected.more", tools.length - MOST_TOOLS)}`}</p></SummaryBox>}
          <div class="hp-buttons hp-end"><HubButton title={t("hub.mcp.flow.done")} onPress={onClose} /></div>
        </>
      );
    }
    case "needsSignIn": {
      const { name } = phase;
      return (
        <>
          <HubInlineStatus tone="warning" message={t("hub.mcp.flow.needsSignIn", name)} />
          {error && <ErrorLine error={error} showsIcon />}
          <div class="hp-buttons hp-end"><HubButton title={t("common.close")} role="secondary" onPress={onClose} />{signingIn === name ? cancelButton(name) : <HubButton title={t("hub.mcp.flow.signInAgain")} onPress={() => void signInAgain(name)} />}</div>
        </>
      );
    }
  }
}
