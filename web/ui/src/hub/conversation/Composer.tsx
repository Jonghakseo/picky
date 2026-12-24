/** The field under the conversation (`PickyHubConversationComposer`). It alone reads the draft. */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { replyPreview } from "../../room/policy/reply";
import { Spinner } from "../components/buttons";
import { isComposingKey } from "../components/fields";
import { px, useHub } from "../components/environment";
import { HubInlineStatus } from "../components/states";
import type { ConversationDraft, SendResult } from "./draft";

/** `onMeasuredContentHeight`: the field grows from one line to five. */
const HEIGHT = { least: 22, most: 110 } as const;

const isReturn = (event: KeyboardEvent): boolean => event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter";

export function Composer({ draft, onSend }: { draft: ConversationDraft; onSend: (text: string, replyTo: PickyReplyReference | undefined) => Promise<SendResult> }): JSX.Element {
  const { mainAgentName, fontScale, contentWidth } = useHub();
  const box = useRef<HTMLTextAreaElement>(null);
  const [isSending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  /** Return was pressed while an input method composed: it ends the syllable first, then sends. */
  const sendsAfterComposition = useRef(false);
  const { text, replyTo, focusRequest } = draft.state.value;
  const canSend = !isSending && text.trim() !== "";
  useLayoutEffect(() => {
    const node = box.current!;
    node.style.height = "0";
    node.style.height = px(Math.min(Math.max(node.scrollHeight, HEIGHT.least * fontScale), HEIGHT.most * fontScale));
  }, [text, fontScale, contentWidth]);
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
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!isReturn(event) || event.shiftKey || event.altKey || event.ctrlKey) return;
    if (isComposingKey(event)) {
      sendsAfterComposition.current = true;
      return;
    }
    // Some input methods report the same press a second time once the syllable has ended. It is sent once and never adds a line.
    event.preventDefault();
    sendsAfterComposition.current = false;
    void send();
  };
  const onCompositionEnd = (event: CompositionEvent): void => {
    if (!sendsAfterComposition.current) return;
    const field = event.currentTarget as HTMLTextAreaElement;
    // The last syllable is in the field only after this event.
    setTimeout(() => {
      if (!sendsAfterComposition.current) return;
      sendsAfterComposition.current = false;
      draft.setText(field.value.replace(/\n$/, ""));
      void send();
    });
  };
  const placeholder = t("hub.conversation.composer.placeholder", mainAgentName);
  return (
    <div class="hv-composer">
      <div>
        {error !== undefined && <HubInlineStatus tone="error" message={error} />}
        {replyTo && <div class="hv-reply" title={replyTo.excerpt} aria-label={t("hud.composer.reply.accessibilityLabel", replyPreview(replyTo.excerpt))}><Icon name="arrowshape.turn.up.left" size={12} /><span>{replyPreview(replyTo.excerpt)}</span><button type="button" class="hb-focus" aria-label={t("hud.composer.reply.cancel")} title={t("hud.composer.reply.cancel")} onClick={() => draft.reply(undefined)}><Icon name="xmark" size={9} /></button></div>}
        <div class="hv-field">
          <textarea ref={box} rows={1} spellcheck={false} aria-label={placeholder} aria-description={t("hub.conversation.composer.hint")} placeholder={placeholder} value={text} onInput={(event) => draft.setText(event.currentTarget.value)} onKeyDown={onKeyDown} onCompositionEnd={onCompositionEnd} />
          <button type="button" class="hv-send hb-focus" disabled={!canSend} aria-label={t("hub.conversation.send")} title={t("hub.conversation.send")} onClick={() => void send()}><span>{isSending ? <Spinner size={14} /> : <Icon name="arrow.up" size={15} />}</span></button>
        </div>
      </div>
    </div>
  );
}
