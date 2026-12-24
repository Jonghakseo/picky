/** The Hub's rail (`PickyHubSidebarView`): the wordmark, the pages, and the controls of the whole app. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { ThemeImage } from "../../desktop/theme";
import { Icon, isSymbolName, type SymbolName } from "../../icon/Icon";
import { Mark } from "../../icon/Mark";
import { t } from "../../i18n";
import { HubCheckbox } from "../components/toggles";
import { HubButton, Spinner } from "../components/buttons";
import { useHub } from "../components/environment";
import { HubPopover } from "../components/popover";
import { dockRow, isDockVisible, showsDisplayPicker, type DockVisibility } from "../model/dock-control";
import type { HubNavigator } from "../model/navigator";
import { PAGE_ICON, PAGE_TITLE_KEY, SIDEBAR_PAGES, type HubPageId } from "../model/pages";
import { isDestructive, quitChoices, quitDialogBodyKey, quitDialogTitleKey, QUIT_TITLE_KEY, type QuitChoice, type QuitState } from "../model/quit";
import { updateSidebarRow, type UpdateState } from "../model/update-status";
import { DIALOG_WIDTH } from "../constants";

/** Something new on a page, with its sentence for a screen reader (`{ count: 2, label: "2 new items" }`), or a lock. */
export type NavBadge = { count: number; label: string } | { isLocked: true };

export interface HubSidebarProps {
  navigator: HubNavigator;
  badges?: Partial<Record<HubPageId, NavBadge>>;
  /** Absent in a build without an updater: no row. */
  update?: UpdateState;
  dock: { displays: readonly { id: string; name: string }[]; visibility: DockVisibility; /** The display the Hub was opened from. */ hubDisplay?: string };
  quit: QuitState & { isBusy: boolean };
  appearance: "light" | "dark";
  /** "Picky 1.0 (1)". */
  version?: string;
  /** A theme's own wordmark. */
  logo?: ThemeImage & { url?: string };
  actions: {
    runUpdate(): void;
    setDockVisible(display: string, visible: boolean): void;
    sendFeedback(): void;
    setAppearance(appearance: "light" | "dark"): void;
    quit(choice: QuitChoice): void;
  };
}

function Wordmark({ logo }: { logo: HubSidebarProps["logo"] }): JSX.Element {
  if (logo?.symbol && isSymbolName(logo.symbol)) return <Icon name={logo.symbol} size={32} class="hb-logo-tinted" />;
  if (!logo?.url) return <Mark name="PickyHubBrandLogo" size={34} />;
  const image = `url(${JSON.stringify(logo.url)})`;
  return logo.rendering === "original" ? <img src={logo.url} alt="" draggable={false} /> : <span class="hb-logo-mask" style={{ maskImage: image }} />;
}

function NavRow({ page, isSelected, badge, onSelect }: { page: HubPageId; isSelected: boolean; badge: NavBadge | undefined; onSelect: () => void }): JSX.Element {
  const title = t(PAGE_TITLE_KEY[page]);
  const news = badge && ("isLocked" in badge ? t("settings.remote.lock.navBadge") : badge.count > 0 ? badge.label : undefined);
  return (
    <button type="button" class="hb-nav-row hb-focus" id={`hub-nav-${page}`} aria-current={isSelected ? "page" : undefined} aria-label={news ? `${title}, ${news}` : title} title={title} onClick={onSelect}>
      <span class="hb-nav-icon"><Icon name={PAGE_ICON[page]} size={18} /></span>
      <span class="hb-nav-title">{title}</span>
      {news && badge && ("isLocked" in badge ? <Icon name="lock.fill" size={13} class="hb-nav-lock" /> : <span class="hb-nav-count">{badge.count}</span>)}
    </button>
  );
}

function FooterRow({ icon, title, tone = "secondary", id, isBusy = false, isEnabled = true, isOpen, buttonRef, onPress }: { icon: SymbolName; title: string; tone?: string; id: string; isBusy?: boolean; isEnabled?: boolean; isOpen?: boolean; buttonRef?: preact.Ref<HTMLButtonElement>; onPress: () => void }): JSX.Element {
  return (
    <button ref={buttonRef} type="button" class={`hb-footer-row hb-focus hb-tone-${tone}`} id={id} disabled={!isEnabled} aria-busy={isBusy || undefined} {...(isOpen === undefined ? {} : { "aria-haspopup": "dialog", "aria-expanded": isOpen })} onClick={onPress}>
      <span class="hb-footer-icon">{isBusy ? <Spinner size={12} /> : <Icon name={icon} size={14} />}</span>
      <span>{title}</span>
    </button>
  );
}

function DockRow({ dock, onSet }: { dock: HubSidebarProps["dock"]; onSet: HubSidebarProps["actions"]["setDockVisible"] }): JSX.Element {
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const { displays, visibility, hubDisplay } = dock;
  const target = hubDisplay ?? displays[0]?.id;
  const hasPicker = showsDisplayPicker(displays);
  // Unplugging all but one display takes the list away.
  useEffect(() => { if (!hasPicker) setOpen(false); }, [hasPicker]);
  const { titleKey, icon } = dockRow(displays, visibility, target);
  const press = (): void => {
    if (hasPicker) setOpen(!isOpen);
    else if (target !== undefined) onSet(target, !isDockVisible(visibility, target));
  };
  return (
    <>
      <FooterRow id="hub-dock" icon={icon} title={t(titleKey)} buttonRef={button} {...(hasPicker ? { isOpen } : {})} onPress={press} />
      {isOpen && hasPicker && (
        <HubPopover anchor={button} label={t("hub.dock.control")} onClose={() => setOpen(false)}>
          <div class="hb-dock-picker">
            <h2>{t("hub.dock.control")}</h2>
            {displays.map(({ id, name }, index) => (
              <HubCheckbox key={id} label={id === hubDisplay ? `${index + 1}. ${name} ${t("hub.dock.hubDisplay")}` : `${index + 1}. ${name}`} isOn={isDockVisible(visibility, id)} onChange={(visible) => onSet(id, visible)}>
                <span>{index + 1}. {name}{id === hubDisplay && <em> {t("hub.dock.hubDisplay")}</em>}</span>
              </HubCheckbox>
            ))}
          </div>
        </HubPopover>
      )}
    </>
  );
}

function QuitDialog({ state, onChoose, onCancel }: { state: QuitState; onChoose: (choice: QuitChoice) => void; onCancel: () => void }): JSX.Element {
  return (
    <div class="hb-confirm">
      <h2>{t(quitDialogTitleKey(state))}</h2>
      <p>{t(quitDialogBodyKey(state))}</p>
      <footer>
        <HubButton title={t("common.cancel")} role="secondary" buttonRef={(node) => node?.setAttribute("data-initial-focus", "")} onPress={onCancel} />
        {quitChoices(state).map((choice) => <HubButton key={choice} title={t(QUIT_TITLE_KEY[choice])} role={isDestructive(choice) ? "danger" : "primary"} onPress={() => onChoose(choice)} />)}
      </footer>
    </div>
  );
}

export function HubSidebar({ navigator, badges = {}, update, dock, quit, appearance, version, logo, actions }: HubSidebarProps): JSX.Element {
  const { modals } = useHub();
  const { page: selected } = navigator.state.value;
  const row = update && updateSidebarRow(update);
  const askQuit = (): void => {
    modals.present({
      width: DIALOG_WIDTH.confirm, label: t(quitDialogTitleKey(quit)), content: () => (
        <QuitDialog state={quit} onCancel={() => modals.dismiss()} onChoose={(choice) => {
          modals.dismiss();
          actions.quit(choice);
        }} />
      ),
    });
  };
  return (
    <aside class="hb-sidebar">
      <button type="button" class="hb-logo hb-focus" id="hub-nav-dashboard" aria-current={selected === "dashboard" ? "page" : undefined} aria-label={t("hub.brand.accessibilityLabel")} title={t("hub.brand.help")} onClick={() => navigator.send({ type: "select", page: "dashboard" })}><Wordmark logo={logo} /></button>
      <nav class="hb-nav" aria-label={t("hub.nav.accessibilityLabel")}>
        {SIDEBAR_PAGES.map((page) => <NavRow key={page} page={page} isSelected={page === selected} badge={badges[page]} onSelect={() => navigator.send({ type: "select", page })} />)}
      </nav>
      <footer class="hb-sidebar-footer">
        {row && <FooterRow id="hub-check-updates" icon={row.icon} title={t(row.titleKey)} tone={row.tone === "neutral" || row.tone === "progress" ? "secondary" : row.tone} isBusy={row.isBusy} isEnabled={row.isEnabled} onPress={actions.runUpdate} />}
        <DockRow dock={dock} onSet={actions.setDockVisible} />
        <FooterRow id="hub-feedback" icon="ant.fill" title={t("footer.feedback.accessibilityLabel")} onPress={actions.sendFeedback} />
        <div class="hb-footer-last">
          <FooterRow id="hub-quit" icon={quit.requiresRestart ? "arrow.clockwise" : "power"} title={t(quit.requiresRestart ? "common.restart" : "common.quit")} tone={quit.requiresRestart ? "warning" : "quit"} isBusy={quit.isBusy} isEnabled={!quit.isBusy} onPress={askQuit} />
          <span class="hb-appearance">
            {(["light", "dark"] as const).map((mode) => (
              <button key={mode} type="button" class="hb-appearance-button hb-focus" id={`hub-appearance-${mode}`} aria-pressed={mode === appearance} aria-label={t(mode === "light" ? "hub.appearance.light" : "hub.appearance.dark")} title={t(mode === "light" ? "hub.appearance.light" : "hub.appearance.dark")} onClick={() => mode !== appearance && actions.setAppearance(mode)}>
                <Icon name={mode === "light" ? "sun.max.fill" : "moon.fill"} size={14} />
              </button>
            ))}
          </span>
        </div>
        {version && <p class="hb-version hb-selectable">{version}</p>}
      </footer>
    </aside>
  );
}
