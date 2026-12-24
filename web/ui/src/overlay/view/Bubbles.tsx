/** The words beside the pointer. Each draws its card only; its window adds the shadow's room (`bubbleWindow`, displays.ts). */
import type { JSX } from "preact";
import { Icon } from "../../icon/Icon";
import type { LabelLook } from "../model/companion";
import { easeOut, elapsedPart } from "../model/motion";
import type { LineRun, ReplyLayout } from "../model/reply-layout";
import type { TextRuler } from "../geometry/text-measure";
import { PROMPT, TIMES } from "../pending-tokens";
import { css } from "./css";
import { ThemeGlyph } from "./theme-glyph";

export function PointerLabel({ look: { text, scale, opacity } }: { look: LabelLook }): JSX.Element {
  // It arrives bright and settles while it pops in.
  const early = 1 - scale;
  return <div class="ov-label" style={{ opacity, transform: `scale(${scale})`, boxShadow: `0 0 ${12 + early * 32}px color-mix(in srgb, var(--ds-color-overlay-cursor-blue) ${Math.min(100, Math.max(0, 50 + early * 100))}%, transparent)` }}>{text}</div>;
}

/** `PickyShakeReactionText`. Not in the catalog on the Mac either: it is a sound, and the list knows more languages than Picky speaks. */
const CRIES: Readonly<Record<string, string>> = { ko: "꺄악", ja: "きゃっ", zh: "啊！", es: "¡Ay!", fr: "Ah !", de: "Ah!", it: "Ah!", pt: "Ai!", vi: "Á!", th: "ว้าย!" };

export function startledCry(language: string): string {
  return CRIES[language.toLowerCase().split(/[-_]/)[0]] ?? "Eek!";
}

export function StartledBubble({ language }: { language: string }): JSX.Element {
  return <div class="ov-startled">{startledCry(language)}</div>;
}

/** As wide as its widest line, up to 282 px. */
export function promptWidth(text: string, ruler: TextRuler): number {
  return Math.ceil(Math.min(Math.max(1, ...text.split(/\r?\n/).map((line) => ruler.width(line || " ", PROMPT))), PROMPT.maxWidth));
}

/** The words Picky understood, while it prepares the answer. `since`: when they appeared. */
export function PromptBubble({ text, ruler, since, now }: { text: string; ruler: TextRuler; since: number; now: number }): JSX.Element {
  return <div class="ov-prompt" style={{ opacity: easeOut(elapsedPart(now, since, TIMES.promptBubble)) }}><p style={css({ width: promptWidth(text, ruler), WebkitLineClamp: PROMPT.maxLines })}>{text}</p></div>;
}

function Words({ text, isBold, isItalic, isCode, isStruck, isLink, isRead }: LineRun): JSX.Element {
  const names = [isBold && "ov-bold", isItalic && "ov-italic", isCode && "ov-code", isStruck && "ov-struck", isLink && "ov-link", isRead === false && "ov-unread"].filter(Boolean).join(" ");
  return <span class={names || undefined}>{text}</span>;
}

/** The reply. `palette="hub"`: the preview in the Hub's settings draws the same card with the Hub's colors. */
export function ReplyCard({ layout, agentName, isReadAloud, palette }: { layout: ReplyLayout; agentName: string; isReadAloud: boolean; palette?: "hub" }): JSX.Element {
  const { metrics, paragraphs, width } = layout;
  return (
    <div class="ov-surface ov-reply" data-palette={palette} style={css({ padding: `${metrics.paddingY}px ${metrics.paddingX}px`, fontSize: metrics.fontSize })}>
      <div class="ov-reply-head" aria-hidden="true" style={css({ fontSize: metrics.headerSize, lineHeight: `${Math.ceil(metrics.headerSize * 1.178)}px`, marginBottom: metrics.headerGap })}>
        <span class="ov-reply-mark"><ThemeGlyph slot="cursor.normal" size={metrics.headerSize} /></span>
        <span class="ov-reply-name">{agentName}</span>
        {/* Always there, so the card keeps its width when the voice starts and stops. */}
        <span class="ov-reply-speaker" style={{ opacity: isReadAloud ? 1 : 0 }}><Icon name="speaker.wave.2.fill" size={metrics.headerSize + 3} /></span>
      </div>
      <div class="ov-reply-text" style={css({ width, gap: metrics.paragraphGap })}>
        {paragraphs.map((lines, index) => (
          <p key={index} style={css({ gap: metrics.lineSpacing })}>
            {lines.map((line, at) => <span key={at} class="ov-line" style={css({ height: metrics.lineHeight, lineHeight: `${metrics.lineHeight}px` })}>{line.map((run, part) => <Words key={part} {...run} />)}</span>)}
          </p>
        ))}
      </div>
    </div>
  );
}
