/** The `...` of a server. `HubEllipsisMenu` has no submenus, and "Available to" is one. */
import { Fragment, type JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubGlyphButton } from "../../components/buttons";
import { classes } from "../../components/environment";
import { movedRow } from "../../model/list-keys";
import { SCOPES, scopeTitle, type McpMenuItem, type McpScope } from "../model/mcp";

const EDGE = 8;
const itemTitle = (item: McpMenuItem): string => ({ viewTools: t("hub.mcp.tools.view"), scope: t("hub.mcp.scope.label"), signOut: t("hub.mcp.signOut"), edit: t("hub.mcp.menu.edit"), remove: t("hub.mcp.menu.remove") })[item];

export interface ServerMenuProps {
  items: readonly McpMenuItem[];
  scope: McpScope;
  isEnabled: boolean;
  onSelect: (item: Exclude<McpMenuItem, "scope">) => void;
  onScope: (scope: McpScope) => void;
}

export function ServerMenu({ items, scope, isEnabled, onSelect, onScope }: ServerMenuProps): JSX.Element {
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  /** The marked row; the submenu's own while it is open. */
  const [active, setActive] = useState<number>();
  const [choice, setChoice] = useState<number>();
  const isOpen = active !== undefined;
  const isSubOpen = choice !== undefined;
  const close = (): void => { setActive(undefined); setChoice(undefined); };
  const openSub = (): void => setChoice(SCOPES.indexOf(scope));

  useLayoutEffect(() => {
    if (!isOpen) return;
    const [node, from] = [list.current!, button.current!.getBoundingClientRect()];
    node.showPopover();
    const { width, height } = node.getBoundingClientRect();
    node.style.left = `${Math.max(EDGE, from.right - width)}px`;
    node.style.top = `${from.bottom + 4 + height + EDGE > innerHeight ? Math.max(EDGE, from.top - 4 - height) : from.bottom + 4}px`;
  }, [isOpen]);
  useLayoutEffect(() => {
    if (!isSubOpen) return;
    const [node, from] = [sub.current!, list.current!.querySelector("[aria-haspopup]")!.getBoundingClientRect()];
    node.showPopover();
    const { width, height } = node.getBoundingClientRect();
    node.style.left = `${from.right + width + EDGE > innerWidth ? Math.max(EDGE, from.left - width) : from.right}px`;
    node.style.top = `${Math.min(from.top - 5, innerHeight - height - EDGE)}px`;
  }, [isSubOpen]);
  useEffect(() => {
    if (!isOpen) return;
    const outside = (event: Event): void => { if (![button, list, sub].some(({ current }) => current?.contains(event.target as Node))) close(); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      removeEventListener("resize", close);
    };
  }, [isOpen]);

  const press = (index: number): void => {
    const item = items[index];
    if (item === "scope") return openSub();
    if (!item) return;
    close();
    onSelect(item);
  };
  const choose = (index: number): void => { close(); onScope(SCOPES[index]!); };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    if (!isOpen) {
      if (event.key !== "ArrowDown") return;
      setActive(0);
    } else if (event.key === "Tab") return close();
    else if (event.key === "Escape") { if (isSubOpen) setChoice(undefined); else close(); }
    else if (event.key === "ArrowLeft") setChoice(undefined);
    else if (event.key === "ArrowRight") { if (items[active] === "scope") openSub(); }
    else if (event.key === "Enter" || event.key === " ") { if (isSubOpen) choose(choice); else press(active); }
    else {
      const rows = isSubOpen ? SCOPES.map((title) => ({ title })) : items.map((title) => ({ title }));
      const moved = movedRow(rows, isSubOpen ? choice : active, event.key);
      if (moved === undefined) return;
      if (isSubOpen) setChoice(moved);
      else setActive(moved);
    }
    event.preventDefault();
    event.stopPropagation();
  };
  const keepFocus = (event: Event): void => event.preventDefault();
  return (
    <span class="hb-ellipsis" onKeyDown={onKeyDown} onFocusOut={close}>
      <HubGlyphButton icon="ellipsis" size={16} label={t("hub.mcp.row.more")} isEnabled={isEnabled} buttonRef={button} onPress={() => (isOpen ? close() : setActive(-1))} />
      {isOpen && (
        <div ref={list} popover="manual" class="hb-menu" role="menu" aria-label={t("hub.mcp.row.more")} onPointerDown={keepFocus}>
          {items.map((item, index) => (
            <Fragment key={item}>
              {item === "remove" && index > 0 && <div class="hb-menu-divider" role="separator" />}
              <div
                class={classes("hb-menu-row", item === "remove" && "hb-menu-destructive", item === "scope" && "hi-menu-parent")} role="menuitem" {...(index === active ? { "data-active": "" } : {})} {...(item === "scope" ? { "aria-haspopup": "menu" as const, "aria-expanded": isSubOpen } : {})}
                onPointerMove={() => { if (index === active) return; setActive(index); if (item === "scope") openSub(); else setChoice(undefined); }} onClick={() => press(index)}
              ><span>{itemTitle(item)}</span>{item === "scope" && <Icon name="chevron.right" size={10} />}</div>
            </Fragment>
          ))}
        </div>
      )}
      {isOpen && isSubOpen && (
        <div ref={sub} popover="manual" class="hb-menu" role="menu" aria-label={t("hub.mcp.scope.label")} onPointerDown={keepFocus}>
          {SCOPES.map((value, index) => <div key={value} class="hb-menu-row" role="menuitemradio" aria-checked={value === scope} {...(index === choice ? { "data-active": "" } : {})} onPointerMove={() => index !== choice && setChoice(index)} onClick={() => choose(index)}><span class="hb-menu-check">{value === scope && <Icon name="checkmark" size={12} />}</span><span>{scopeTitle(value)}</span></div>)}
        </div>
      )}
    </span>
  );
}
