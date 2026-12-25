/** What the desktop puts into the composer's box: links as chips (PickyComposerReferenceChipView.swift), and the color of the word the list is about. */
import type { JSX, RefObject } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import type { ComposerSlots } from "@ui/room/contract";
import { referenceShown, type ReferenceTitles } from "../references";

export function ReferenceChips({ links, titles, onRemove }: { links: readonly string[]; titles: ReferenceTitles; onRemove: (link: string) => void }): JSX.Element | null {
  if (links.length === 0) return null;
  return (
    <div class="composer-attachments rf-chips">
      {links.map((link) => {
        const reference = referenceShown(link, titles);
        return reference && (
          <span key={link} class={`rf-chip is-${reference.status}`} title={reference.explanation ?? reference.label}>
            <i><Icon name={reference.symbol} size={9} /></i>
            {reference.prefix ? <em>{`${reference.prefix} \u203a`}</em> : null}<b>{reference.title}</b>{reference.detail ? <em>{reference.detail}</em> : null}
            <button type="button" title={t("hud.attachment.remove")} aria-label={t("hud.attachment.removeReference", reference.label)} onClick={() => onRemove(link)}><Icon name="xmark" size={8} /></button>
          </span>
        );
      })}
    </div>
  );
}

interface Match { before: string; word: string; box: { left: number; top: number; width: number; height: number }; scroll: number }

/**
 * A text field cannot color a part of its text, so the word the open list is about is drawn once more over itself. Nothing shows while a
 * syllable is being composed. It has the field's text metrics under a class of its own: whoever looks for the field must not find this.
 */
export function MatchedWord({ card }: { card: RefObject<HTMLElement | null> }): JSX.Element | null {
  const [match, setMatch] = useState<Match | undefined>(undefined);
  useEffect(() => {
    const root = card.current?.querySelector(".room-composer");
    const field = root?.querySelector<HTMLTextAreaElement>(".composer-editor");
    if (!root || !field) return;
    let isComposing = false;
    const look = (): void => {
      const upTo = field.value.slice(0, field.selectionStart);
      const word = /\S*$/.exec(upTo)![0];
      if (isComposing || word === "" || !root.querySelector(".slash-panel")) return setMatch(undefined);
      const { offsetLeft: left, offsetTop: top, clientWidth: width, clientHeight: height } = field;
      setMatch({ before: upTo.slice(0, upTo.length - word.length), word, box: { left, top, width, height }, scroll: field.scrollTop });
    };
    const compose = (event: Event): void => { isComposing = event.type === "compositionstart"; look(); };
    const observer = new MutationObserver(look);
    observer.observe(root, { childList: true, subtree: true });
    for (const name of ["input", "keyup", "click", "scroll"]) field.addEventListener(name, look);
    for (const name of ["compositionstart", "compositionend"]) field.addEventListener(name, compose);
    return () => {
      observer.disconnect();
      for (const name of ["input", "keyup", "click", "scroll"]) field.removeEventListener(name, look);
      for (const name of ["compositionstart", "compositionend"]) field.removeEventListener(name, compose);
    };
  }, []);
  if (!match) return null;
  const { left, top, width, height } = match.box;
  return <div class="composer-match" aria-hidden="true" style={{ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` }}><div style={{ transform: `translateY(${-match.scroll}px)` }}>{match.before}<mark>{match.word}</mark></div></div>;
}

/** `ComposerLabelPolicy.sendHelpText`. */
export const sendHelp: NonNullable<ComposerSlots["sendHelp"]> = ({ bashMode, kind, hasDraft, isCompacting }) => {
  if (isCompacting) return t("hud.composer.send.compacting");
  if (kind === null) return t("hud.composer.send.unavailable");
  if (!hasDraft) return t("hud.composer.send.empty");
  if (bashMode !== "none") return bashMode === "private" ? t("hud.composer.send.bashPrivate") : t("hud.composer.send.bashVisible");
  return kind === "steer" ? t("hud.composer.send.steer") : t("hud.composer.send.followUp");
};
