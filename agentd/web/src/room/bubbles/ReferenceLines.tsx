/**
 * The `picky://` links pasted into a user message, drawn as quiet lines under its bubble
 * (PickyMessageReferenceLinksView.swift). The phone has no Hub page to open, so a line is
 * plain text: the page's icon and its name, plus the position for a meeting link. A message
 * that was only links keeps no empty bubble; its lines share one thin capsule.
 */
import type { JSX } from "preact";

import { Envelope, ListBullet, Waveform } from "../icons";
import type { ReferenceLink } from "../policy/reference-link";
import { referenceLabel } from "../policy/reference-link";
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
