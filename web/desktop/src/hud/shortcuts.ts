/** The keys of the HUD page while it has the keyboard. */
import { useLayoutEffect, useRef } from "preact/hooks";
import { openAfterCycle, openAfterNumber } from "../dock/interaction";
import { projectDock, shortcutSessionIds, type DockLayout } from "../dock/layout";
import { hudTokens } from "../tokens";

export interface Shortcuts {
  openId: string | undefined;
  layout: DockLayout;
  ids: string[];
  disabled: boolean;
  running: boolean;
  onNumbers: (shown: boolean) => void;
  onOpen: (sessionId: string | undefined) => void;
  onArm: (sessionId: string) => void;
  onStop: (sessionId: string) => void;
}

const EDITABLE = "input, textarea, select, [contenteditable]";
const HINT_DELAY_MS = hudTokens.commandShortcutHint.revealDelay;

/** Ctrl stands for the Mac's Command (PickyHUDKeyboardShortcutPolicy.swift). A browser keeps some of these for itself. */
export function useShortcuts(input: Shortcuts): void {
  const latest = useRef(input);
  latest.current = input;
  useLayoutEffect(() => {
    let hint: ReturnType<typeof setTimeout> | undefined;
    const cancelHint = (): void => { clearTimeout(hint); hint = undefined; };
    const down = (event: KeyboardEvent): void => {
      const { openId, layout, ids, disabled, running, onNumbers, onOpen, onArm, onStop } = latest.current;
      if (event.key === "Control" && !event.repeat) {
        hint ??= setTimeout(() => onNumbers(true), HINT_DELAY_MS);
        return;
      }
      cancelHint();
      if (disabled || event.defaultPrevented || event.isComposing) return;
      const editing = event.target instanceof Element && event.target.closest(EDITABLE);
      if (event.key === "Escape") {
        if (openId === undefined || (event.target as Element).closest?.("[role=dialog], [role=menu]")) return;
        if (running) onStop(openId);
        // The composer keeps the card: Esc there only ever stops the run.
        else if (!editing) onOpen(undefined);
        else return;
        event.preventDefault();
        return;
      }
      if (event.key === "Enter" && !editing && document.activeElement === document.body && openId !== undefined) {
        event.preventDefault();
        document.querySelector<HTMLElement>(".composer-editor")?.focus();
        return;
      }
      if (!event.ctrlKey || event.altKey || event.metaKey) return;
      const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
      const projection = projectDock(layout, ids);
      if (digit && !event.shiftKey) onOpen(openAfterNumber(openId, shortcutSessionIds(projection), Number(digit)));
      else if (event.shiftKey && (event.code === "BracketLeft" || event.code === "BracketRight")) onOpen(openAfterCycle(openId, cycleOrder(layout, ids), event.code === "BracketRight" ? 1 : -1));
      else if (event.code === "KeyW" && !event.shiftKey && openId !== undefined) onOpen(undefined);
      else if (event.code === "KeyK" && !event.shiftKey && openId !== undefined) onArm(openId);
      else return;
      event.preventDefault();
    };
    const up = (event: KeyboardEvent): void => { if (event.key === "Control") release(); };
    const release = (): void => { cancelHint(); latest.current.onNumbers(false); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      cancelHint();
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, []);
}

/** Dock order with the members of folded groups (`PickyDockProjector.cycleSessionIDs`). */
export function cycleOrder(layout: DockLayout, activeIds: readonly string[]): string[] {
  const open = { entries: layout.entries.map((entry) => (entry.kind === "group" ? { ...entry, group: { ...entry.group, isCollapsed: false } } : entry)) };
  return [...new Set(shortcutSessionIds(projectDock(open, activeIds)))];
}
