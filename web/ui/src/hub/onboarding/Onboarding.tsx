/** First-run setup in the place of the Hub's pages (`PickyOnboardingView`, `PickyOnboardingShell`): the steps on top, one step, and a way to help and settings below. */
import type { JSX } from "preact";
import { t } from "../../i18n";
import { HubButton, HubTextLink } from "../components/buttons";
import { AccountStep } from "./AccountStep";
import { stepStates, type OnboardingActions, type OnboardingData } from "./model";
import { Status, Stepper, Text, Title } from "./parts";
import { PermissionsStep } from "./PermissionsStep";
import { PracticeStep, ReadyStep, ReplyStep } from "./RequestSteps";

export interface OnboardingProps {
  data: OnboardingData;
  actions: OnboardingActions;
}

const SaveFailed = ({ actions }: { actions: OnboardingActions }): JSX.Element => (
  <>
    <Title title={t("onboarding.saveFailed.title")} subtitle={t("onboarding.saveFailed.subtitle")} />
    <div class="ob-actions">
      <HubButton title={t("onboarding.footer.retrySave")} minWidth={104} onPress={actions.retrySave} />
      <HubButton title={t("onboarding.saveFailed.continue")} role="secondary" onPress={actions.continueUnsaved} />
    </div>
  </>
);

function Step(props: OnboardingProps): JSX.Element {
  switch (props.data.stage) {
    case "account": return <AccountStep {...props} />;
    case "permissions": return <PermissionsStep {...props} />;
    case "ready": return <ReadyStep {...props} />;
    case "practice": return <PracticeStep {...props} />;
    case "reply": return <ReplyStep {...props} />;
    // Only while its end could not be saved.
    case "completed": return <SaveFailed actions={props.actions} />;
  }
}

export function Onboarding(props: OnboardingProps): JSX.Element {
  const { data, actions } = props;
  return (
    <main class="ob">
      <Stepper states={stepStates(data)} />
      <div class="ob-scroll"><div class="ob-column" data-wide={data.stage === "practice" || undefined}><Step key={data.stage} {...props} /></div></div>
      <footer class="ob-footer">
        <HubTextLink title={t("onboarding.footer.help")} onPress={actions.openHelp} />
        <HubTextLink title={t("onboarding.footer.settings")} onPress={actions.openSettings} />
        {data.isRepairing && <HubTextLink title={t("onboarding.unavailable.later")} onPress={actions.continueLater} />}
        <div class="ob-saved" role="status">
          {data.saveFailed ? (
            <><Status icon="exclamationmark.triangle.fill" text={t("onboarding.footer.saveFailed")} tone="warning" /><HubTextLink title={t("onboarding.footer.retrySave")} onPress={actions.retrySave} /></>
          ) : <Text>{t("onboarding.footer.saved")}</Text>}
        </div>
      </footer>
    </main>
  );
}
