/** The dialog layer of the Hub's window (Components/PickyHubModal.swift). */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { t } from "../../i18n";
import { focusableIn } from "../../use-dialog";
import type { ModalHost, Presented } from "../model/modal-host";
import { px } from "./environment";
import { HubButton, HubGlyphButton, type HubButtonProps } from "./buttons";
import { HubTextField, isComposingKey } from "./fields";
import { DIALOG_WIDTH } from "../constants";

/**
 * A ref for the control the focus starts on. Without one it is the header's close button; else the dialog itself where it has a default
 * button, so that Return is that button's from the start and not another control's; else the dialog's first control.
 */
export const initialFocus = (node: HTMLElement | null): void => node?.setAttribute("data-initial-focus", "");
const closeFocus = (node: HTMLElement | null): void => node?.setAttribute("data-close-focus", "");

const movesLittle = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Return presses the dialog's default button, unless the focused control has its own use for the key: a chosen radio and a check box have none. */
function pressesDefault(target: EventTarget | null): boolean {
  const control = target instanceof HTMLElement ? target.closest("button, a, [role='button']") : null;
  return !control || control.matches("[role='checkbox'], [role='radio'][aria-checked='true']");
}

function Dialog({ presented, isLeaving, host }: { presented: Presented; isLeaving: boolean; host: ModalHost }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = box.current!;
    (root.querySelector<HTMLElement>("[data-initial-focus]") ?? root.querySelector<HTMLElement>("[data-close-focus]") ?? (root.querySelector("[data-default]") ? root : focusableIn(root)[0]) ?? root).focus({ preventScroll: true });
  }, []);
  // With the dialog, not a frame after it: an Esc that follows the click at once is the dialog's too.
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const root = box.current;
      if (!root?.isConnected || isLeaving || isComposingKey(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        host.requestDismiss();
      } else if (event.key === "Tab") {
        const items = focusableIn(root);
        const at = items.indexOf(document.activeElement as HTMLElement);
        const isEdge = event.shiftKey ? at <= 0 : at === items.length - 1 || at < 0;
        if (!isEdge) return;
        event.preventDefault();
        (event.shiftKey ? items.at(-1) : items[0])?.focus();
      } else if (event.key === "Enter" && !event.shiftKey && !event.altKey && pressesDefault(event.target)) {
        const main = root.querySelector<HTMLButtonElement>("[data-default]:not([disabled])");
        if (!main) return;
        event.preventDefault();
        main.click();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isLeaving]);
  return (
    <div class="hb-modal" {...(isLeaving ? { "data-leaving": "", inert: true } : {})}>
      <div class="hb-backdrop" onClick={() => host.requestDismiss()} />
      <div ref={box} class="hb-dialog" role="dialog" aria-modal="true" aria-label={presented.label} tabIndex={-1} style={{ maxWidth: px(presented.width ?? DIALOG_WIDTH.standard) }}>{presented.content()}</div>
    </div>
  );
}

/**
 * Draws the host's dialog above `children`. The page stays inert until the dialog has left; then the focus returns to the
 * control that opened it, also when the dialog had taken another's place.
 */
export function HubModalLayer({ host, children }: { host: ModalHost; children: ComponentChildren }): JSX.Element {
  const current = host.presentation.value;
  /** The dialog on screen. It stays while it leaves, so that the same content is drawn on: made anew, it would lose what was typed. */
  const drawn = useRef<Presented | undefined>(undefined);
  const [left, setLeft] = useState<Presented>();
  const opener = useRef<HTMLElement | undefined>(undefined);
  if (current) {
    if (!drawn.current && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) opener.current = document.activeElement;
    drawn.current = current;
  }
  useEffect(() => {
    const leaving = drawn.current;
    if (current || !leaving) return;
    const timer = setTimeout(() => {
      drawn.current = undefined;
      setLeft(leaving);
    }, movesLittle() ? 0 : hubTokens.motion.modal.duration);
    return () => clearTimeout(timer);
  }, [current]);
  // The page is usable again once this state is drawn.
  useLayoutEffect(() => {
    if (!left || host.presentation.peek()) return;
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    opener.current = undefined;
    host.finished(left.id);
  }, [left]);
  const dialog = drawn.current;
  return (
    <>
      <div class="hb-modal-page" {...(dialog ? { inert: true } : {})}>{children}</div>
      {dialog && <Dialog key={dialog.id} presented={dialog} isLeaving={!current} host={host} />}
    </>
  );
}

export function HubModalHeader({ title, meta, onClose }: { title: string; meta?: string; onClose?: () => void }): JSX.Element {
  return (
    <header class="hb-modal-header">
      <div><h2>{title}</h2>{meta && <p>{meta}</p>}</div>
      {onClose && <HubGlyphButton icon="xmark" size={14} isRound label={t("common.close")} buttonRef={closeFocus} onPress={onClose} />}
    </header>
  );
}

export const HubDialogBody = ({ children }: { children: ComponentChildren }): JSX.Element => <div class="hb-dialog-body">{children}</div>;

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmTitle: string;
  confirmRole?: HubButtonProps["role"];
  cancelTitle?: string;
  isBusy?: boolean;
  /** Between the message and the buttons. */
  children?: ComponentChildren;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Asks before something that cannot be taken back. The focus starts on the button that declines. */
export function HubConfirmDialog({ title, message, confirmTitle, confirmRole = "danger", cancelTitle = t("common.cancel"), isBusy = false, children, onCancel, onConfirm }: ConfirmDialogProps): JSX.Element {
  return (
    <div class="hb-confirm">
      <h2>{title}</h2>
      <p class="hb-selectable">{message}</p>
      {children}
      <footer>
        <HubButton title={cancelTitle} role="secondary" isEnabled={!isBusy} buttonRef={initialFocus} onPress={onCancel} />
        <HubButton title={confirmTitle} role={confirmRole} isBusy={isBusy} onPress={onConfirm} />
      </footer>
    </div>
  );
}

/** Shows a confirmation and closes it with either button. */
export function confirm(host: ModalHost, { width = DIALOG_WIDTH.confirm, onCancel, onConfirm, ...dialog }: Omit<ConfirmDialogProps, "onCancel" | "children"> & { width?: number; onCancel?: () => void }): number {
  const answer = (run: (() => void) | undefined) => (): void => {
    host.dismiss();
    run?.();
  };
  return host.present({ width, label: dialog.title, content: () => <HubConfirmDialog {...dialog} onCancel={answer(onCancel)} onConfirm={answer(onConfirm)} /> });
}

/** One line of text, such as a new name. */
export function HubPromptDialog({ title, message, initial, placeholder, confirmTitle, onCancel, onConfirm }: { title: string; message: string; initial: string; placeholder: string; confirmTitle: string; onCancel: () => void; onConfirm: (text: string) => void }): JSX.Element {
  const [text, setText] = useState(initial);
  return (
    <div class="hb-confirm">
      <h2>{title}</h2>
      <p>{message}</p>
      <HubTextField label={title} value={text} placeholder={placeholder} inputRef={initialFocus} onInput={setText} />
      <footer>
        <HubButton title={t("common.cancel")} role="secondary" onPress={onCancel} />
        <HubButton title={confirmTitle} isDefault onPress={() => onConfirm(text)} />
      </footer>
    </div>
  );
}
