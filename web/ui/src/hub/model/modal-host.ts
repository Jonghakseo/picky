/**
 * The one dialog of the Hub's window (`PickyHubModalHost`). A page calls `present`; the window draws the dialog over everything
 * and makes the page under it inert. Esc and a click outside go through `requestDismiss`, which a dialog shown in another's
 * place can turn into going back. The control that opened the dialog gets the focus back once it is gone.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { ComponentChildren } from "preact";

export interface Presentation {
  width?: number;
  label: string;
  content: () => ComponentChildren;
  /** False keeps the dialog: something in it must finish first. */
  canDismiss?: () => boolean;
  /** Runs at once, also when another dialog takes this one's place. */
  onWillDismiss?: () => void;
  /** Runs after the dialog has left. Not called when another one took its place. */
  onDismiss?: () => void;
  /** Esc and a click outside, instead of closing. */
  onRequestDismiss?: () => void;
}
export type Presented = Presentation & { id: number };

export interface ModalHost {
  presentation: ReadonlySignal<Presented | undefined>;
  /** The id of the dialog on screen afterwards: the one before when that could not be dismissed. */
  present(presentation: Presentation): number;
  /** With an id, only while that dialog is on screen. */
  dismiss(id?: number): void;
  requestDismiss(): void;
  /** The window reports that the dialog's exit has ended. */
  finished(id: number): void;
}

export function createModalHost(): ModalHost {
  const presentation = signal<Presented | undefined>(undefined);
  let leaving: Presented | undefined;
  let nextId = 1;
  const host: ModalHost = {
    presentation,
    present(next) {
      const current = presentation.peek();
      if (current) {
        if (current.canDismiss?.() === false) return current.id;
        current.onWillDismiss?.();
      }
      leaving = undefined;
      presentation.value = { ...next, id: nextId };
      return nextId++;
    },
    dismiss(id) {
      const current = presentation.peek();
      if (!current || (id !== undefined && current.id !== id) || current.canDismiss?.() === false) return;
      leaving = current;
      presentation.value = undefined;
      current.onWillDismiss?.();
    },
    requestDismiss() {
      const current = presentation.peek();
      if (current?.onRequestDismiss) current.onRequestDismiss();
      else host.dismiss();
    },
    finished(id) {
      if (leaving?.id !== id || presentation.peek()) return;
      const { onDismiss } = leaving;
      leaving = undefined;
      onDismiss?.();
    },
  };
  return host;
}
