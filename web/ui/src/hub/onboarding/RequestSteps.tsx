/** Step 3: the first request (`PickyOnboardingRequestSteps.swift`). The reply shown is only ever the real one. */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubButton, HubTextLink } from "../components/buttons";
import { HubInlineStatus } from "../components/states";
import { LoginItemChecklistRow } from "../settings/view/GeneralSection";
import { connectedText, type OnboardingActions, type OnboardingData } from "./model";
import { Card, Notice, Progress, Row, Text, Title } from "./parts";

interface StepProps {
  data: OnboardingData;
  actions: OnboardingActions;
}

/** So the button never looks dead. */
const SampleFailure = ({ data }: { data: OnboardingData }): JSX.Element | null => (data.sampleFailed ? <HubInlineStatus tone="error" message={t("onboarding.sample.openFailed")} /> : null);

export function ReadyStep({ data, actions }: StepProps): JSX.Element {
  const { permissions, loginItem } = data;
  return (
    <>
      <Title title={t("onboarding.ready.title")} subtitle={t("onboarding.ready.subtitle")} />
      <Card>
        <Row icon="checkmark.circle.fill" tone="success" title={t("onboarding.ready.accountTitle")} detail={connectedText(data.accounts)} />
        {permissions.length > 0 && <Row icon="checkmark.circle.fill" tone="success" title={t("onboarding.ready.permissionsTitle")} detail={t("onboarding.ready.permissions", permissions.length)} />}
      </Card>
      <div class="ob-first">
        <h2 class="hb-selectable">{t("onboarding.ready.practiceTitle")}</h2>
        <p class="ob-body hb-selectable">{t("onboarding.ready.practiceDetail")}</p>
        <div class="ob-actions">
          <HubButton title={t("onboarding.ready.openSample")} minWidth={140} onPress={() => actions.openSample(false)} />
          <HubTextLink title={t("onboarding.skip.start")} onPress={actions.finish} />
        </div>
        <SampleFailure data={data} />
      </div>
      {loginItem && <LoginItemChecklistRow state={loginItem} onChange={actions.setLoginItem} onOpenSettings={actions.openLoginItems} />}
    </>
  );
}

const STATUS_KEY = { preparing: "onboarding.practice.status.preparing", sending: "onboarding.practice.status.sending", waitingForReply: "onboarding.practice.status.waiting" } as const;

function Example({ actions }: { actions: OnboardingActions }): JSX.Element {
  const [isCopied, setCopied] = useState(false);
  const text = t("onboarding.practice.example.text");
  const copy = (): void => {
    actions.copyExample(text);
    setCopied(true);
  };
  return (
    <div class="ob-example">
      <p class="ob-label hb-selectable">{t("onboarding.practice.example.label")}</p>
      <p class="hb-selectable">{text}</p>
      <HubTextLink title={t(isCopied ? "onboarding.practice.example.copied" : "onboarding.practice.example.copy")} onPress={copy} />
    </div>
  );
}

const SAMPLE_LINES = ["onboarding.sample.day1", "onboarding.sample.day2", "onboarding.sample.day3", "onboarding.sample.day4"] as const;

/** A drawing of the page, not the page: hidden from a screen reader so nobody takes it for content. */
const SamplePreview = (): JSX.Element => (
  <div class="ob-sample" aria-hidden="true">
    <div class="ob-sample-page">
      <header><i /><i /><i /><span>{t("onboarding.sample.addressLabel")}</span></header>
      <div><strong>{t("onboarding.sample.title")}</strong>{SAMPLE_LINES.map((key) => <p key={key}>{t(key)}</p>)}</div>
    </div>
  </div>
);

export function PracticeStep(props: StepProps): JSX.Element {
  const { data, actions } = props;
  const { request } = data;
  if (request.kind === "failed") return <FailedRequest {...props} message={request.message.trim()} />;
  const steps = [t("onboarding.practice.step1", data.shortcut), t("onboarding.practice.step2"), t("onboarding.practice.step3")];
  return (
    <div class="ob-practice">
      <div class="ob-practice-steps">
        <Title title={t("onboarding.practice.title")} subtitle={t("onboarding.practice.subtitle")} />
        <ol>{steps.map((text, index) => <li key={index}><span aria-hidden="true">{index + 1}</span><p class="hb-selectable">{text}</p></li>)}</ol>
        <Example actions={actions} />
        {request.kind !== "idle" && <Progress text={t(STATUS_KEY[request.kind])} />}
        <div class="ob-actions"><HubButton title={t("onboarding.practice.reopenSample")} role="secondary" onPress={() => actions.openSample(false)} /></div>
        <SampleFailure data={data} />
        <div class="ob-actions"><HubTextLink title={t("onboarding.practice.skip")} onPress={actions.finish} /></div>
      </div>
      <div class="ob-practice-page">
        <Text>{t("onboarding.practice.previewCaption")}</Text>
        <SamplePreview />
        <Notice text={t("onboarding.practice.disclosure")} />
      </div>
    </div>
  );
}

function FailedRequest({ data, actions, message }: StepProps & { message: string }): JSX.Element {
  return (
    <>
      <Title title={t("onboarding.failed.title")} subtitle={t(message === "" ? "onboarding.failed.subtitle.unknown" : "onboarding.failed.subtitle.known")} />
      {message !== "" && <Card><Row icon="exclamationmark.triangle.fill" tone="danger" title={t("onboarding.failed.causeTitle")} detail={message} /></Card>}
      <div class="ob-first">
        <div class="ob-actions">
          <HubButton title={t("onboarding.failed.retry")} minWidth={104} onPress={() => actions.openSample(true)} />
          <HubButton title={t("onboarding.failed.checkAccount")} role="secondary" onPress={actions.openSettings} />
        </div>
        <SampleFailure data={data} />
        <Text>{t("onboarding.failed.note")}</Text>
      </div>
      <div class="ob-actions"><HubTextLink title={t("onboarding.practice.skip")} onPress={actions.finish} /></div>
    </>
  );
}

export function ReplyStep({ data: { firstReply }, actions }: StepProps): JSX.Element {
  return (
    <>
      <Title title={t("onboarding.reply.title")} subtitle={t("onboarding.reply.subtitle")} />
      <Card class="ob-reply">
        <p class="ob-label hb-selectable">{t("onboarding.reply.label")}</p>
        {firstReply === undefined ? <Text>{t("onboarding.reply.unavailable")}</Text> : <p class="ob-reply-text hb-selectable">{firstReply}</p>}
      </Card>
      <div class="ob-actions">
        <HubButton title={t("onboarding.reply.openConversation")} minWidth={140} onPress={actions.openConversation} />
        <HubTextLink title={t("onboarding.reply.finish")} onPress={actions.finish} />
      </div>
    </>
  );
}
