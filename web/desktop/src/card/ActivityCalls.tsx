/**
 * The calls under a turn's "Completed in 10m" line (Picky/HUD/Conversation/Bubbles/PickyActivityCallListView.swift). The shared room
 * has no place for them, so they are drawn into the line's own box, which holds nothing else that changes.
 */
import { render, type JSX } from "preact";
import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { PickyActivitySummary, PickySessionMessage, PickyToolActivity } from "@src/protocol";
import { HeadText } from "@ui/hud-panels/components/parts";
import { buildToolCard } from "@ui/hud-panels/model/tool-card";
import { CARD_SYMBOLS, titleText } from "@ui/hud-panels/model/tool-card-text";
import type { PathPlace } from "@ui/hud-panels/model/paths";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { bubbleKind, mergeTurnActivitySnapshots } from "@ui/room/policy/message";
import { durationText } from "@ui/room/policy/tool-history";
import { activityTurnRanges, type ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import { toolsIn } from "./tools";

/** `PickyActivityCallListView.collapsedLimit`. */
const FIRST_CALLS = 12;
/** Shorter times are noise in a list. */
const SHOWN_DURATION_MS = 1_000;

export interface ActivityCallsProps {
  card: RefObject<HTMLElement | null>;
  messages: readonly PickySessionMessage[];
  tools: readonly PickyToolActivity[];
  /** Activity messages whose calls are listed. */
  open: ReadonlySet<string>;
  /** The call the side panel shows. */
  selectedId: string | undefined;
  place: PathPlace;
  onOpenCall(id: string, range: ToolHistoryRange): void;
  onOpenHistory(range: ToolHistoryRange): void;
}

export function ActivityCalls({ card, messages, tools, open, selectedId, place, onOpenCall, onOpenHistory }: ActivityCallsProps): null {
  const boxes = useRef(new Map<Element, HTMLElement>());
  useLayoutEffect(() => {
    const summaries = mergeTurnActivitySnapshots([...messages]).filter((message) => bubbleKind(message) === "activitySummary");
    const ranges = activityTurnRanges(messages);
    const lines = [...(card.current?.querySelectorAll<HTMLElement>(".msgs .activity") ?? [])];
    for (const [line, box] of boxes.current) if (!lines.includes(line as HTMLElement)) { render(null, box); boxes.current.delete(line); }
    for (const [index, line] of lines.entries()) {
      const message = summaries[summaries.length - lines.length + index];
      if (!message) continue;
      const count = callCount(message.activitySnapshot);
      line.querySelector(".activity-title")?.setAttribute("data-count", count === 0 ? "" : ` \u00b7 ${count === 1 ? t("hud.activity.summary.toolCount.one", count) : t("hud.activity.summary.toolCount.other", count)}`);
      const isOpen = open.has(message.id);
      const head = line.querySelector(".activity-head");
      head?.setAttribute("aria-expanded", String(isOpen));
      head?.setAttribute("title", isOpen ? t("hud.activity.summary.collapse") : t("hud.activity.summary.expand"));
      let box = boxes.current.get(line);
      if (!isOpen && !box) continue;
      if (!box) {
        box = document.createElement("div");
        line.append(box);
        boxes.current.set(line, box);
      }
      const range = ranges.get(message.id) ?? {};
      const calls = toolsIn(range, tools);
      render(isOpen ? (calls.length > 0 ? <CallList calls={calls} selectedId={selectedId} place={place} onOpen={(id) => onOpenCall(id, range)} /> : <Counts summary={message.activitySnapshot} onOpen={() => onOpenHistory(range)} />) : null, box);
    }
  });
  useLayoutEffect(() => () => { for (const box of boxes.current.values()) render(null, box); }, []);
  return null;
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
