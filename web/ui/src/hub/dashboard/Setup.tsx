/** What is missing before Picky can work (`prerequisitesCard`, `CompanionPanelPrerequisitesView`). */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { useWrapMark } from "../calendar/view/use-fits";
import { LoginItemChecklistRow } from "../settings/view/GeneralSection";

export type SetupPermission = "microphone" | "accessibility" | "screenRecording" | "screenContent";
export interface LoginItem {
  isOn: boolean;
  needsApproval: boolean;
  error?: string;
  /** A new install: the user has not seen the switch yet. */
  isFirstRun: boolean;
}
export interface SetupState {
  /** The permissions this system asks for, in their order. Without any there is nothing to grant. */
  permissions: readonly { id: SetupPermission; isGranted: boolean }[];
  /** The models were listed, and no account can run one. */
  hasNoUsableModel: boolean;
  /** The `picky` command belongs to another copy of the app. */
  isCommandStale: boolean;
  loginItem?: LoginItem;
}
export interface SetupActions {
  grant(permission: SetupPermission): void;
  /** Shows the app in the file manager, to be dragged into the system's list. */
  findApp(): void;
  connectAccount(): void;
  reinstallCommand(): void;
  setLoginItem(isOn: boolean): void;
  openLoginItems(): void;
  /** The first choice about the login item was on screen and is left. */
  loginItemSeen(): void;
}

export const isGranted = ({ permissions }: SetupState): boolean => permissions.every((permission) => permission.isGranted);
export const needsSetup = (setup: SetupState): boolean => !isGranted(setup) || setup.hasNoUsableModel || setup.isCommandStale;

const PERMISSION: Record<SetupPermission, { icon: SymbolName; titleKey: string }> = {
  microphone: { icon: "mic", titleKey: "prereq.microphone.title" },
  accessibility: { icon: "hand.raised", titleKey: "permission.accessibility.title.macOS27" },
  screenRecording: { icon: "rectangle.dashed.badge.record", titleKey: "permission.screenRecording.title.macOS15" },
  screenContent: { icon: "eye", titleKey: "prereq.screenContent.title" },
};

/** The catalog writes the command's name as Markdown code. */
const withCode = (text: string): ComponentChildren => text.split("`").map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part));

function PermissionRow({ id, isGranted: granted, actions }: { id: SetupPermission; isGranted: boolean; actions: SetupActions }): JSX.Element {
  const { icon, titleKey } = PERMISSION[id];
  const title = t(titleKey);
  return (
    <div class="hd-setup-row" data-granted={granted || undefined}>
      <Icon name={icon} size={14} />
      <div><strong>{title}</strong>{id === "screenRecording" && <span class="hb-selectable">{t(granted ? "prereq.screenRecording.detail.granted" : "prereq.screenRecording.detail.missing")}</span>}</div>
      {granted ? <span class="hd-granted">{t("common.granted")}</span> : <button type="button" class="hd-capsule hb-focus" aria-label={`${t("common.grant")}, ${title}`} onClick={() => actions.grant(id)}>{t("common.grant")}</button>}
      {!granted && id === "accessibility" && <button type="button" class="hd-capsule hd-capsule-quiet hb-focus" onClick={actions.findApp}>{t("common.findApp")}</button>}
    </div>
  );
}

export function SetupCard({ setup, actions }: { setup: SetupState; actions: SetupActions }): JSX.Element {
  const stale = useWrapMark<HTMLDivElement>();
  const { loginItem } = setup;
  return (
    <section class="hb-card hd-setup">
      {setup.isCommandStale && (
        <div ref={stale} class="hb-card hd-stale">
          <Icon name="exclamationmark.triangle.fill" size={14} />
          <div class="hb-selectable"><strong>{withCode(t("status.shellCommand.stale.title"))}</strong><p>{t("status.shellCommand.stale.subtitle")}</p></div>
          <HubButton title={t("status.shellCommand.stale.reinstall")} role="secondary" onPress={actions.reinstallCommand} />
        </div>
      )}
      {setup.hasNoUsableModel && (
        <div class="hd-setup-row">
          <Icon name="person.crop.circle.badge.exclamationmark" size={14} />
          <div><strong>{t("prereq.aiAccount.title")}</strong><span class="hb-selectable">{t("prereq.aiAccount.detail.missing")}</span></div>
          <button type="button" class="hd-capsule hb-focus" aria-label={t("hud.error.connectAccount.accessibilityLabel")} onClick={actions.connectAccount}>{t("hud.error.connectAccount")}</button>
        </div>
      )}
      {!isGranted(setup) && (
        <>
          <div class="hd-setup-copy hb-selectable"><p>{t("prereq.copy.runsLocally")}</p><p>{t("prereq.copy.contextHandoff")}</p><p>{t("prereq.copy.noAccount")}</p></div>
          <div class="hd-permissions">{setup.permissions.map((permission) => <PermissionRow key={permission.id} {...permission} actions={actions} />)}</div>
          {loginItem && <LoginItemChecklistRow state={loginItem} onChange={actions.setLoginItem} onOpenSettings={actions.openLoginItems} />}
        </>
      )}
    </section>
  );
}

/**
 * Everything is granted on a new install, so no checklist shows the login switch: once, a card of its own does. It stays while the
 * dashboard is open, also after the switch was used.
 */
export function FirstRunLoginCard({ loginItem, isActive, actions }: { loginItem: LoginItem; isActive: boolean; actions: SetupActions }): JSX.Element | null {
  const [isShown, setShown] = useState(false);
  const seen = useRef(actions.loginItemSeen);
  seen.current = actions.loginItemSeen;
  useEffect(() => { if (isActive && loginItem.isFirstRun) setShown(true); }, [isActive, loginItem.isFirstRun]);
  useEffect(() => {
    if (!isShown || isActive) return;
    setShown(false);
    seen.current();
  }, [isShown, isActive]);
  return isShown || (isActive && loginItem.isFirstRun) ? <section class="hb-card hd-setup"><LoginItemChecklistRow state={loginItem} onChange={actions.setLoginItem} onOpenSettings={actions.openLoginItems} /></section> : null;
}
