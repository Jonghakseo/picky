/** The field under the conversation (`PickyHubConversationComposer`). It alone reads the draft. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { replyPreview } from "../../room/policy/reply";
import { Spinner } from "../components/buttons";
import { TextBox } from "../../text-box/TextBox";
import { px, useHub } from "../components/environment";
import { HubInlineStatus } from "../components/states";
import type { ConversationDraft, SendResult } from "./draft";

/** The field grows from one line to five. */
const HEIGHT = { least: 22, most: 110 } as const;

export function Composer({ draft, onSend }: { draft: ConversationDraft; onSend: (text: string, replyTo: PickyReplyReference | undefined) => Promise<SendResult> }): JSX.Element {
  const { mainAgentName, fontScale } = useHub();
  const box = useRef<HTMLTextAreaElement>(null);
  const [isSending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const { text, replyTo, focusRequest } = draft.state.value;
  const canSend = !isSending && text.trim() !== "";
  // The page may still be hidden in the moment that asks for the focus.
  useEffect(() => { if (draft.takeFocusRequest()) requestAnimationFrame(() => box.current?.focus()); }, [focusRequest]);

  const isUnderWay = useRef(false);
  const send = async (): Promise<void> => {
    if (isUnderWay.current || draft.state.peek().text.trim() === "") return;
    isUnderWay.current = true;
    setSending(true);
    setError(undefined);
    const result = await draft.submit(onSend).catch((cause: unknown): SendResult => ({ ok: false, reason: cause instanceof Error ? cause.message : String(cause) }));
    isUnderWay.current = false;
    setSending(false);
    if (result?.ok === false) setError(result.reason);
    else box.current?.focus();
  };
  const placeholder = t("hub.conversation.composer.placeholder", mainAgentName);
  return (
    <div class="hv-composer">
      <div>
        {error !== undefined && <HubInlineStatus tone="error" message={error} />}
        {replyTo && <div class="hv-reply" title={replyTo.excerpt} aria-label={t("hud.composer.reply.accessibilityLabel", replyPreview(replyTo.excerpt))}><Icon name="arrowshape.turn.up.left" size={12} /><span>{replyPreview(replyTo.excerpt)}</span><button type="button" class="hb-focus" aria-label={t("hud.composer.reply.cancel")} title={t("hud.composer.reply.cancel")} onClick={() => draft.reply(undefined)}><Icon name="xmark" size={9} /></button></div>}
        <div class="hv-field">
          <TextBox inputRef={box} class="hv-text" label={placeholder} description={t("hub.conversation.composer.hint")} placeholder={placeholder} heights={[px(HEIGHT.least * fontScale), px(HEIGHT.most * fontScale)]} shiftStartsLine value={text} onInput={draft.setText} onSubmit={() => void send()} />
          <button type="button" class="hv-send hb-focus" disabled={!canSend} aria-label={t("hub.conversation.send")} title={t("hub.conversation.send")} onClick={() => void send()}><span>{isSending ? <Spinner size={14} /> : <Icon name="arrow.up" size={15} />}</span></button>
        </div>
      </div>
    </div>
  );
}
