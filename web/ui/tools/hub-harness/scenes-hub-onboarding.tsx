/** First-run setup in the window's own slot: `?scene=hub&stage=account`, and `permissions`, `ready`, `practice`, `failed`, `reply`, `unsaved`. */
import type { JSX } from "preact";
import "../../src/hub/onboarding/onboarding.css";
import { Onboarding } from "../../src/hub/onboarding/Onboarding";
import { shortcutLabel } from "../../src/hub/onboarding/model";
import { expose } from "./expose";
import { isOnboarding, onboardingActions, onboardingData, quickInput, setup } from "./onboarding-fixture";

expose({ onboarding: setup });

const Setup = (): JSX.Element => <Onboarding data={{ ...onboardingData.value, shortcut: shortcutLabel(quickInput.value) }} actions={onboardingActions} />;
/** Undefined for every scene that does not name a stage. */
export const onboardingSlot = (): (() => JSX.Element) | undefined => (isOnboarding.value ? () => <Setup /> : undefined);
