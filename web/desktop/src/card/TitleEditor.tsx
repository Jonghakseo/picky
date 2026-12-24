/** Renames a Pickle in its header (`PickyConversationHeaderView.titleContent`): Return and losing the keyboard save, Esc does not. */
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { t } from "@ui/i18n";

export interface TitleEditorProps {
  title: string;
  /** Where the title is, inside the card. */
  frame: { left: number; top: number; width: number; height: number };
  onSave: (title: string) => void;
  onDone: () => void;
}

export function TitleEditor({ title, frame, onSave, onDone }: TitleEditorProps): JSX.Element {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => { field.current?.focus(); field.current?.select(); }, []);
  const finish = (saves: boolean): void => {
    if (done.current) return;
    done.current = true;
    const next = field.current?.value ?? "";
    // The name already shown is sent too: it marks the title as chosen by the user, which stops Pi's automatic names.
    if (saves && next.trim() !== "") onSave(next);
    onDone();
  };
  return (
    <input
      ref={field} class="hud-card-title-field" type="text" defaultValue={title} aria-label={t("hud.header.title.accessibilityLabel")}
      style={{ left: `${frame.left}px`, top: `${frame.top}px`, width: `${frame.width}px`, height: `${frame.height}px` }}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.isComposing || event.keyCode === 229 || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        finish(event.key === "Enter");
      }}
    />
  );
}
