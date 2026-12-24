/**
 * The panel beside the conversation card (Picky/HUD/Artifacts/PickyReportSidePanelController.swift): one of a report, tool calls or
 * the work process, and the pages under it. Pages under the top stay mounted, so Back returns them with their scroll position and
 * unfolded rows; only the report's viewer is drawn on top alone. Where it goes and how wide it is are `sidePanelFrame`.
 */
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { backTitle, goBack, type PanelPage } from "../model/report";
import { panelStyle } from "../pending-tokens";
import { hasCommand, isTyping, keepKeyboard, type BackAction } from "./parts";

export interface SidePanelProps {
  path: readonly PanelPage[];
  onPath(path: PanelPage[]): void;
  onClose(): void;
  children(page: PanelPage, back: BackAction | undefined, isTop: boolean): JSX.Element;
}

export function SidePanel({ path, onPath, onClose, children }: SidePanelProps): JSX.Element {
  const root = useRef<HTMLDivElement>(null);
  /** Where the keyboard was on each page that something was opened from. */
  const left = useRef(new Map<string, HTMLElement>());
  const top = path.at(-1);
  const back: BackAction | undefined = path.length > 1 ? { title: backTitle(path), perform: () => onPath(goBack(path)) } : undefined;

  // The panel takes the keyboard when it opens and gives it back to the control that opened it.
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => { if (document.activeElement === document.body || root.current?.contains(document.activeElement)) before?.focus(); };
  }, []);
  useLayoutEffect(() => {
    const page = root.current?.querySelector<HTMLElement>("[data-page]:not([inert])");
    if (!page || page.contains(document.activeElement)) return;
    const known = top ? left.current.get(top.id) : undefined;
    // The page's own element, not the box around it: its shortcuts are heard there.
    (known?.isConnected && page.contains(known) ? known : (page.firstElementChild as HTMLElement)).focus({ preventScroll: true });
  }, [top?.id]);

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isTyping(event) || event.defaultPrevented) return;
    const key = event.key.toLowerCase();
    if (hasCommand(event) && event.code === "BracketLeft" && back) back.perform();
    // A report's page takes Escape itself while its search or outline is open.
    else if (event.key === "Escape" || (hasCommand(event) && !event.shiftKey && key === "w")) onClose();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div ref={root} class="pn pn-side" style={panelStyle} onKeyDown={onKeyDown} {...keepKeyboard(() => root.current?.querySelector<HTMLElement>("[data-page]:not([inert]) > *"))}>
      {path.map((page, index) => {
        const isTop = index === path.length - 1;
        if (!isTop && page.kind === "report") return null;
        return (
          <div key={page.kind === "report" ? "report" : `${index}:${page.id}`} class="pn-page" data-page={page.kind} inert={!isTop} onFocusCapture={(event) => { left.current.set(page.id, event.target as HTMLElement); }}>
            {children(page, isTop ? back : undefined, isTop)}
          </div>
        );
      })}
    </div>
  );
}
