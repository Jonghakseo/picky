/** Step 2: what the system has to allow (`PickyOnboardingPermissionsStep.swift`). Nothing is asked for before its button is pressed. */
import type { JSX } from "preact";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { PERMISSION_TEXT, type PermissionRow } from "../settings/model/permissions";
import { PERMISSION_ICON, type OnboardingActions, type OnboardingData } from "./model";
import { Card, Row, Status, Text, Title } from "./parts";

function Permission({ row: { target, isGranted, isBusy = false }, isNext, actions }: { row: PermissionRow; isNext: boolean; actions: OnboardingActions }): JSX.Element {
  const title = t(PERMISSION_TEXT[target].titleKey);
  // Picky's own capture asks for the content of the screen; every other one has a page in the system's settings.
  const button = t(target === "browserContent" ? "onboarding.permission.check" : "onboarding.permission.openSettings");
  return (
    <Row icon={PERMISSION_ICON[target]} title={title} detail={t(PERMISSION_TEXT[target].purposeKey)}>
      {isGranted ? <Status icon="checkmark.circle.fill" text={t("common.granted")} tone="success" />
        : <HubButton title={button} label={`${button}, ${title}`} role={isNext ? "primary" : "secondary"} isBusy={isBusy} minWidth={112} onPress={() => actions.requestPermission(target)} />}
    </Row>
  );
}

export function PermissionsStep({ data: { permissions }, actions }: { data: OnboardingData; actions: OnboardingActions }): JSX.Element {
  const missing = permissions.filter(({ isGranted }) => !isGranted);
  return (
    <>
      <Title title={t("onboarding.permissions.title")} subtitle={t("onboarding.permissions.subtitle")} />
      <div class="ob-permissions">
        <p class="ob-label hb-selectable" role="status">{t("onboarding.permissions.progress", permissions.length - missing.length, permissions.length)}</p>
        <Card>{permissions.map((row) => <Permission key={row.target} row={row} isNext={row === missing[0]} actions={actions} />)}</Card>
      </div>
      <div class="ob-continue">
        <Text>{missing.length > 0 ? t("onboarding.permissions.remaining", missing.length) : t("onboarding.permissions.allGranted")}</Text>
        <HubButton title={t("onboarding.permissions.continue")} minWidth={88} isEnabled={missing.length === 0} onPress={actions.confirmPermissions} />
      </div>
    </>
  );
}
