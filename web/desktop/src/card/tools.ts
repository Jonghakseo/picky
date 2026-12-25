/**
 * All tool calls of a Pickle. Its topic carries the newest; the rest is read when a panel or window goes back that far
 * (`session.items`). The originals of a call come from the Pi session file, a page at a time.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { PickyToolActivity } from "@src/protocol";
import { isInRange } from "@ui/hud-panels/model/tool-history";
import type { ToolDetailLoader } from "@ui/hud-panels/model/tool-detail";
import type { ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import type { CommandOutcome, Newest } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";

export interface OlderTools {
  /** Calls before the topic's first, oldest first. */
  readonly items: ReadonlySignal<readonly PickyToolActivity[]>;
  /** Reads back until everything in `range` is here. One reader at a time. */
  reach(range: ToolHistoryRange, newest: Newest<PickyToolActivity> | null): Promise<void>;
  /** Forgets what was read, for a history that is read again. */
  forget(): void;
}

export function olderTools(source: PageSource, sessionId: string): OlderTools {
  const items = signal<readonly PickyToolActivity[]>([]);
  /** Of the calls held, how many older ones exist. */
  let left = 0;
  let reading = false;
  return {
    items,
    reach: async (range, newest) => {
      if (reading || !newest) return;
      reading = true;
      if (items.peek().length === 0) left = newest.older;
      const starts = range.start === undefined ? Number.NEGATIVE_INFINITY : Date.parse(range.start);
      const reached = (): boolean => { const first = (items.peek()[0] ?? newest.items[0])?.startedAt; return first !== undefined && Date.parse(first) < starts; };
      while (left > 0 && !reached()) {
        const outcome: CommandOutcome<"session.items"> = await source.command("session.items", { sessionId, list: "tools", before: left });
        if (!outcome.ok || outcome.value.items.length === 0) break;
        items.value = [...(outcome.value.items as PickyToolActivity[]), ...items.peek()];
        left = outcome.value.older;
      }
      reading = false;
    },
    forget: () => {
      items.value = [];
      left = 0;
    },
  };
}

/** The topic's calls are the newer ones: one that is in both is the topic's. */
export function allTools(older: readonly PickyToolActivity[], newest: Newest<PickyToolActivity> | null): PickyToolActivity[] {
  const known = new Set(newest?.items.map(({ toolCallId }) => toolCallId));
  return [...older.filter(({ toolCallId }) => !known.has(toolCallId)), ...(newest?.items ?? [])];
}

export const toolsIn = (range: ToolHistoryRange, tools: readonly PickyToolActivity[]): PickyToolActivity[] => tools.filter((tool) => isInRange(tool, range));

export const detailLoader = (source: PageSource, sessionId: string): ToolDetailLoader => async (toolCallId, part, cursor) => {
  const outcome = await source.command("session.toolDetail", { sessionId, toolCallId, part, ...(cursor === undefined ? {} : { cursor }) });
  if (!outcome.ok) throw new Error(outcome.error.message);
  const { nextCursor, ...page } = outcome.value;
  return { ...page, ...(nextCursor ? { nextCursor } : {}) };
};
