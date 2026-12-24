/**
 * A fenced code block with its own copy button. The HUD copies a whole bubble
 * only; on a phone, selecting one block out of a long answer by hand is hard,
 * so each block copies just its own text (docs/remote-pwa-plan.md "폰에서 바뀌는 것").
 */
import type { JSX } from "preact";

import { useCopyFeedback } from "../copy";
import { t } from "@ui/room/i18n";

export interface CodeBlockProps {
  text: string;
  /** The fence's info string; its first word is shown as the language. */
  lang?: string | undefined;
}

export function CodeBlock({ text, lang }: CodeBlockProps): JSX.Element {
  const { copied, copy } = useCopyFeedback();
  return <CodeBlockView text={text} lang={lang} copied={copied} onCopy={copy} />;
}

/** The block as drawn; the button hands this block's own text to `onCopy`. */
export function CodeBlockView({ text, lang, copied, onCopy }: CodeBlockProps & { copied: boolean; onCopy: (text: string) => void }): JSX.Element {
  const language = lang?.trim().split(/\s+/)[0] ?? "";
  return (
    <div class="md-code">
      <div class="md-code-bar">
        <span class="md-code-lang">{language}</span>
        <button
          class="md-code-copy"
          type="button"
          aria-label={copied ? t("hud.report.copied") : t("remote.room.code.copy")}
          onClick={(event: MouseEvent) => {
            // Inside a bubble, a tap also opens the bubble's own actions.
            event.stopPropagation();
            onCopy(text);
          }}
        >
          {copied ? t("hud.report.copied") : t("hud.report.copy")}
        </button>
      </div>
      {/* Long lines scroll sideways; a keyboard can only scroll what it can focus. */}
      <pre tabIndex={0}>
        <code>{text}</code>
      </pre>
    </div>
  );
}
