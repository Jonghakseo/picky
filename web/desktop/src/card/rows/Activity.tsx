/**
 * A turn's "Completed in 10m \u00b7 14 tool calls" and the calls it opens (Picky/HUD/Conversation/Bubbles/PickyActivitySummaryView.swift,
 * PickyActivityCallListView.swift).
 */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { PickyActivitySummary, PickySessionMessage, PickyToolActivity } from "@src/protocol";
import { HeadText } from "@ui/hud-panels/components/parts";
import { buildToolCard } from "@ui/hud-panels/model/tool-card";
import { CARD_SYMBOLS, titleText } from "@ui/hud-panels/model/tool-card-text";
import type { PathPlace } from "@ui/hud-panels/model/paths";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { durationText } from "@ui/room/policy/tool-history";
import type { ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import { toolsIn } from "../tools";
import type { RowContext } from "./context";

/** `PickyActivityCallListView.collapsedLimit`. */
const FIRST_CALLS = 12;
/** Shorter times are noise in a list. */
const SHOWN_DURATION_MS = 1_000;

export function activityOf(context: RowContext): (props: { message: PickySessionMessage; label: string; range: ToolHistoryRange }) => JSX.Element | null {
  return function Activity({ message, label, range }) {
    const isOpen = context.listed.value.has(message.id);
    const count = callCount(message.activitySnapshot);
    // A turn that only kept its plan has nothing to list (PickyConversationListView, `visibleToolCallItems`).
    if (count === (message.activitySnapshot?.todo ?? 0)) return null;
    const calls = isOpen ? toolsIn(range, context.tools.value) : [];
    return (
      <div class="activity">
        <button type="button" class="activity-head" aria-expanded={isOpen} title={isOpen ? t("hud.activity.summary.collapse") : t("hud.activity.summary.expand")} onClick={() => context.toggleCalls(message, range)}>
          <span class="activity-title">{label}{count === 0 ? null : <span class="ac-count">{` \u00b7 ${count === 1 ? t("hud.activity.summary.toolCount.one", count) : t("hud.activity.summary.toolCount.other", count)}`}</span>}</span>
          <Icon name="chevron.right" size={9} />
        </button>
        {!isOpen ? null : calls.length > 0 ? <CallList calls={calls} selectedId={context.selectedCall.value} place={context.place.value} onOpen={(id) => context.openCall(id, range)} /> : <Counts summary={message.activitySnapshot} onOpen={() => context.openHistory(range)} />}
      </div>
    );
  };
}

const callCount = (summary: PickyActivitySummary | undefined): number => {
  const { read = 0, bash = 0, edit = 0, write = 0, todo = 0, subagent = 0, other = 0 } = summary ?? {};
  return read + bash + edit + write + todo + subagent + other;
};

function CallList({ calls, selectedId, place, onOpen }: { calls: readonly PickyToolActivity[]; selectedId: string | undefined; place: PathPlace; onOpen: (id: string) => void }): JSX.Element {
  const [showsAll, setShowsAll] = useState(false);
  const shown = showsAll ? calls : calls.slice(0, FIRST_CALLS);
  const more = calls.length - shown.length;
  return (
    <div class="ac-list pn">
      {shown.map((call) => <CallRow key={call.toolCallId} call={call} isSelected={call.toolCallId === selectedId} place={place} onOpen={() => onOpen(call.toolCallId)} />)}
      {more > 0 ? <button type="button" class="ac-more" onClick={() => setShowsAll(true)}>{more === 1 ? t("hud.activity.summary.showMore.one", more) : t("hud.activity.summary.showMore.other", more)}</button> : null}
    </div>
  );
}

function CallRow({ call, isSelected, place, onOpen }: { call: PickyToolActivity; isSelected: boolean; place: PathPlace; onOpen: () => void }): JSX.Element {
  const status = call.status === "succeeded" ? "succeeded" : call.status === "failed" || (call.status as string) === "error" ? "failed" : "running";
  const card = buildToolCard({ name: call.name, arguments: call.argsPreview, result: call.resultPreview, failed: status === "failed", place });
  const title = titleText(card.title);
  const state = status === "failed" ? t("hud.conversation.status.failed") : status === "running" ? t("hud.conversation.status.running") : undefined;
  const { durationMs } = call;
  return (
    <button type="button" class={`ac-row is-${status}`} aria-current={isSelected || undefined} title={title} aria-label={[title, state].filter(Boolean).join(", ")} aria-description={t("hud.toolCall.row.hint")} onClick={onOpen}>
      <span class="ac-icon"><Icon name={status === "failed" ? "xmark.circle" : status === "running" ? "ellipsis.circle" : CARD_SYMBOLS[card.icon]} size={12} /></span>
      <span class="ac-title">{title}</span>
      {card.context ? <HeadText class="ac-context" text={card.context} /> : null}
      {state ? <span class="ac-state">{state}</span> : durationMs !== undefined && durationMs >= SHOWN_DURATION_MS ? <span class="ac-time">{durationText(durationMs)}</span> : null}
    </button>
  );
}

/** The calls are gone (an old conversation): what is left is how many of each kind. */
function Counts({ summary, onOpen }: { summary: PickyActivitySummary | undefined; onOpen: () => void }): JSX.Element {
  const { read = 0, bash = 0, edit = 0, write = 0, subagent = 0, other = 0 } = summary ?? {};
  const kinds = [
    [t("hud.activity.category.read"), read], [t("hud.activity.category.bash"), bash], [t("hud.activity.category.edit"), edit], [t("hud.activity.category.write"), write],
    [t("hud.activity.category.subagent"), subagent], [t("hud.activity.category.other"), other],
  ] as const;
  return (
    <button type="button" class="ac-counts" title={t("hud.activity.summary.openHistory")} aria-label={t("hud.activity.summary.details")} onClick={onOpen}>
      {kinds.filter(([, count]) => count > 0).map(([label, count]) => <span key={label}>{label} <b>{count}</b></span>)}
    </button>
  );
}
