/** Step 1: connect an AI account (`PickyOnboardingAccountStep.swift`). No account is connected before the user presses a button. */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubButton, HubTextLink, Spinner } from "../components/buttons";
import { HubInlineStatus } from "../components/states";
import type { LoginProvider } from "../settings/model/accounts";
import { isConnected, listedWhile, OFFERED, PROVIDER_TEXT, signingIn, stateOf, type OnboardingActions, type OnboardingData } from "./model";
import { Card, Notice, Progress, Row, Status, Text, Title } from "./parts";

interface StepProps {
  data: OnboardingData;
  actions: OnboardingActions;
}
const titleOf = (provider: LoginProvider): string => t(PROVIDER_TEXT[provider].titleKey);

function ProviderRow({ provider, data, actions }: StepProps & { provider: LoginProvider }): JSX.Element {
  const { status } = stateOf(data.accounts, provider);
  const isWorking = status.kind === "checking" || status.kind === "signingOut";
  return (
    <div class="ob-provider">
      <Row title={titleOf(provider)} detail={t(PROVIDER_TEXT[provider].detailKey)}>
        {status.kind === "configured" ? <Status icon="checkmark.circle.fill" text={t("onboarding.account.connected")} tone="success" />
          : isWorking ? <Spinner size={14} label={t("settings.oauth.status.checking")} />
          : <HubButton title={t("onboarding.account.connect")} label={`${t("onboarding.account.connect")}, ${titleOf(provider)}`} role="secondary" minWidth={88} onPress={() => actions.signIn(provider, "browser")} />}
      </Row>
      {status.kind === "failed" && <p class="ob-failure hb-selectable" role="alert">{status.message}</p>}
    </div>
  );
}

function ModelStatus({ data: { model, accounts }, actions }: StepProps): JSX.Element | null {
  const again = { title: t("onboarding.account.recheck"), onPress: actions.checkModels };
  switch (model.kind) {
    case "ready": return null;
    case "checking": return <Progress text={t("onboarding.account.checkingModels")} />;
    case "missing": return isConnected(accounts, "openai-codex") || isConnected(accounts, "anthropic") || isConnected(accounts, "google-ai-ultra") ? <HubInlineStatus tone="warning" message={t("onboarding.account.noModel")} action={again} /> : null;
    case "failed": return <HubInlineStatus tone="error" message={t("onboarding.account.checkFailed", model.message)} action={again} />;
  }
}

function Start({ data, actions, onUnavailable }: StepProps & { onUnavailable: () => void }): JSX.Element {
  return (
    <>
      <Title title={t("onboarding.account.title")} subtitle={t("onboarding.account.subtitle")} />
      <Card>{OFFERED.map((provider) => <ProviderRow key={provider} provider={provider} data={data} actions={actions} />)}</Card>
      <ModelStatus data={data} actions={actions} />
      <div class="ob-disclosure">
        <Notice text={t("onboarding.account.disclosure")} />
        <div class="ob-actions">
          <HubTextLink title={t("onboarding.account.noAccountLink")} onPress={onUnavailable} />
          {/* For a browser that cannot come back to Picky. */}
          {!isConnected(data.accounts, "openai-codex") && <HubTextLink title={t("onboarding.account.codeLink")} onPress={() => actions.signIn("openai-codex", "deviceCode")} />}
        </div>
      </div>
    </>
  );
}

function CodePanel({ code, actions }: { code: { userCode: string; url: string }; actions: OnboardingActions }): JSX.Element {
  const [isCopied, setCopied] = useState(false);
  const copy = (): void => {
    actions.copyCode(code.userCode);
    setCopied(true);
  };
  return (
    <Card class="ob-code">
      <Text>{t("settings.oauth.deviceCode.instructions")}</Text>
      <strong class="hb-selectable" aria-label={t("settings.oauth.deviceCode.accessibility", code.userCode)}>{code.userCode}</strong>
      <Text>{code.url}</Text>
      <HubButton title={t(isCopied ? "settings.oauth.deviceCode.copied" : "settings.oauth.deviceCode.copy")} role="secondary" onPress={copy} />
    </Card>
  );
}

function Waiting({ provider, data, actions }: StepProps & { provider: LoginProvider }): JSX.Element {
  const { status } = stateOf(data.accounts, provider);
  const usesCode = status.kind === "signingIn" && status.method === "deviceCode";
  const code = status.kind === "signingIn" ? status.code : undefined;
  return (
    <>
      <Title title={t(usesCode ? "onboarding.waiting.code.title" : "onboarding.waiting.title")} subtitle={t("onboarding.waiting.subtitle")} />
      <Card>
        {listedWhile(provider).map((listed) => listed === provider ? (
          <Row key={listed} icon="circle.dotted" tone="info" title={titleOf(listed)} detail={t(usesCode ? "onboarding.waiting.code.detail" : "onboarding.waiting.detail")}>
            <Status icon="circle.dotted" text={t("onboarding.waiting.status")} tone="info" />
          </Row>
        ) : (
          <Row key={listed} title={titleOf(listed)} detail={t("onboarding.waiting.other", titleOf(provider))} isDimmed>
            <HubButton title={t("onboarding.account.connect")} role="secondary" minWidth={88} isEnabled={false} onPress={() => {}} />
          </Row>
        ))}
      </Card>
      {code && <CodePanel key={code.userCode} code={code} actions={actions} />}
      <div class="ob-actions">
        {/* Another attempt would replace the code that the user may be typing. */}
        {usesCode ? <HubButton title={t("settings.oauth.deviceCode.openPage")} isEnabled={code !== undefined} onPress={() => { if (code) actions.openUrl(code.url); }} />
          : <HubButton title={t("onboarding.waiting.reopen")} role="secondary" onPress={() => actions.reopenSignIn(provider)} />}
        <HubButton title={t("common.cancel")} role="secondary" onPress={() => actions.cancelSignIn(provider)} />
      </div>
    </>
  );
}

const PRICING = [["onboarding.unavailable.chatgpt", "https://chatgpt.com/pricing"], ["onboarding.unavailable.claude", "https://claude.com/pricing"]] as const;

function Unavailable({ actions, onBack }: { actions: OnboardingActions; onBack: () => void }): JSX.Element {
  return (
    <>
      <Title title={t("onboarding.unavailable.title")} subtitle={t("onboarding.unavailable.subtitle")} />
      <Card>
        {PRICING.map(([key, url]) => (
          <Row key={key} title={t(key)} detail={t("onboarding.unavailable.rowDetail")}>
            <HubButton title={t("onboarding.unavailable.open")} label={`${t("onboarding.unavailable.open")}, ${t(key)}`} role="secondary" minWidth={64} onPress={() => actions.openUrl(url)} />
          </Row>
        ))}
      </Card>
      <div class="ob-group">
        <Notice text={t("onboarding.unavailable.return")} />
        <div class="ob-actions">
          <HubButton title={t("onboarding.unavailable.later")} minWidth={140} onPress={actions.continueLater} />
          <HubTextLink title={t("onboarding.unavailable.back")} onPress={onBack} />
        </div>
      </div>
    </>
  );
}

export function AccountStep(props: StepProps): JSX.Element {
  const [isUnavailable, setUnavailable] = useState(false);
  const provider = signingIn(props.data.accounts);
  if (provider) return <Waiting {...props} provider={provider} />;
  if (isUnavailable) return <Unavailable actions={props.actions} onBack={() => setUnavailable(false)} />;
  return <Start {...props} onUnavailable={() => setUnavailable(true)} />;
}
