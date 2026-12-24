/** The comment editor under the picked lines. Port of `PickyReviewDraftCell` (PickyReviewTableKit.swift). */
import type { JSX } from "preact";
import { useRef } from "preact/hooks";
import { anchorLabel, t } from "../copy";
import type { ReviewDraft } from "../model/types";

export function DraftEditor({ draft, initialText, onText, onSubmit, onCancel }: {
  draft: ReviewDraft;
  /** Read once: after that the text box owns its text, its undo history and an input method's composition. */
  initialText: string;
  onText: (text: string) => void;
  onSubmit: (text: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const input = useRef<HTMLTextAreaElement>(null);
  const first = useRef(initialText);
  const isEditing = draft.editingCommentId !== undefined;
  const typed = (event: KeyboardEvent): void => {
    event.stopPropagation();
    // While an input method composes, the keys belong to it.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) onSubmit(input.current!.value);
    else if (event.key === "Escape") onCancel();
    else return;
    event.preventDefault();
  };
  return (
    <div class="rv-editor" data-card>
      <span class="rv-editor-title">{t(isEditing ? "hud.review.draft.editTitle" : "hud.review.draft.newTitle", anchorLabel(draft.anchor))}</span>
      <textarea ref={input} aria-label={t("hud.review.draft.accessibilityLabel")} defaultValue={first.current} onInput={(event) => onText(event.currentTarget.value)} onKeyDown={typed} spellcheck={false} />
      <footer>
        <span class="rv-editor-hint">{t(isEditing ? "hud.review.draft.hint.save" : "hud.review.draft.hint.add")}</span>
        <button type="button" class="rv-action rv-secondary" onClick={onCancel}>{t("hud.review.draft.cancel")}</button>
        <button type="button" class="rv-action rv-primary" onClick={() => onSubmit(input.current!.value)}>{t(isEditing ? "hud.review.draft.save" : "hud.review.draft.add")}</button>
      </footer>
    </div>
  );
}
