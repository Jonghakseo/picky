/** One message (`PickyHubConversationMessage`): the user's in a bubble on the right, the agent's as the page's reading text. */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { memo } from "../../memo";
import { ScreenContextThumbnails } from "../../room/bubbles/Bubbles";
import { referenceLabel, splitReferenceText, type ReferenceKind } from "../../room/policy/reference-link";
import { replyPreview, replyReference } from "../../room/policy/reply";
import { HubMenu, menuPoint } from "../components/menu";
import type { PopoverPoint } from "../components/popover";
import { inboxItemLink } from "../model/deep-link";
import { messageText, messageTime, type ConversationMessage } from "./model";
import { Reading } from "../markdown/Reading";

const LINK_ICON: Record<ReferenceKind, SymbolName> = { inboxItem: "envelope", meeting: "waveform", settings: "gearshape", hubPage: "list.bullet" };

export interface MessageActions {
  /** An address of the web, or one of Picky's own (`picky://`). */
  openLink(url: string): void;
  /** A file the conversation names. */
  openFile(path: string): void;
  /** Where a screenshot of the conversation can be loaded from. */
  fileUrl(path: string): string;
}

export interface MessageProps {
  message: ConversationMessage;
  mainAgentName: string;
  /** The start of today, so that the clock alone draws nothing again. */
  today: number;
  actions: MessageActions;
  onReply: (to: PickyReplyReference) => void;
}

const Reference = ({ icon, title, onOpen }: { icon: SymbolName; title: string; onOpen: () => void }): JSX.Element => <button type="button" class="hv-reference hb-focus" title={title} onClick={onOpen}><Icon name={icon} size={13} /><span>{title}</span></button>;

/** Drawn again only when its own message changes: a long conversation does not pay for a new entry. */
export const Message = memo(function Message({ message, mainAgentName, today, actions, onReply }: MessageProps): JSX.Element {
  const [menu, setMenu] = useState<PopoverPoint>();
  const isUser = message.role === "user";
  const text = messageText(message);
  const { body, links } = isUser ? splitReferenceText(text) : { body: text, links: [] };
  /** To the whole message, or to the part of it that is selected. */
  const reply = (selection?: string): void => {
    const reference = replyReference(message.role, selection ?? body);
    if (reference) onReply(selection === undefined ? reference : { ...reference, partial: true });
  };
  const onContextMenu = (event: MouseEvent): void => {
    if (body.trim() !== "") setMenu(menuPoint(event));
  };
  return (
    <article class="hv-message" data-role={message.role}>
      {isUser && message.replyTo && <div class="hv-quote" title={message.replyTo.excerpt} aria-label={t("hud.message.replyQuote.accessibilityLabel", replyPreview(message.replyTo.excerpt))}>{replyPreview(message.replyTo.excerpt)}</div>}
      <div class="hv-content" onContextMenu={onContextMenu}>
        <div class="hv-meta">{isUser ? t("hub.conversation.you") : mainAgentName} {"\u00b7"} <time dateTime={message.createdAt}>{messageTime(Date.parse(message.createdAt), today)}</time></div>
        {isUser ? body !== "" && <div class="hv-bubble hb-selectable">{body}</div> : <Reading text={body} onOpenLink={actions.openLink} onOpenFile={actions.openFile} onReply={reply} />}
      </div>
      {isUser && message.screenContext && <ScreenContextThumbnails screenContext={message.screenContext} fileUrl={actions.fileUrl} onOpen={actions.openFile} />}
      {isUser && message.inboxItem && <Reference icon="envelope" title={message.inboxItem.title} onOpen={() => actions.openLink(inboxItemLink(message.inboxItem!.id))} />}
      {isUser && message.meeting && <Reference icon="waveform" title={message.meeting.title} onOpen={() => actions.openLink(`picky://meeting/${encodeURIComponent(message.meeting!.id)}`)} />}
      {/* A message of links alone has no bubble: they share one. */}
      {links.length > 0 && <div class="hv-links" data-grouped={body === "" || undefined}>{links.map((link) => <Reference key={link.id} icon={LINK_ICON[link.kind]} title={referenceLabel(link)} onOpen={() => actions.openLink(link.link)} />)}</div>}
      {menu && <HubMenu anchor={menu} label={t("hud.message.reply")} onClose={() => setMenu(undefined)} items={[{ title: t("hud.message.reply"), onSelect: () => reply() }]} />}
    </article>
  );
});
