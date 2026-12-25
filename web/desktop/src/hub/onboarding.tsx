/** First-run setup on client-core's topics, for the window's `onboarding` slot. client-core decides the step and does the work. */
import "@ui/hub/onboarding/onboarding.css";
import type { ComponentChildren, JSX } from "preact";
import { useMemo } from "preact/hooks";
import { t } from "@ui/i18n";
import { localizedPresentationText } from "@ui/room/policy/presentation-copy";
import { Onboarding } from "@ui/hub/onboarding/Onboarding";
import { shortcutLabel, type OnboardingActions, type OnboardingData } from "@ui/hub/onboarding/model";
import type { AppSettings } from "@ui/hub/settings/model/types";
import type { OnboardingState, PermissionsState, PracticeProblem } from "../../../client-core/src/page/protocol";
import type { HubHost } from "./host";
import { SHORTCUT_DEFAULTS } from "./settings-data";
import { accountActions, accountProviders } from "./shared/accounts";
import { copyText } from "./shared/home";
import { useTopic } from "./topics";

/** Swift counts a `Date` from 2001. */
const SWIFT_EPOCH_MS = Date.UTC(2001, 0, 1);
const PROBLEM_KEY = { cancelled: "onboarding.request.cancelled", interrupted: "onboarding.request.interrupted", noReply: "onboarding.request.noReply" } as const;

const problemText = (problem: PracticeProblem): string => ("code" in problem ? t(PROBLEM_KEY[problem.code]) : localizedPresentationText(problem) ?? problem.message);

export const permissionRows = (topic: PermissionsState | undefined): OnboardingData["permissions"] => (topic?.permissions ?? []).map(({ id, isGranted, isBusy }) => ({ target: id, isGranted, ...(isBusy ? { isBusy } : {}) }));

function modelOf({ model }: OnboardingState): OnboardingData["model"] {
  return model.kind === "failed" ? { kind: "failed", message: model.message ?? t("onboarding.model.checkFailed") } : model;
}

function onboardingActions(host: HubHost): OnboardingActions {
  const { source, shell, navigator } = host;
  const accounts = accountActions(host);
  const plain = (name: "onboarding.checkModels" | "onboarding.confirmPermissions" | "onboarding.finish" | "onboarding.retrySave" | "onboarding.continueUnsaved") => (): void => void source.command(name, {});
  return {
    signIn: (provider, method) => accounts.signIn(provider, { method }),
    reopenSignIn: (provider) => void source.command("accounts.reopenSignIn", { provider }),
    cancelSignIn: accounts.cancelSignIn,
    copyCode: accounts.copyCode,
    openUrl: host.openLink,
    checkModels: plain("onboarding.checkModels"),
    requestPermission: (id) => void source.command("permissions.request", { id }),
    confirmPermissions: plain("onboarding.confirmPermissions"),
    openSample: (isRetry) => void source.command("onboarding.openSample", isRetry ? { isRetry } : {}),
    copyExample: (text) => void copyText(host, text),
    finish: plain("onboarding.finish"),
    openConversation() {
      const date = host.shared(firstReply).date;
      void source.command("onboarding.finish", {});
      navigator.send({ type: "showConversation", ...(date === undefined ? {} : { replyDate: SWIFT_EPOCH_MS + date * 1_000 }) });
    },
    retrySave: plain("onboarding.retrySave"),
    continueUnsaved: plain("onboarding.continueUnsaved"),
    continueLater() {
      void source.command("onboarding.continueLater", {});
      shell.close();
    },
    openSettings: () => navigator.send({ type: "showSettings", group: "general" }),
    openHelp: () => navigator.send({ type: "show", page: "guides" }),
    // The shell has no switch for this yet, so the row is not drawn.
    setLoginItem: () => {}, openLoginItems: () => {},
  };
}
/** The reply as setup last drew it, for a press that comes later. */
const firstReply = (): { date?: number } => ({});

function Setup({ host, state }: { host: HubHost; state: OnboardingState }): JSX.Element {
  const accounts = useTopic(host, "accounts");
  const permissions = useTopic(host, "permissions");
  const actions = useMemo(() => onboardingActions(host), []);
  const app = host.settings.value?.app?.values as AppSettings | undefined;
  const { stage, isRepairing, saveFailed, sampleFailed, request, firstReply: reply } = state;
  if (reply) host.shared(firstReply).date = reply.date;
  const data: OnboardingData = {
    stage, isRepairing, saveFailed, sampleFailed, model: modelOf(state), accounts: accountProviders(accounts), permissions: permissionRows(permissions),
    request: request.kind === "failed" ? { kind: "failed", message: problemText(request.problem) } : request,
    shortcut: shortcutLabel(app?.quickInputShortcut ?? SHORTCUT_DEFAULTS.quickInput),
    ...(reply?.text === undefined ? {} : { firstReply: reply.text }),
  };
  return <Onboarding data={data} actions={actions} />;
}

/** Undefined while there is nothing to set up: the window then shows its pages. */
export function useOnboarding(host: HubHost): (() => ComponentChildren) | undefined {
  const state = useTopic(host, "onboarding");
  return state?.isPresented ? () => <Setup host={host} state={state} /> : undefined;
}
