/**
 * What happened in a turn besides words: the main agent's Tasks, its questions, and the Pickles it handed work to
 * (`PickyHubMainTaskBlocks`, `PickyHubPickleCardView`). A block keeps its place while its state changes.
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { MainDelegationDecision } from "@src/features/main-tasks/schema";
import type { RemoteMainTask } from "@src/remote/protocol";
import { hubTokens } from "../../desktop/tokens/hub";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { memo } from "../../memo";
import { ReadingDocument, type ReadingBlock } from "../../reading/ReadingDocument";
import { decisionCreatingPickle, decisionFailed, decisionNeedsUser, taskDetailNoteKey, taskDetailSections, taskElapsedSince, taskElapsedText, taskModelText, taskNoteKey, TASK_TIER_KEY } from "../../room/policy/main-tasks";
import { pickleCardOpensPrimary, pickleCardSessionId } from "../../room/policy/pickle-card";
import { HubButton, HubTextLink } from "../components/buttons";
import { HubBadgePill, HubInlineStatus, HubLoadingRow } from "../components/states";
import { pickleCardView, taskLook, type HandedPickle, type PickleCardView } from "./model";

/** Resolves to why it was refused, or undefined. */
export type Asked = Promise<string | undefined>;

/** One request at a time; a refusal stays until it is dismissed or the next one. */
function useRequest(): { isBusy: boolean; error: string | undefined; run: (request: () => Asked) => void; dismiss: () => void } {
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return {
    isBusy, error, dismiss: () => setError(undefined),
    run: (request) => {
      if (isBusy) return;
      setBusy(true);
      setError(undefined);
      void request().catch((cause: unknown) => (cause instanceof Error ? cause.message : String(cause))).then((refusal) => {
        setBusy(false);
        setError(refusal);
      });
    },
  };
}

const Refusal = ({ error, onDismiss }: { error: string | undefined; onDismiss: () => void }): JSX.Element | null => (error === undefined ? null : <HubInlineStatus tone="error" message={error} action={{ title: t("hub.tasks.error.dismiss"), onPress: onDismiss }} />);

const { tick } = hubTokens.mainTaskElapsedLabel;
/** Ticks by itself, so a running clock draws only itself again. */
function Elapsed({ since }: { since: number }): JSX.Element {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), tick);
    return () => clearInterval(timer);
  }, []);
  const text = taskElapsedText(since, now);
  return <time aria-label={t("hub.tasks.elapsed", text)}>{text}</time>;
}

/** Everything in one text, so that a drag can sweep across the instructions, the report and the checks. */
function TaskDetails({ task }: { task: RemoteMainTask }): JSX.Element {
  const note = taskDetailNoteKey(task);
  return (
    <div class="hv-task-details">
      {note !== null && <p>{t(note)}</p>}
      <ReadingDocument preset="taskDetails" text={taskDetailSections(task).flatMap(({ labelKey, lines, emptyKey, monospaced = false }): ReadingBlock[] => [
        { kind: "label", text: t(labelKey) }, { kind: "lines", lines: lines.length > 0 ? lines : emptyKey ? [t(emptyKey)] : [], isMonospaced: monospaced && lines.length > 0 },
      ])} />
      {task.readonly && <p class="hb-tone-tertiary">{t("hub.tasks.detail.readonly")}</p>}
    </div>
  );
}

export function TaskBlock({ task, onControl }: { task: RemoteMainTask; onControl: (action: "stop" | "resume") => Asked }): JSX.Element {
  const [showsDetails, setShowsDetails] = useState(false);
  const { isBusy, error, run, dismiss } = useRequest();
  const { icon, tone, status } = taskLook(task);
  const [note, since] = [taskNoteKey(task), taskElapsedSince(task)];
  const tier = task.tier && t(TASK_TIER_KEY[task.tier]);
  const details = <span class="hv-details-link"><HubTextLink title={t(showsDetails ? "hub.tasks.detail.hide" : "hub.tasks.detail.show")} onPress={() => setShowsDetails(!showsDetails)} /></span>;
  // Without buttons the link rides on the title's line, so a finished Task stays one line.
  const hasButtons = task.canStop || task.canResume;
  return (
    <section class="hb-card hv-block" aria-label={[t("hub.tasks.block.label"), task.title, tier, status].filter(Boolean).join(", ")}>
      <div class="hv-block-head">
        <span class={`hb-tone-${tone}`}><Icon name={icon} size={13} /></span>
        <strong>{task.title}</strong>
        {tier !== undefined && <span title={task.selection ? taskModelText(task.selection) : undefined}><HubBadgePill text={tier} /></span>}
        <i />
        {since !== null && <Elapsed since={since} />}
        <em class={`hb-tone-${tone}`}>{status}</em>
        {!hasButtons && details}
      </div>
      {note !== null && <p class="hv-block-note">{t(note)}</p>}
      <Refusal error={error} onDismiss={dismiss} />
      {hasButtons && (
        <div class="hv-block-buttons">
          {task.canStop && <HubButton title={t("hub.tasks.action.stop")} role="secondary" icon="stop.fill" isBusy={isBusy} onPress={() => run(() => onControl("stop"))} />}
          {task.canResume && <HubButton title={t("hub.tasks.action.resume")} role="secondary" icon="play.fill" isBusy={isBusy} onPress={() => run(() => onControl("resume"))} />}
          {details}
        </div>
      )}
      {showsDetails && <TaskDetails task={task} />}
    </section>
  );
}

export type DelegationChoice = "pickle" | "task" | "cancel";

/** A question that waits, or one whose Pickle is being made or could not be made. */
function QuestionBlock({ decision, onResolve }: { decision: MainDelegationDecision; onResolve: (choice: DelegationChoice) => Asked }): JSX.Element {
  const { isBusy, error, run, dismiss } = useRequest();
  const [isPending, hasFailed] = [decisionNeedsUser(decision), decisionFailed(decision)];
  const state = t(hasFailed ? "hub.tasks.decision.failed" : isPending ? "hub.tasks.decision.pending" : "hub.tasks.decision.creating");
  // A Pickle that was asked for directly has no question: its state is all there is to say.
  const headline = hasFailed ? state : decision.question || state;
  const choose = (choice: DelegationChoice) => (): void => run(() => onResolve(choice));
  return (
    <section class="hb-card hv-block hv-question" data-pending={isPending || undefined} aria-label={`${headline}, ${decision.title}`}>
      <div class="hv-block-head"><span class={`hb-tone-${hasFailed ? "danger" : "action"}`}><Icon name={hasFailed ? "exclamationmark.triangle.fill" : "arrow.triangle.branch"} size={13} /></span><strong class="hb-selectable">{headline}</strong></div>
      <p class="hv-block-note hb-selectable">{decision.title}</p>
      {hasFailed && decision.pickle?.error !== undefined && <HubInlineStatus tone="error" message={decision.pickle.error} />}
      <Refusal error={error} onDismiss={dismiss} />
      {decisionCreatingPickle(decision) ? <HubLoadingRow message={state} /> : (
        <div class="hv-block-buttons">
          <HubTextLink title={t("hub.tasks.decision.cancel")} isEnabled={!isBusy} onPress={choose("cancel")} />
          <i />
          {decision.canRunAsTask !== false && <HubButton title={t("hub.tasks.decision.runAsTask")} role="secondary" isBusy={isBusy} onPress={choose("task")} />}
          <HubButton title={t(isPending ? "hub.tasks.decision.handToPickle" : "hub.tasks.decision.retry")} icon={isPending ? "shippingbox" : "arrow.clockwise"} isBusy={isBusy} onPress={choose("pickle")} />
        </div>
      )}
    </section>
  );
}

/** An answered question as one line: the conversation keeps what was decided. */
function DecisionRecord({ decision }: { decision: MainDelegationDecision }): JSX.Element {
  const [icon, text]: [SymbolName, string] = decision.state === "pickle" ? ["arrow.turn.up.right", t("hub.tasks.decision.record.pickle")] : decision.state === "task" ? ["play.circle", t("hub.tasks.decision.record.task")] : ["xmark.circle", t("hub.tasks.decision.record.cancelled")];
  return <div class="hv-record"><Icon name={icon} size={13} /><strong title={decision.title}>{decision.title}</strong><span aria-hidden="true">{"\u00b7"}</span><span>{text}</span></div>;
}

export interface PickleCardActions {
  openPickle(id: string): void;
  /** Turns the system's notification for its end on or off. `blocked`: the system does not let Picky show any. */
  setNotify(id: string, isOn: boolean): Promise<{ ok: true } | { ok: false; reason: "blocked" } | { ok: false; reason: "failed"; detail: string }>;
  openNotificationSettings(): void;
}

function NotifyRow({ isOn, canChange, isBlocked, isBusy, onChange, onOpenSettings }: { isOn: boolean; canChange: boolean; isBlocked: boolean; isBusy: boolean; onChange: () => void; onOpenSettings: () => void }): JSX.Element {
  const detail = isBlocked ? t(isOn ? "hub.pickleCard.notify.detail.blocked" : "hub.pickleCard.notify.detail.blockedOff") : canChange ? t(isOn ? "hub.pickleCard.notify.detail.on" : "hub.pickleCard.notify.detail.off") : undefined;
  return (
    <div class="hv-notify">
      <span class={`hb-tone-${isBlocked ? "warning" : isOn ? "action" : "tertiary"}`}><Icon name={isBlocked ? "bell.slash.fill" : isOn ? "bell.fill" : "bell.slash"} size={15} /></span>
      <div><strong>{t("hub.pickleCard.notify.title")}</strong>{detail !== undefined && <span>{detail}</span>}</div>
      {canChange && isBlocked && <HubButton title={t("hub.pickleCard.notify.openSettings")} onPress={onOpenSettings} />}
      {canChange && <HubButton title={t(isOn ? "hub.pickleCard.notify.turnOff" : "hub.pickleCard.notify.turnOn")} role="secondary" isBusy={isBusy} onPress={onChange} />}
    </div>
  );
}

type PickleCardProps = PickleCardView & { id: string; isSystemBlocked: boolean; actions: PickleCardActions };
/** Its properties are plain values, so a Pickle that works draws the card again only when a word of it changes. */
const PickleCard = memo(function PickleCard({ id, icon, tone, title, status, detail, summary, phase, canOpen, notifies, canNotify, isSystemBlocked, actions }: PickleCardProps): JSX.Element {
  const { isBusy, error, run, dismiss } = useRequest();
  const [wasRefused, setRefused] = useState(false);
  useEffect(() => { if (!isSystemBlocked) setRefused(false); }, [isSystemBlocked]);
  const setNotify = async (): Asked => {
    const result = await actions.setNotify(id, !notifies);
    setRefused(!result.ok && result.reason === "blocked");
    return !result.ok && result.reason === "failed" ? t("hub.pickleCard.error.notification", result.detail) : undefined;
  };
  return (
    <section class="hb-card hv-pickle" data-phase={phase} aria-label={`${t("hub.pickleCard.label")}, ${title}, ${status}`}>
      <div class="hv-pickle-body">
        <div class="hv-block-head"><span class={`hb-tone-${tone}`}><Icon name={icon} size={17} /></span><strong title={title}>{title}</strong><i /><em class={`hb-tone-${tone}`}>{status}</em></div>
        <div class="hv-pickle-text"><p>{detail}</p>{summary !== undefined && <p class="hv-pickle-summary hb-selectable">{summary}</p>}</div>
        <Refusal error={error} onDismiss={dismiss} />
        {canOpen && <div class="hv-block-buttons"><HubButton title={t("hub.pickleCard.openPickle")} role={pickleCardOpensPrimary(phase) ? "primary" : "secondary"} minWidth={104} onPress={() => actions.openPickle(id)} /></div>}
      </div>
      {phase !== "unavailable" && <NotifyRow isOn={notifies} canChange={canNotify} isBlocked={canNotify && (wasRefused || (isSystemBlocked && notifies))} isBusy={isBusy} onChange={() => run(setNotify)} onOpenSettings={actions.openNotificationSettings} />}
    </section>
  );
});

export interface DecisionEntryProps {
  decision: MainDelegationDecision;
  pickles: Readonly<Record<string, HandedPickle>>;
  isSystemBlocked: boolean;
  actions: PickleCardActions;
  onResolve: (choice: DelegationChoice) => Asked;
}
export function DecisionEntry({ decision, pickles, isSystemBlocked, actions, onResolve }: DecisionEntryProps): ComponentChildren {
  if (decisionNeedsUser(decision) || decisionFailed(decision) || decisionCreatingPickle(decision)) return <QuestionBlock decision={decision} onResolve={onResolve} />;
  // The Pickle's live card takes the place of the line "Handed to a Pickle".
  const id = pickleCardSessionId(decision);
  return id === undefined ? <DecisionRecord decision={decision} /> : <PickleCard {...pickleCardView(pickles[id], decision.title)} id={id} isSystemBlocked={isSystemBlocked} actions={actions} />;
}
