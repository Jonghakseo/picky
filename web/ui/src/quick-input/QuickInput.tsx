/**
 * Quick Input: the small composer that opens beside the pointer (`QuickInputPanelView`). It fills its window, whose place comes from
 * `quickInputWindow` (overlay/geometry/displays.ts); `onSize` tells the shell how tall it wants to be. The page keeps the draft.
 */
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import { t } from "../i18n";
import { Icon } from "../icon/Icon";
import type { Size } from "../overlay/geometry/rect";
import { macLineHeight } from "../overlay/geometry/text-measure";
import { ThemeGlyph } from "../overlay/view/theme-glyph";
import { replyPreview } from "../room/policy/reply";
import { quickInputTokens } from "../desktop/tokens/quick-input";
import { TextBox } from "../text-box/TextBox";
import { showsHistory } from "./history";
import { css } from "../overlay/view/css";
import { QuickInputHistory, type QuickInputHistoryProps } from "./QuickInputHistory";

const LAYOUT = quickInputTokens.panelLayout;

export type QuickInputRecipient = { readonly kind: "main" } | { readonly kind: "pickle"; readonly id: string; readonly name: string };

/** Fixed when Quick Input opens: a Pickle armed later does not take the draft. `PickyQuickInputRecipientPolicy`. */
export function quickInputRecipient(targetID: string | undefined, name: string | undefined): QuickInputRecipient {
  const id = targetID?.trim();
  return id ? { kind: "pickle", id, name: name?.trim() || t("common.pickle") } : { kind: "main" };
}

export interface QuickInputProps {
  /** Counts the openings: each one takes the keyboard and starts the conversation at its place again. */
  readonly opening: number;
  readonly draft: string;
  readonly recipient: QuickInputRecipient;
  /** The user's name for the main agent. */
  readonly agentName: string;
  readonly replyTo: PickyReplyReference | null;
  readonly isSending: boolean;
  /** Why the last send failed. */
  readonly error: string | null;
  /** How many displays go with the request; null once that can no longer change. */
  readonly screens: number | null;
  readonly fontScale: number;
  readonly history: Omit<QuickInputHistoryProps, "opening" | "agentName">;
  readonly onDraft: (draft: string) => void;
  readonly onSubmit: (text: string) => void;
  readonly onClose: () => void;
  readonly onClearReply: () => void;
  readonly onToggleScreens: () => void;
  readonly onSize?: (size: Size) => void;
}

function Draft({ draft, prompt, fontScale, opening, onDraft, onSubmit, onClose }: Pick<QuickInputProps, "draft" | "fontScale" | "opening" | "onDraft" | "onClose"> & { prompt: string; onSubmit: () => void }): JSX.Element {
  const size = 13 * fontScale;
  const lineHeight = macLineHeight(size);
  // One line sits in the middle of its row; more lines keep the same room above them, so the line being typed stays.
  const above = Math.max(LAYOUT.minimumDraftTopInset, LAYOUT.draftRowHeight - LAYOUT.draftBottomInset - lineHeight);
  return <TextBox class="qi-draft" value={draft} label={prompt} placeholder={prompt} heights={[`${lineHeight}px`, `${lineHeight * LAYOUT.maxDraftLines}px`]} style={css({ fontSize: size, lineHeight: `${lineHeight}px`, marginTop: above })} focusKey={opening} onInput={onDraft} onSubmit={onSubmit} onCancel={onClose} />;
}

function screensLabel(count: number): string {
  return count === 0 ? t("quickInput.screenContext.label.excluded") : count === 1 ? t("quickInput.screenContext.label.included") : t("quickInput.screenContext.label.includedCount", count);
}

function screensHelp(count: number): string {
  return count === 0 ? t("quickInput.screenContext.help.excluded") : count === 1 ? t("overlay.captureBorder.contextLabel") : t("quickInput.screenContext.help.includedCount", count);
}

function Screens({ count, onToggle }: { count: number; onToggle: () => void }): JSX.Element {
  const help = screensHelp(count);
  return (
    <button type="button" class="qi-screens" data-included={count > 0 ? "" : undefined} title={help} aria-label={`${t("quickInput.screenContext.accessibilityLabel")}, ${help}`} onClick={onToggle}>
      <span class="qi-screens-icon">
        <Icon name="display" size={14} />
        {count === 0 && <svg viewBox="0 0 12 10" aria-hidden="true"><path class="qi-slash-gap" d="M0 0 12 10" /><path d="M0 0 12 10" /></svg>}
      </span>
      {screensLabel(count)}
    </button>
  );
}

function ReplyChip({ reply, onClear }: { reply: PickyReplyReference; onClear: () => void }): JSX.Element {
  const preview = replyPreview(reply.excerpt);
  return (
    <div class="qi-reply" title={reply.excerpt} role="group" aria-label={t("hud.composer.reply.accessibilityLabel", preview)}>
      <Icon name="arrowshape.turn.up.left" size={12} />
      <span>{preview}</span>
      <button type="button" aria-label={t("hud.composer.reply.cancel")} title={t("hud.composer.reply.cancel")} onClick={onClear}><Icon name="xmark" size={9} variant="filled" /></button>
    </div>
  );
}

export function QuickInput(props: QuickInputProps): JSX.Element {
  const { opening, draft, recipient, agentName, replyTo, isSending, error, screens, fontScale, history, onSubmit, onClose, onSize } = props;
  const root = useRef<HTMLDivElement>(null);
  const text = draft.trim();
  const canSend = text !== "" && !isSending;
  const submit = (): void => { if (canSend) onSubmit(text); };
  const prompt = recipient.kind === "main" ? t("quickInput.placeholder.main", agentName) : t("quickInput.placeholder.pickle", recipient.name);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || !onSize) return;
    const report = (): void => onSize({ width: node.offsetWidth, height: node.offsetHeight });
    const observer = new ResizeObserver(report);
    observer.observe(node);
    report();
    return () => observer.disconnect();
  }, [onSize]);
  return (
    <div class="qi-window" style={{ "--hud-font-scale": fontScale }}>
      <div ref={root} class="qi">
        {recipient.kind === "main" && showsHistory(history.entries, history.height) && <QuickInputHistory {...history} opening={opening} agentName={agentName} />}
        <div class="ov-surface qi-card">
          {replyTo && recipient.kind === "main" && <ReplyChip reply={replyTo} onClear={props.onClearReply} />}
          <Draft draft={draft} prompt={prompt} fontScale={fontScale} opening={opening} onDraft={props.onDraft} onSubmit={submit} onClose={onClose} />
          {error !== null && <p class="qi-error" role="alert"><Icon name="exclamationmark.circle.fill" size={14} /><span>{error}</span></p>}
          <div class="qi-controls">
            {/* The main agent has no name here: a recipient is said only when it is not the usual one. */}
            {recipient.kind === "pickle" && <span class="qi-recipient"><ThemeGlyph slot="pickle" size={10} /><span>{recipient.name}</span></span>}
            {screens !== null && <Screens count={screens} onToggle={props.onToggleScreens} />}
            <span class="qi-space" />
            <button type="button" class="qi-close" title={t("common.close")} aria-label={t("common.close")} onClick={onClose}><kbd>{t("overlay.mainCancel.escapeKey")}</kbd></button>
            <button type="button" class="qi-send" disabled={!canSend} title={t("hud.composer.submit.send")} aria-label={isSending ? t("common.sending") : t("hud.composer.submit.send")} onClick={submit}>
              {isSending ? <i class="qi-spinner" /> : <Icon name="arrow.up" size={13} variant="filled" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
