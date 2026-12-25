/**
 * Adds an OTP to a login (`PickyHubVaultOtpDialog`): handed to an agent, or read from a picture, the clipboard, the screen or a
 * typed key. The page is told whom the key is for and how its codes are made.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubButton, HubTextLink } from "../components/buttons";
import { HubDropArea } from "../components/drop";
import { HubSegments } from "../components/toggles";
import { HubTextField } from "../components/fields";
import { HubModalHeader } from "../components/modal";
import { HubInlineStatus } from "../components/states";
import { SummaryBox, SummaryRow, VaultField } from "./parts";
import type { FailureCode, OtpHelper, OtpKey, OtpRead, VaultActions, VaultItem } from "./types";
import { failureText, otpIssueText, secondsLeft } from "./words";

/** A code that is there but not told to the page, how long it holds, and Copy: the shell copies the code of that moment. */
export function CodeRow({ label, period, onCopy }: { label: string; period: number; onCopy: () => void }): JSX.Element {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    // On whole seconds, where every period begins.
    const timer = setTimeout(() => setNow(Date.now()), 1_000 - (Date.now() % 1_000));
    return () => clearTimeout(timer);
  }, [now]);
  return <SummaryRow label={label} value={"\u2022\u2022\u2022 \u2022\u2022\u2022"}><span class="vt-seconds"><Icon name="timer" size={12} />{t("vault.otp.seconds", secondsLeft(period, now))}</span><HubTextLink title={t("vault.detail.otp.copy")} onPress={onCopy} /></SummaryRow>;
}

const Caution = (): JSX.Element => <div class="vt-caution"><Icon name="exclamationmark.circle" size={14} class="hb-tone-warning" /><p>{t("vault.otp.caution")}</p></div>;

function HandOver({ item, otp }: { item: VaultItem; otp: VaultActions["otp"] }): JSX.Element {
  const [state, setState] = useState<OtpHelper | "idle" | "sending" | "failed">("idle");
  const isPickle = item.subject === "pickle";
  const send = async (): Promise<void> => {
    setState("sending");
    setState((await otp.handOver!(item.id)) ?? "failed");
  };
  return (
    <div class="vt-hand-over">
      <h3><Icon name="sparkles" size={16} class="hb-tone-action" />{isPickle ? t("vault.otp.delegate.title.pickle") : t("vault.otp.delegate.title.main")}</h3>
      {typeof state === "object" ? (
        <>
          <p class="vt-body">{state.kind === "main" ? t("vault.otp.delegate.sent") : t("vault.otp.delegate.sent.pickle")}</p>
          <p class="vt-hint">{t("vault.otp.delegate.sent.hint")}</p>
          <HubButton title={state.kind === "main" ? t("vault.otp.delegate.openConversation") : t("vault.otp.delegate.openPickle")} onPress={() => otp.openHelper(state)} />
        </>
      ) : (
        <>
          <p class="vt-body">{t("vault.otp.delegate.body")}</p>
          <p class="vt-hint">{item.enabled ? t("vault.otp.delegate.caution") : t("vault.otp.delegate.off")}</p>
          {state === "failed" && <HubInlineStatus tone="error" message={t("vault.otp.delegate.failed")} />}
          <HubButton title={isPickle ? t("vault.otp.delegate.action.pickle") : t("vault.otp.delegate.action.main")} isBusy={state === "sending"} isEnabled={item.enabled} onPress={() => void send()} />
        </>
      )}
    </div>
  );
}

export function OtpDialog({ item, otp, onClose, onBack }: { item: VaultItem; otp: VaultActions["otp"]; onClose: () => void; /** To the item. */ onBack: () => void }): JSX.Element {
  const [tab, setTab] = useState<"image" | "key">("image");
  const [text, setText] = useState("");
  const [read, setRead] = useState<{ from: OtpRead["from"]; key: OtpKey }>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState<"screen" | "adding">();
  const settle = (result: OtpRead | undefined): void => {
    if (!result) return;
    if ("issue" in result) return setProblem(otpIssueText(result.issue));
    setProblem(undefined);
    setRead(result);
    // It was read; what was typed is not needed any more.
    setText("");
  };
  const paste = (data?: DataTransfer): void => void otp.paste(data).then(settle);
  const onPaste = useRef(paste);
  onPaste.current = paste;
  const takesPaste = !read && tab === "image";
  // With the drawing, not a frame after it: a paste that follows the click at once is taken too.
  useLayoutEffect(() => {
    if (!takesPaste) return;
    const pasted = (event: ClipboardEvent): void => {
      event.preventDefault();
      onPaste.current(event.clipboardData ?? undefined);
    };
    document.addEventListener("paste", pasted);
    return () => document.removeEventListener("paste", pasted);
  }, [takesPaste]);
  useEffect(() => () => otp.discard(), []);
  const { copyCode } = otp;
  const failed = (code: FailureCode | undefined): void => { if (code) setProblem(failureText(code)); };
  const find = async (): Promise<void> => {
    setBusy("screen");
    setProblem(undefined);
    settle(await otp.findOnScreen!());
    setBusy(undefined);
  };
  const add = async (): Promise<void> => {
    setBusy("adding");
    setProblem(undefined);
    const failure = await otp.add(item.id);
    setBusy(undefined);
    if (failure) failed(failure);
    else onBack();
  };
  const again = (): void => {
    otp.discard();
    setTab(read!.from);
    setRead(undefined);
    setProblem(undefined);
  };
  return (
    <>
      <HubModalHeader title={t("vault.otp.add.title")} meta={item.name} onClose={onClose} />
      {read ? (
        <>
          <div class="vt-read"><Icon name="checkmark.circle.fill" size={15} class="hb-tone-success" /><strong>{read.from === "image" ? t("vault.otp.read.image") : t("vault.otp.read.key")}</strong><HubTextLink title={read.from === "image" ? t("vault.otp.read.another.image") : t("vault.otp.read.another.key")} onPress={again} /></div>
          <SummaryBox>
            <SummaryRow label={t("vault.otp.issuer")} value={read.key.issuer ?? t("vault.otp.unknown")} isCode={false} />
            <SummaryRow label={t("vault.otp.account")} value={read.key.account ?? t("vault.otp.unknown")} />
            <SummaryRow label={t("vault.otp.method.label")} value={t("vault.otp.method", read.key.digits, read.key.period)} isCode={false} />
            {copyCode && <CodeRow label={t("vault.otp.current")} period={read.key.period} onCopy={() => void copyCode().then(failed)} />}
          </SummaryBox>
          <Caution />
          {copyCode && <p class="vt-hint">{t("vault.otp.confirm.hint")}</p>}
        </>
      ) : (
        <>
          {otp.handOver && <HandOver item={item} otp={otp} />}
          <h3 class="vt-title">{t("vault.otp.manual.title")}</h3>
          <HubSegments size="large" label={t("vault.otp.source.label")} options={[{ value: "image", title: t("vault.otp.source.image") }, { value: "key", title: t("vault.otp.source.key") }]} value={tab} onChange={(next) => { setTab(next); setProblem(undefined); }} />
          {tab === "image" ? (
            <HubDropArea icon="qrcode.viewfinder" title={t("vault.otp.image.title")} detail={t("vault.otp.image.detail")} onFile={(file) => void otp.dropped(file).then(settle)}>
              <HubButton title={t("vault.otp.image.choose")} role="secondary" onPress={() => void otp.chooseImage().then(settle)} />
              <HubButton title={t("vault.otp.image.paste")} role="secondary" onPress={() => paste()} />
              {otp.findOnScreen && <HubButton title={t("vault.otp.image.screen")} role="secondary" isBusy={busy === "screen"} onPress={() => void find()} />}
            </HubDropArea>
          ) : (
            <div class="vt-key">
              <VaultField title={t("vault.otp.key.title")} hint={t("vault.otp.key.hint")}><HubTextField label={t("vault.otp.key.title")} value={text} placeholder="JBSWY3DPEHPK3PXP" isMonospaced isInvalid={problem !== undefined} onInput={setText} /></VaultField>
              <footer class="vt-buttons"><HubButton title={t("vault.otp.key.read")} role="secondary" isEnabled={text.trim() !== ""} onPress={() => void otp.typed(text).then(settle)} /></footer>
            </div>
          )}
          <Caution />
        </>
      )}
      {problem && <HubInlineStatus tone="error" message={problem} />}
      <footer class="vt-buttons">
        <HubButton title={t("common.cancel")} role="secondary" isEnabled={busy !== "adding"} onPress={onBack} />
        {read && <HubButton title={t("vault.otp.add.confirm")} isBusy={busy === "adding"} onPress={() => void add()} />}
      </footer>
    </>
  );
}
