/**
 * The meeting card beside the dock and the sheet that hands its actions to a Pickle (Picky/HUD/Meetings/PickyMeetingCardPanelController.swift,
 * PickyMeetingHandoffWindowController.swift). The card never takes the keyboard when it opens: the user is talking in another app.
 */
import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { HandoffSheet, MeetingCard, type MeetingCardActions } from "@ui/hud-panels/components/MeetingCard";
import { handoffFrame, meetingCardFrame, type MeetingCardModel } from "@ui/hud-panels/model/meeting";
import type { PathPlace } from "@ui/hud-panels/model/paths";
import type { Rect, Size } from "../dock/layout";
import { useHover } from "../page/hover";
import type { DockSide } from "../tokens";

/** Everything the card can ask for except the sheet, which the page opens itself. */
export type MeetingRequests = Omit<MeetingCardActions, "handOff"> & { handOff(numbers: number[], folder: string | undefined): void };

export interface MeetingPanelProps {
  meeting: MeetingCardModel;
  /** Where a hand-off starts: the first pinned or recent folder that is still there. */
  firstFolder(): Promise<string | undefined>;
  /** The dock's visible shell and an open card, together. */
  chrome: Rect;
  area: Size;
  side: DockSide;
  place: PathPlace;
  requests: MeetingRequests;
  pickFolder(): Promise<string | undefined>;
  /** An expanded dock stays so while the pointer is on the card. */
  onHover(isOver: boolean): void;
  onClose(): void;
}

export function MeetingPanel({ meeting, firstFolder, chrome, area, side, place, requests, pickFolder, onHover, onClose }: MeetingPanelProps): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(320);
  const [sheetSize, setSheetSize] = useState<Size | undefined>(undefined);
  const [handoff, setHandoff] = useState<{ only?: number; folder?: string } | undefined>(undefined);
  useHover(node, onHover);
  useLayoutEffect(() => {
    const measure = (): void => {
      if (node.current) setHeight(node.current.offsetHeight);
      setSheetSize(sheet.current ? { width: sheet.current.offsetWidth, height: sheet.current.offsetHeight } : undefined);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const part of [node.current, sheet.current]) if (part) observer.observe(part);
    return () => observer.disconnect();
  }, [handoff !== undefined]);
  const workArea = { x: 0, y: 0, ...area };
  const frame = meetingCardFrame(chrome, workArea, side, height);
  const beside = sheetSize && handoffFrame(sheetSize, frame, workArea);
  const { handOff: _handOff, ...rest } = requests;
  return (
    <>
      <div ref={node} class="hud-meeting" data-chrome={14} style={{ left: `${frame.x}px`, top: `${frame.y}px`, width: `${frame.width}px` }}>
        <MeetingCard meeting={meeting} place={place} actions={{ ...rest, handOff: (only) => void firstFolder().then((folder) => setHandoff({ ...(only === undefined ? {} : { only }), ...(folder === undefined ? {} : { folder }) })) }} onClose={onClose} />
      </div>
      {handoff && meeting.phase.kind === "done" ? (
        <div ref={sheet} class="hud-handoff" data-chrome={14} style={beside ? { left: `${beside.x}px`, top: `${beside.y}px` } : { visibility: "hidden" }}>
          <HandoffSheet actions={meeting.phase.actions} only={handoff.only} folder={handoff.folder} place={place} onPickFolder={() => void pickFolder().then((folder) => { if (folder !== undefined) setHandoff((held) => (held ? { ...held, folder } : held)); })}
            onConfirm={(numbers, folder) => { setHandoff(undefined); requests.handOff(numbers, folder); }} onCancel={() => setHandoff(undefined)} />
        </div>
      ) : null}
    </>
  );
}
