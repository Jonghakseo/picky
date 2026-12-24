/**
 * The `picky://` links pasted into a user message, drawn as quiet lines under its bubble
 * (PickyMessageReferenceLinksView.swift). The phone has no Hub page to open, so a line is
 * plain text: the page's icon and its name, plus the position for a meeting link. A message
 * that was only links keeps no empty bubble; its lines share one thin capsule.
 */
import type { JSX } from "preact";

import type { PickyReplyReference } from "@src/protocol-reply-reference";
import { t } from "@ui/room/i18n";
import { Envelope, ListBullet, Waveform } from "../icons";
import { replyPreview } from "@ui/room/policy/reply";
import type { ReferenceLink } from "@ui/room/policy/reference-link";
import { referenceLabel } from "@ui/room/policy/reference-link";
import { Gearshape } from "./transcript-icons";

function ReferenceIcon({ kind }: { kind: ReferenceLink["kind"] }): JSX.Element {
  switch (kind) {
    case "inboxItem":
      return <Envelope />;
    case "meeting":
      return <Waveform size={11} />;
    case "settings":
      return <Gearshape />;
    case "hubPage":
      return <ListBullet />;
  }
}

export function MessageReferenceLinks({ links, grouped }: { links: readonly ReferenceLink[]; grouped: boolean }): JSX.Element | null {
  if (links.length === 0) return null;
  return (
    <div class={`row row--user reference-links${grouped ? " is-grouped" : ""}`}>
      <div class="reference-links-body">
        {links.map((link) => (
          <div class="inbox-reference-body" key={link.id}>
            <ReferenceIcon kind={link.kind} />
            <span class="inbox-reference-title">{referenceLabel(link)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The message a user message replied to, as a quiet quote above its bubble (PickyReplyQuoteView.swift). Only the excerpt was
 * sent, so there is nothing to jump to: it is plain text, one line, cut at the tail.
 */
export function ReplyQuoteLine({ reply }: { reply: PickyReplyReference }): JSX.Element {
  const preview = replyPreview(reply.excerpt);
  return (
    <div class="row row--user reply-quote">
      <div class="reply-quote-body">
        <span class="reply-quote-text" aria-hidden="true">{preview}</span>
        <span class="sr-only">{t("hud.message.replyQuote.accessibilityLabel", preview)}</span>
      </div>
    </div>
  );
}
