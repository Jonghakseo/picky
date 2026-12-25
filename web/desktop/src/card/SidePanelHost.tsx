/**
 * What opens beside the card: a report, one tool call, or what the current request thought and ran
 * (Picky/HUD/Artifacts/PickyReportSidePanelController.swift, ToolHistory/PickyToolCallRouter.swift). It lives and goes with the card.
 * Without room beside the card the same thing opens in a window.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import type { PickySessionMessage, PickyToolActivity } from "@src/protocol";
import type { PanelActions } from "@ui/hud-panels/components/parts";
import { ReportPanel, type Reading, type ReportPreferences } from "@ui/hud-panels/components/ReportViewer";
import { SidePanel } from "@ui/hud-panels/components/SidePanel";
import { ToolCallPanel } from "@ui/hud-panels/components/ToolCallPanel";
import { WorkProcessPanel } from "@ui/hud-panels/components/WorkProcessPanel";
import type { PathPlace } from "@ui/hud-panels/model/paths";
import { reportTitle, documentId, type PanelPage, type ReportDocument, type Rect } from "@ui/hud-panels/model/report";
import { ToolDetails } from "@ui/hud-panels/model/tool-detail";
import { ToolEntries } from "@ui/hud-panels/model/tool-history";
import { currentTurnRange, type ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import { openAsReportMarkdown } from "@ui/room/policy/report";
import { isCloseKey } from "../page/close-key";
import type { PageSource } from "../page/source";
import { detailLoader, toolsIn } from "./tools";

/** The message as a report, by the time it was sent. Undefined when it has no text to read. */
export function messageReport(sessionId: string, message: PickySessionMessage, locale: string): ReportDocument | undefined {
  const markdown = openAsReportMarkdown(message);
  return markdown === null ? undefined : { id: documentId.message(sessionId, message.id), sessionId, title: reportTitle(message, locale), markdown };
}

/** A report whose message is still being written, or was rewritten, shows what it says now. */
export function currentReport(document: ReportDocument, messages: readonly PickySessionMessage[], locale: string): ReportDocument {
  const message = messages.find(({ id }) => documentId.message(document.sessionId, id) === document.id);
  const now = message && messageReport(document.sessionId, message, locale);
  return now && now.markdown !== document.markdown ? now : document;
}

/** Where the reader was in the last report beside a card, and what they searched for, for as long as the dock's page is there. */
const lastReading: Reading = {};

export interface SidePanelHostProps {
  source: PageSource;
  sessionId: string;
  frame: Rect;
  path: readonly PanelPage[];
  onPath(path: PanelPage[]): void;
  /** The call on top, and the turn whose calls are a step away. */
  call: { id: string; range: ToolHistoryRange } | undefined;
  /** From the work process: the call goes on top of it. */
  onOpenCall(id: string, range: ToolHistoryRange): void;
  /** The one before or after, in the same page. */
  onSelectCall(id: string): void;
  messages: readonly PickySessionMessage[];
  tools: readonly PickyToolActivity[];
  sessionFile: string | undefined;
  isRunning: boolean;
  presence: { writing: boolean; preparingTool: boolean };
  place: PathPlace;
  locale: string;
  actions: PanelActions;
  preferences: ReportPreferences;
  onPreferences(next: ReportPreferences): void;
  onOpenPath(path: string): void;
  onRevealReport(document: ReportDocument): void;
  openHistory(range: ToolHistoryRange): void;
  openReportWindow(document: ReportDocument): void;
}

export function SidePanelHost(props: SidePanelHostProps): JSX.Element {
  const { source, sessionId, frame, path, onPath, call, messages, tools, sessionFile, place, locale, actions } = props;
  const details = useMemo(() => new ToolDetails(detailLoader(source, sessionId), sessionFile), []);
  useEffect(() => () => details.close(), []);
  useEffect(() => details.update(tools, sessionFile), [tools, sessionFile]);
  const known = useRef<ToolEntries | undefined>(undefined);
  known.current ??= new ToolEntries(place);
  const turn = currentTurnRange(messages);
  const work = useMemo(
    () => ({ messages, entries: known.current!.in(turn, tools), isRunning: props.isRunning, isWritingReply: props.presence.writing, isPreparingToolCall: props.presence.preparingTool }),
    [messages, tools, props.isRunning, props.presence.writing, props.presence.preparingTool],
  );
  const inTurn = useMemo(() => (call ? toolsIn(call.range, tools) : []), [tools, call?.range.start, call?.range.end]);
  const callEntries = useMemo(() => new ToolEntries(place).in({}, inTurn), [inTurn]);
  const close = (): void => onPath([]);
  const top = path.at(-1)?.kind;
  // A report under or after another page is drawn anew: without its search, from its start (`PickyReportSidePanelRootView`).
  useLayoutEffect(() => { if (top !== "report") Object.assign(lastReading, { place: undefined, query: undefined, match: undefined } satisfies Reading); }, [top]);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!isCloseKey(event)) return;
    event.preventDefault();
    // The card has the same key.
    event.stopPropagation();
    close();
  };
  return (
    <div class="hud-side-panel" data-chrome={14} onKeyDown={onKeyDown} style={{ left: `${frame.x}px`, top: `${frame.y}px`, width: `${frame.width}px`, height: `${frame.height}px` }}>
      <SidePanel path={path} onPath={onPath} onClose={close}>
        {(page, back) => {
          if (page.kind === "workProcess") return <WorkProcessPanel work={work} back={back} actions={actions} onOpenCall={(id) => props.onOpenCall(id, turn)} onDetach={() => { close(); props.openHistory(turn); }} onClose={close} />;
          if (page.kind === "report") {
            const document = currentReport(page.document, messages, locale);
            return <ReportPanel document={document} reading={lastReading} back={back} preferences={props.preferences} onPreferences={props.onPreferences} actions={actions} onRevealFile={() => props.onRevealReport(document)} onOpenPath={props.onOpenPath} onDetach={() => { close(); props.openReportWindow(document); }} onClose={close} />;
          }
          const range = call?.range ?? {};
          return <ToolCallPanel tools={inTurn} entries={callEntries} selectedId={call?.id ?? ""} details={details} place={place} back={back} actions={actions} onSelect={props.onSelectCall} onDetach={() => { close(); props.openHistory(range); }} onClose={close} />;
        }}
      </SidePanel>
    </div>
  );
}
