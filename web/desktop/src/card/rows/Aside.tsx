/**
 * The time a message was sent, with the buttons to reply and to open it as a report above it (Picky/HUD/Conversation/Bubbles/
 * PickyBubbleTimestamp.swift). They show under the pointer and to the keyboard; their room is kept all the time, so nothing moves. An
 * extension's message has no time: its report button lies in its corner (PickyOpenAsReportHoverIcon.swift).
 */
import type { JSX } from "preact";
import type { PickySessionMessage } from "@src/protocol";
import { openReportHelp } from "@ui/hud-panels/model/report";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import type { BubbleAsideProps } from "@ui/room/contract";
import { offersReport } from "@ui/room/policy/report";
import type { RowContext } from "./context";

/** The widest times of both languages: the bubble's width does not depend on the hour or the language. */
const WIDEST = ["\uc624\ud6c4 12:59", "12:59 PM"];
/** A card cuts a longer block of code, so its message is offered whole. */
const CODE_LINES = 4;

export const hasLongCode = (text: string): boolean => [...text.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].some(([, code]) => code!.replace(/\n$/, "").split("\n").length > CODE_LINES);
/** A plain line of the system is offered as well when a block of code in it is cut. */
export const canOpenAsReport = (message: PickySessionMessage): boolean => offersReport(message) || (message.kind === "system" && message.notifyType === undefined && message.customType === undefined && hasLongCode(message.text ?? ""));

export function asideOf(context: RowContext): (props: BubbleAsideProps) => JSX.Element {
  return function Aside({ message, side, time, onReply, onOpenAsReport }) {
    const panel = context.reportSide.value;
    const report = canOpenAsReport(message) ? (
      <button
        type="button" class={`by-button is-report${context.reportId.value === message.id ? " is-shown-beside" : ""}`} data-side={panel ?? "none"} title={openReportHelp(panel)} aria-label={openReportHelp(panel)}
        onClick={(event) => { event.stopPropagation(); onOpenAsReport(); }}
      ><Icon name={panel === "left" ? "sidebar.left" : panel === "right" ? "sidebar.right" : "macwindow"} size={11} /></button>
    ) : null;
    if (message.customType !== undefined) return <span class="by-corner">{report}</span>;
    const reply = onReply ? <button type="button" class="by-button is-reply" title={t("hud.message.reply")} aria-label={t("hud.message.reply")} onClick={onReply}><Icon name="arrowshape.turn.up.left" size={11} /></button> : null;
    return (
      <span class={`by is-${side}`}>
        {reply}
        {report}
        <span class="by-time"><time>{time ?? ""}</time>{WIDEST.map((words) => <i key={words} aria-hidden="true">{words}</i>)}</span>
      </span>
    );
  };
}
