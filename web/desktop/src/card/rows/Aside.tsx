/**
 * The time a message was sent, with the buttons to reply and to open it as a report above it (Picky/HUD/Conversation/Bubbles/
 * PickyBubbleTimestamp.swift). They show under the pointer and to the keyboard; their room is kept all the time, so nothing moves. Only a
 * request and a reply have a time: the report button of any other message lies in its corner (PickyAgentBubbleSurfaceView.swift `layout`,
 * and PickyOpenAsReportHoverIcon.swift for an extension's). A request offers its report in the menu alone.
 */
import type { JSX } from "preact";
import type { PickySessionMessage } from "@src/protocol";
import { openReportHelp } from "@ui/hud-panels/model/report";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import type { BubbleAsideProps } from "@ui/room/contract";
import { macBlocks } from "@ui/room/markdown/mac-blocks";
import { offersReport } from "@ui/room/policy/report";
import type { RowContext } from "./context";
import { CODE_LINES } from "./Markdown";

/** The widest times of both languages: the bubble's width does not depend on the hour or the language. */
const WIDEST = ["\uc624\ud6c4 12:59", "12:59 PM"];

export const hasLongCode = (text: string): boolean => /```|~~~/.test(text) && macBlocks(text).some((block) => (block.kind === "code" || block.kind === "mermaid") && block.text.split("\n").length > CODE_LINES);
/** A plain line of the system and a request are offered as well when a block of code in them is long. */
export const canOpenAsReport = (message: PickySessionMessage): boolean =>
  offersReport(message) || (((message.kind === "system" && message.notifyType === undefined && message.customType === undefined) || message.kind === "user_text") && hasLongCode(message.text ?? ""));

export function asideOf(context: RowContext): (props: BubbleAsideProps) => JSX.Element {
  return function Aside({ message, side, time, onReply, onOpenAsReport }) {
    const panel = context.reportSide.value;
    // Only a reply's button knows that its report is open.
    const isShown = message.kind === "agent_text" && context.reportId.value === message.id;
    const help = isShown ? t("hud.report.sidePanel.close") : openReportHelp(panel);
    const report = side === "agent" && canOpenAsReport(message) ? (
      <button
        type="button" class={`by-button is-report${isShown ? " is-shown-beside" : ""}`} data-side={panel ?? "none"} title={help} aria-label={help} aria-pressed={isShown}
        onClick={(event) => { event.stopPropagation(); onOpenAsReport(); }}
      ><Icon name={panel === "left" ? "sidebar.left" : panel === "right" ? "sidebar.right" : "macwindow"} size={11} /></button>
    ) : null;
    if (side === "agent" && message.kind !== "agent_text") return <span class={`by-corner${message.customType === undefined ? " is-plain" : ""}`}>{report}</span>;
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
