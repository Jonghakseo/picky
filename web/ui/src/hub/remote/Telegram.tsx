/** Telegram on the Remote access page (`PickyHubRemoteMessengerSection`): the bot, its owner, and what it tells. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { HubCaption, HubNotice, HubSettingsCard, HubSettingsRow, HubSettingsRowContent } from "../components/cards";
import { useHub } from "../components/environment";
import { HubTextField } from "../components/fields";
import { HubMenuPicker } from "../components/menus";
import { confirm, HubConfirmDialog } from "../components/modal";
import { HubInlineStatus, HubSubsectionTitle } from "../components/states";
import { HubSwitch } from "../components/toggles";
import { DIALOG_WIDTH, MENU_WIDTH } from "../constants";
import { RowMessage } from "./Entrance";
import { approvalLine, botHandle, handle, offersNotificationChannel, telegramLine } from "./model";
import { Countdown, QrImage } from "./PairingSheet";
import type { ConfirmationKind, RemoteActions, RemoteData, RemoteSettings, TelegramState } from "./types";

type Actions = RemoteActions["telegram"];

function TokenRow({ hasToken, actions }: { hasToken: boolean; actions: Actions }): JSX.Element {
  const { modals } = useHub();
  const [draft, setDraft] = useState("");
  const [isEditing, setEditing] = useState(false);
  const [error, setError] = useState<string>();
  const start = (editing: boolean): void => {
    setDraft("");
    setError(undefined);
    setEditing(editing);
  };
  const save = async (): Promise<void> => {
    const token = draft.trim();
    if (token === "") return;
    const outcome = await actions.saveToken(token);
    if (outcome !== "saved") return setError(outcome === "invalid" ? t("settings.remote.telegram.token.invalid") : t("settings.remote.telegram.token.saveFailed"));
    // The field never keeps what the key store has.
    start(false);
  };
  const remove = (): void => void confirm(modals, { title: t("settings.remote.telegram.token.remove.title"), message: t("settings.remote.telegram.token.remove.message"), confirmTitle: t("settings.remote.telegram.token.remove"), onConfirm: actions.removeToken });
  const isShown = hasToken && !isEditing;
  return (
    <>
      <HubSettingsRow title={t("settings.remote.telegram.token")} detail={t("settings.remote.telegram.token.detail")} hasField={!isShown}>
        {isShown ? (
          <>
            <span class="hr-token-saved"><Icon name="checkmark.seal" size={15} />{t("settings.remote.telegram.token.saved")}</span>
            <HubButton title={t("settings.remote.telegram.token.replace")} role="secondary" onPress={() => start(true)} />
            <HubButton title={t("settings.remote.telegram.token.remove")} role="secondary" onPress={remove} />
          </>
        ) : (
          <>
            <HubTextField isSecret label={t("settings.remote.telegram.token")} placeholder={t("settings.remote.telegram.token.placeholder")} value={draft} isInvalid={error !== undefined} onInput={(text) => { setDraft(text); setError(undefined); }} onSubmit={() => void save()} />
            <HubButton title={t("settings.remote.telegram.token.save")} isEnabled={draft.trim() !== ""} onPress={() => void save()} />
            {isEditing && <HubButton title={t("common.cancel")} role="secondary" onPress={() => start(false)} />}
          </>
        )}
      </HubSettingsRow>
      {error && <RowMessage tone="error" text={error} />}
    </>
  );
}

/** The first way to connect an account: a link that works once. Whoever opens it owns the bot, and the row says so. */
function OwnerLink({ telegram, isConnected, actions }: { telegram: TelegramState; isConnected: boolean; actions: Actions }): JSX.Element {
  const { ownerLink: link, linkUnavailable } = telegram;
  return (
    <>
      <HubSettingsRow title={t("settings.remote.telegram.link")} detail={t("settings.remote.telegram.link.detail")}><HubButton title={link ? t("settings.remote.telegram.link.renew") : t("settings.remote.telegram.link.create")} role={link ? "secondary" : "primary"} isBusy={telegram.isRequestingLink} isEnabled={isConnected} onPress={actions.requestLink} /></HubSettingsRow>
      {link ? (
        <HubSettingsRowContent>
          <div class="hr-code">
            <QrImage text={link.url} label={t("settings.remote.telegram.link.qr.accessibility")} />
            <div><p class="hr-compare">{t("settings.remote.telegram.link.steps")}</p><Countdown until={link.expiresAt} /><HubInlineStatus tone="warning" message={t("settings.remote.telegram.link.warning")} /><HubButton title={t("settings.remote.telegram.link.openHere")} role="secondary" onPress={actions.openLink} /></div>
          </div>
        </HubSettingsRowContent>
      ) : linkUnavailable && <RowMessage tone="warning" text={linkUnavailable === "hasOwner" ? t("settings.remote.telegram.link.unavailable.hasOwner") : t("settings.remote.telegram.link.unavailable.notConnected")} />}
    </>
  );
}

/** The second way: the code the bot sent to the user's own Telegram, or the whole message with it. */
function CodeRow({ telegram, actions }: { telegram: TelegramState; actions: Actions }): JSX.Element {
  const [code, setCode] = useState("");
  const { status, isApproving, approval } = telegram;
  const approve = async (): Promise<void> => { if (!isApproving && code.trim() !== "" && await actions.approve(code)) setCode(""); };
  const waiting = status?.candidates ?? [];
  const result = approval && approvalLine(approval);
  return (
    <>
      <HubSettingsRow title={t("settings.remote.telegram.pair")} detail={t("settings.remote.telegram.pair.detail", botHandle(status?.account))} hasField>
        <HubTextField isMonospaced label={t("settings.remote.telegram.pair")} placeholder={t("settings.remote.telegram.pair.placeholder")} value={code} isInvalid={approval !== undefined && approval !== "approved"} onInput={(text) => { setCode(text); if (approval) actions.dismissApproval(); }} onSubmit={() => void approve()} />
        <HubButton title={t("settings.remote.telegram.pair.approve")} role="secondary" isBusy={isApproving} isEnabled={code.trim() !== ""} onPress={() => void approve()} />
      </HubSettingsRow>
      {waiting.length > 0 && <RowMessage tone="neutral" text={t("settings.remote.telegram.pair.candidates", waiting.map(handle).join(", "))} />}
      {result && <RowMessage tone={result.tone} text={result.text} />}
    </>
  );
}

const CONFIRMATION: Record<ConfirmationKind, { titleKey: string; messageKey: string; actionKey: string }> = {
  turnOn: { titleKey: "settings.remote.telegram.confirm.title", messageKey: "settings.remote.telegram.confirm.message", actionKey: "settings.remote.telegram.confirm.action" },
  replaceBot: { titleKey: "settings.remote.telegram.replaceBot.title", messageKey: "settings.remote.telegram.replaceBot.message", actionKey: "settings.remote.telegram.replaceBot.action" },
  replaceBotAndTurnOn: { titleKey: "settings.remote.telegram.replaceBotAndTurnOn.title", messageKey: "settings.remote.telegram.replaceBotAndTurnOn.message", actionKey: "settings.remote.telegram.replaceBotAndTurnOn.action" },
};

/**
 * The question `picky telegram-connect` waits on (`PickyHubTelegramConfirmationPresenter`). It comes from a command, not from a
 * click, so another dialog may be open: that one is never closed for it. True while it waits.
 */
function useConfirmation(request: TelegramState["confirmation"], actions: Actions): boolean {
  const { modals } = useHub();
  const open = modals.presentation.value;
  const shown = useRef<{ dialog: number; request: number; kind: ConfirmationKind } | undefined>(undefined);
  const answer = useRef(actions.answerConfirmation);
  answer.current = actions.answerConfirmation;
  const isShown = shown.current !== undefined && open?.id === shown.current.dialog;
  useEffect(() => {
    if (!request) {
      if (shown.current) modals.dismiss(shown.current.dialog);
      shown.current = undefined;
      return;
    }
    // A newer command that asks the same takes over the dialog; other words need another one.
    if (isShown && shown.current!.kind === request.kind) {
      shown.current!.request = request.id;
      return;
    }
    if (open && !isShown) return;
    // Already answered here; the request goes away a moment later.
    if (shown.current?.request === request.id && !isShown) return;
    const { titleKey, messageKey, actionKey } = CONFIRMATION[request.kind];
    const reply = (isConfirmed: boolean) => (): void => {
      answer.current(shown.current?.request ?? request.id, isConfirmed);
      modals.dismiss();
    };
    const dialog = modals.present({
      width: DIALOG_WIDTH.telegram, label: t(titleKey), onRequestDismiss: reply(false),
      content: () => <HubConfirmDialog title={t(titleKey)} message={t(messageKey)} confirmTitle={t(actionKey)} confirmRole="primary" onCancel={reply(false)} onConfirm={reply(true)} />,
    });
    shown.current = { dialog, request: request.id, kind: request.kind };
  }, [request?.id, request?.kind, open?.id]);
  return request !== undefined && open !== undefined && !isShown && shown.current?.request !== request.id;
}

export function TelegramSection({ settings, data, actions, onChange }: { settings: RemoteSettings; data: RemoteData; actions: RemoteActions; onChange: (field: string, value: string | boolean, part?: "telegram") => void }): JSX.Element {
  const { modals } = useHub();
  const { telegram } = data;
  const { enabled, notifyPickles, notifyWhileMacInUse } = settings.telegram;
  const run = actions.telegram;
  const line = telegramLine(enabled, telegram, data.gateway);
  const isWaiting = useConfirmation(telegram.confirmation, run);
  const set = (field: string) => (value: boolean): void => onChange(field, value, "telegram");
  // Turning it on gives a Telegram account this computer, so it is asked every time.
  const toggle = (isOn: boolean): void => {
    if (!isOn) return set("enabled")(false);
    confirm(modals, { width: DIALOG_WIDTH.telegram, title: t("settings.remote.telegram.confirm.title"), message: t("settings.remote.telegram.confirm.message"), confirmTitle: t("settings.remote.telegram.confirm.action"), confirmRole: "primary", onConfirm: () => set("enabled")(true) });
  };
  const owner = enabled ? telegram.status?.owner : undefined;
  const disconnect = (name: string): void => void confirm(modals, { title: t("settings.remote.telegram.owner.disconnect.title", name), message: t("settings.remote.telegram.owner.disconnect.message"), confirmTitle: t("settings.remote.telegram.owner.disconnect"), onConfirm: run.disconnectOwner });
  return (
    <div>
      <HubSubsectionTitle title={t("settings.remote.messenger")} />
      <div class="hs-section">
        <HubSettingsCard>
          <HubSettingsRow title={t("settings.remote.telegram")} detail={t("settings.remote.telegram.detail")}><HubSwitch label={t("settings.remote.telegram")} isOn={enabled} onChange={toggle} /></HubSettingsRow>
          <TokenRow hasToken={telegram.hasToken} actions={run} />
          <HubSettingsRowContent class="hr-tight">
            <HubInlineStatus tone={line.tone} message={line.text} {...(line.canRestart ? { action: { title: t("settings.remote.status.retry"), onPress: actions.restartGateway } } : {})} />
            {isWaiting && <HubInlineStatus tone="neutral" message={t("settings.remote.telegram.confirm.waiting")} />}
            {line.suggestsPicky && <HubCaption text={t("settings.remote.telegram.askPicky")} tone="tertiary" />}
          </HubSettingsRowContent>
          {owner && <HubSettingsRow title={t("settings.remote.telegram.owner")} detail={t("settings.remote.telegram.owner.detail", handle(owner))}><HubButton title={t("settings.remote.telegram.owner.disconnect")} role="secondary" isEnabled={data.isHubConnected} onPress={() => disconnect(handle(owner))} /></HubSettingsRow>}
          {!owner && line.acceptsOwner && <><OwnerLink telegram={telegram} isConnected={data.isHubConnected} actions={run} /><CodeRow telegram={telegram} actions={run} /></>}
          <HubSettingsRow title={t("settings.remote.telegram.notifyPickles")} detail={t("settings.remote.telegram.notifyPickles.detail")}><HubSwitch label={t("settings.remote.telegram.notifyPickles")} isOn={notifyPickles} onChange={set("notifyPickles")} /></HubSettingsRow>
          <HubSettingsRow title={t("settings.remote.telegram.notifyWhileMacInUse")} detail={t("settings.remote.telegram.notifyWhileMacInUse.detail")}><HubSwitch label={t("settings.remote.telegram.notifyWhileMacInUse")} isOn={notifyWhileMacInUse} isEnabled={notifyPickles} onChange={set("notifyWhileMacInUse")} /></HubSettingsRow>
          {offersNotificationChannel(settings) && <HubSettingsRow title={t("settings.remote.notificationChannel")} detail={t("settings.remote.notificationChannel.detail")}><HubMenuPicker label={t("settings.remote.notificationChannel")} width={MENU_WIDTH.standard + 8} value={settings.notificationChannel} options={[{ value: "both", title: t("settings.remote.notificationChannel.both") }, { value: "web", title: t("settings.remote.notificationChannel.web") }, { value: "telegram", title: t("settings.remote.notificationChannel.telegram") }]} onChange={(channel) => onChange("notificationChannel", channel)} /></HubSettingsRow>}
        </HubSettingsCard>
        <HubNotice text={t("settings.remote.messenger.notice")} />
      </div>
    </div>
  );
}
