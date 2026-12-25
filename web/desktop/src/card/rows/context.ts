/**
 * What the parts the card draws inside the conversation's rows know of the card. The room keeps the parts for as long as it is open, so
 * that a letter typed redraws no row; what changes comes to them as signals.
 */
import type { ReadonlySignal, Signal } from "@preact/signals";
import type { PickySessionMessage, PickyToolActivity } from "@src/protocol";
import type { PathPlace } from "@ui/hud-panels/model/paths";
import type { ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import type { Picture } from "../files";
import type { ReferenceTitles } from "../references";

export interface RowContext {
  /** Which side of the card a report opens on; undefined without room beside it. */
  reportSide: ReadonlySignal<"left" | "right" | undefined>;
  /** The message whose report is beside the card. */
  reportId: ReadonlySignal<string | undefined>;
  tools: ReadonlySignal<readonly PickyToolActivity[]>;
  /** Turns whose calls are listed, by the id of their summary. */
  listed: ReadonlySignal<ReadonlySet<string>>;
  /** The call the side panel shows. */
  selectedCall: ReadonlySignal<string | undefined>;
  place: ReadonlySignal<PathPlace>;
  titles: ReferenceTitles;
  toggleCalls(message: PickySessionMessage, range: ToolHistoryRange): void;
  openCall(id: string, range: ToolHistoryRange): void;
  openHistory(range: ToolHistoryRange): void;
  openLink(url: string): void;
  picture(path: string): ReadonlySignal<Picture>;
  lookAgain(path: string): void;
  openFile(path: string): void;
  revealFile(path: string): void;
  /** The message whose screen context is shown over the page. */
  detailsOf: Signal<string | undefined>;
}
