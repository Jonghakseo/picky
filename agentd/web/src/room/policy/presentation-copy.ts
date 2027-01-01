/**
 * Picky's own sentences, drawn from the catalog instead of the daemon's English text.
 *
 * Ports of Picky/HUD/Conversation/PickyMessagePresentationCopy.swift (journal entries Picky
 * authored) and PickyExtensionUiPresentationCopy.swift (Gmail and Vault confirmations). The daemon keeps
 * writing English into `text`/`errorMessage` for the CLI and for readers that predate a code;
 * whenever a code is present and understood, the phone shows this instead. An unknown code or
 * missing parameters return `null`, so the daemon's wording stands.
 */
import type { PickyExtensionUiRequest, PickySessionMessage } from "../../../../src/protocol";
import type { RemoteRoom } from "../../../../src/remote/protocol";
import { MAC_ONLY_VAULT_SCOPE, isVaultUseApproval, remoteMayOfferVaultScope } from "../../../../src/remote/vault-approval";
import { isAccountProviderId, providerDisplayName } from "../../../../src/domain/provider-names";
import { locale, t } from "../i18n";

type Presentation = NonNullable<PickySessionMessage["presentation"]>;
type MergeMethod = "merge" | "squash" | "rebase";

type RequestFailureReason = Extract<Presentation, { code: "requestFailed" }>["params"]["reason"];

const REQUEST_FAILURE_KEY: Record<RequestFailureReason, Parameters<typeof t>[0]> = {
  offline: "failure.request.offline",
  timedOut: "failure.request.timedOut",
  serverUnavailable: "failure.request.serverUnavailable",
  rateLimited: "failure.request.rateLimited",
  usageLimit: "failure.request.usageLimit",
  forbidden: "failure.request.forbidden",
  modelUnavailable: "failure.request.modelUnavailable",
  contextTooLong: "failure.request.contextTooLong",
  busy: "failure.request.busy",
  unknown: "failure.request.unknown",
};

/** "Claude (me@example.com)", or only the provider when the account has no name. */
function failedAccountName(params: { provider: string; accountLabel?: string | undefined }): string {
  const provider = providerDisplayName(params.provider);
  return params.accountLabel ? t("failure.account", provider, params.accountLabel) : provider;
}

/** What a failure says when the daemon sent no code this build knows. Never the raw error. */
export function failureText(presentation: PickySessionMessage["presentation"]): string {
  return localizedPresentationText({ presentation }) ?? t("failure.request.unknown");
}

/** The room list's line: a failed Picky reply is worded here, anything else came ready from the gateway. */
export function roomPreviewText(room: Pick<RemoteRoom, "preview" | "failure">): string | undefined {
  return room.failure ? failureText(room.failure).split("\n")[0] : room.preview;
}

/** Localized body for a journal entry Picky authored. `null` when the daemon sent no code this build knows. */
export function localizedPresentationText(message: Pick<PickySessionMessage, "presentation">): string | null {
  const presentation = message.presentation;
  if (!presentation) return null;
  switch (presentation.code) {
    case "sessionCancelledByUser":
      return t("hud.message.cancelledByUser");
    case "turnStoppedForMessage":
      // Never shown (`isStoppedForMessageNotice`), so it has no copy.
      return null;
    case "agentFailedWithoutDetail":
      return t("hud.message.agentFailed");
    case "sessionPinnedFromIdlePi":
      return t("hud.message.pinnedFromIdlePi");
    case "userBashFailed":
      return t("hud.message.bashFailed", presentation.params.detail);
    case "providerAuthRequired":
      // Pi's own text asks for `/login`, which Picky does not offer.
      return t("hud.message.providerAuthRequired");
    case "providerSignInRequired": {
      const account = failedAccountName(presentation.params);
      if (!isAccountProviderId(presentation.params.provider)) return t("failure.signIn.unsupported", account);
      return t(presentation.params.cause === "signedOut" ? "failure.signIn.onMac.signedOut" : "failure.signIn.onMac", account);
    }
    case "requestFailed": {
      const sentence = t(REQUEST_FAILURE_KEY[presentation.params.reason]);
      const explanation = presentation.params.explanation;
      return explanation ? `${sentence}\n\n${t("failure.explanation", explanation)}` : sentence;
    }
    case "googleAiUltraNotEligible":
      return t("hud.message.googleAiUltra.notEligible");
    case "googleAiUltraUnavailable":
      return t("hud.message.googleAiUltra.unavailable");
    case "googleAiUltraSignInRequired":
      // The Mac's sentence offers the sign-in beside it, which the phone does not have.
      return t("failure.signIn.onMac", failedAccountName({ provider: "google-ai-ultra", accountLabel: presentation.params.accountLabel }));
    case "googleAiUltraAllowanceReached": {
      // Pi's text ends in hints for its terminal; only the reset time Google sent is taken from it.
      const sentence = t("hud.message.googleAiUltra.allowanceReached");
      const resetsIn = googleAiUltraResetsIn(presentation.params.detail);
      return resetsIn ? `${sentence} ${t("hud.message.googleAiUltra.resetsIn", resetsIn)}` : sentence;
    }
    case "sessionInterruptedByRestart": {
      const sentence = t("hud.message.interruptedByRestart");
      const unsent = presentation.params?.detail.trim() ?? "";
      if (unsent.length === 0) return sentence;
      // The user's own words, quoted so they read as what they wrote, not as Picky's text.
      return `${sentence}\n\n${t("hud.message.interruptedByRestart.unsent")}\n\n${markdownQuote(unsent)}`;
    }
    case "workingDirectoryRecreated":
      return t("hud.message.workingFolderRecreated", displayPath(presentation.params.detail));
    case "workingDirectoryMoved":
      return t("hud.message.workingFolderMoved", displayPath(presentation.params.detail));
    case "githubPullRequestMerged":
    case "githubPullRequestAutoMergeEnabled":
    case "githubPullRequestAutoMergeDisabled":
    case "githubPullRequestBranchUpdated":
    case "githubPullRequestReviewRequested":
      return githubPullRequestText(presentation);
    case "sessionCompacted":
    case "sessionCompactedAfterOverflow":
      // Normally drawn by the compaction bubble, which owns its own title.
      return t("hud.compact.done.title");
    case "sessionCompactionFailed":
      return `${t("hud.compact.failed.title")}\n\n${compactFailureText(presentation.params)}`;
    default:
      return null;
  }
}

/** "12d 4h" from Pi's "resets in 12d 4h" (or Google's "Resets in 5h 18m"), in the phone's language. */
export function googleAiUltraResetsIn(detail: string): string | null {
  const match = /[Rr]esets in ((?:\d+[dhm] ?)+)/.exec(detail);
  if (!match) return null;
  const units = { d: "day", h: "hour", m: "minute" } as const;
  const parts = [...match[1]!.matchAll(/(\d+)([dhm])/g)].map(([, value, unit]) =>
    new Intl.NumberFormat(locale(), { style: "unit", unit: units[unit as keyof typeof units], unitDisplay: "short" }).format(Number(value)));
  return parts.length > 0 ? parts.join(" ") : null;
}

/** What a bubble draws for a message's body: Picky's own sentence first, then the daemon's text. */
export function messageBodyText(message: Pick<PickySessionMessage, "presentation" | "text">): string {
  const localized = localizedPresentationText(message);
  if (localized !== null && localized.length > 0) return localized;
  return message.text ?? "";
}

function mergeMethodLabel(method: MergeMethod): string {
  switch (method) {
    case "merge":
      return t("hud.github.pr.merge.method.merge");
    case "squash":
      return t("hud.github.pr.merge.method.squash");
    case "rebase":
      return t("hud.github.pr.merge.method.rebase");
  }
}

/** The note left after the user acted on the Pickle's pull request from the chip's popover. */
function githubPullRequestText(presentation: Presentation): string | null {
  switch (presentation.code) {
    case "githubPullRequestMerged": {
      // Plain digits: a number formatted for the locale would read "6,296" in the pull request's name.
      const pr = String(presentation.params.number);
      const sentence =
        presentation.params.method === "merge"
          ? t("hud.message.githubPr.merged.merge", pr)
          : presentation.params.method === "squash"
            ? t("hud.message.githubPr.merged.squash", pr)
            : t("hud.message.githubPr.merged.rebase", pr);
      return presentation.params.remoteBranchDeleted === true
        ? `${sentence} ${t("hud.message.githubPr.merged.remoteBranchDeleted")}`
        : sentence;
    }
    case "githubPullRequestAutoMergeEnabled":
      return t("hud.message.githubPr.autoMerge.enabled", String(presentation.params.number), mergeMethodLabel(presentation.params.method));
    case "githubPullRequestAutoMergeDisabled":
      return t("hud.message.githubPr.autoMerge.disabled", String(presentation.params.number));
    case "githubPullRequestBranchUpdated": {
      const pr = String(presentation.params.number);
      const sentence = presentation.params.rebase
        ? t("hud.message.githubPr.branchUpdated.rebase", pr)
        : t("hud.message.githubPr.branchUpdated.merge", pr);
      return `${sentence} ${t("hud.message.githubPr.branchUpdated.pull")}`;
    }
    case "githubPullRequestReviewRequested":
      return presentation.params.login.length === 0
        ? null
        : t("hud.message.githubPr.reviewRequested", String(presentation.params.number), presentation.params.login);
    default:
      return null;
  }
}

/**
 * Body of the compaction-failure text: the summarizer's own words, then what that means for the
 * conversation (`localizedCompactFailureDetail`).
 */
export function compactFailureText(params: {
  detail: string;
  contextTokens?: number | null | undefined;
  contextWindowTokens?: number | undefined;
}): string {
  const detail = params.detail.trim();
  const usage =
    params.contextWindowTokens === undefined
      ? null
      : t(
          "hud.compact.failed.usage",
          params.contextTokens === undefined || params.contextTokens === null
            ? t("hud.message.tokenCount.unknown")
            : formatTokens(params.contextTokens),
          formatTokens(params.contextWindowTokens),
        );
  const outcome = [t("hud.compact.failed.notReduced"), usage].filter((part): part is string => part !== null).join(" ");
  return detail.length === 0 ? outcome : `${detail}\n\n${outcome}`;
}

function formatTokens(value: number): string {
  return Math.round(value).toLocaleString(locale());
}

/**
 * A folder path as inline code, so markdown never reads underscores or asterisks in it.
 * The phone does not know the Mac's home folder, so a macOS or Linux home prefix is
 * shortened to `~` the way `abbreviatingWithTildeInPath` does on the Mac.
 */
function displayPath(path: string): string {
  const abbreviated = path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
  return `\`${abbreviated.replaceAll("`", "'")}\``;
}

function markdownQuote(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.length === 0 ? ">" : `> ${line}`))
    .join("\n");
}

type ConfirmationCopy = { title: string; detail: string };

function localizedConfirmation(presentation: PickyExtensionUiRequest["presentation"]): ConfirmationCopy | null {
  if (!presentation) return null;
  switch (presentation.code) {
    case "connectorGmailSearch":
      return { title: t("hud.question.gmail.search.title"), detail: t("hud.question.gmail.search.detail", presentation.params.query) };
    case "connectorGmailReadThread":
      return {
        title: t("hud.question.gmail.readThread.title"),
        detail: t("hud.question.gmail.readThread.detail", presentation.params.threadId),
      };
    case "connectorGmailCreateDraft":
      return {
        title: t("hud.question.gmail.createDraft.title"),
        detail: t("hud.question.gmail.createDraft.detail", presentation.params.to, presentation.params.subject),
      };
    case "vaultUseApproval":
      return vaultApprovalCopy(presentation.params);
    default:
      return null;
  }
}

type VaultApprovalParams = Extract<NonNullable<PickyExtensionUiRequest["presentation"]>, { code: "vaultUseApproval" }>["params"];
type VaultScope = VaultApprovalParams["scopes"][number];

/**
 * Port of PickyVaultApprovalPresentation: who asks to use which item for what (a token on a request, a login typed into a page, an
 * OTP registered from a page's QR), and that Picky puts the value in so it stays out of the conversation. The main agent is named by
 * its fixed role, not the name the user gave it: the Korean sentence needs a particle that fits.
 */
function vaultApprovalCopy(params: VaultApprovalParams): ConfirmationCopy {
  const target = escapeInlineMarkdown(params.target);
  const item = escapeInlineMarkdown(params.item);
  const label = escapeInlineMarkdown(params.requesterLabel?.trim() ?? "");
  const pickle = params.requesterKind === "pickle";
  switch (params.route) {
    case "browser": {
      const what = vaultTypedText(params.secrets ?? []);
      const detail = !pickle
        ? t("vault.approval.browser.detail.main", target, what)
        : label.length > 0
          ? t("vault.approval.browser.detail.pickle", label, target, what)
          : t("vault.approval.browser.detail.pickleUnnamed", target, what);
      return { title: t("vault.approval.browser.title", item), detail };
    }
    case "otpEnroll": {
      const detail = !pickle
        ? t("vault.approval.enroll.detail.main", target)
        : label.length > 0
          ? t("vault.approval.enroll.detail.pickle", label, target)
          : t("vault.approval.enroll.detail.pickleUnnamed", target);
      return { title: t("vault.approval.enroll.title", item), detail: `${detail}\n\n${t("vault.approval.enroll.warning")}` };
    }
    default: {
      const detail = !pickle
        ? t("vault.approval.card.detail.main", target)
        : label.length > 0
          ? t("vault.approval.card.detail.pickle", label, target)
          : t("vault.approval.card.detail.pickleUnnamed", target);
      return { title: t("vault.approval.card.title", item), detail };
    }
  }
}

/** What a login use types, as the sentence names it. Only the username when no secret is listed. */
function vaultTypedText(secrets: readonly string[]): string {
  const password = secrets.includes("password");
  const otp = secrets.includes("otp");
  if (password && otp) return t("vault.approval.browser.what.passwordAndOtp");
  if (password) return t("vault.approval.browser.what.password");
  return otp ? t("vault.approval.browser.what.otp") : t("vault.approval.browser.what.username");
}

/** What "always" changes for this use: every secret a login use types, or the token, is used without asking from then on. */
function vaultAlwaysDetail(params: VaultApprovalParams): string {
  if (params.route !== "browser") return t("vault.approval.scope.always.detail");
  const secrets: readonly string[] = params.secrets ?? [];
  if (secrets.includes("otp")) return secrets.includes("password") ? t("vault.approval.scope.always.detail.passwordAndOtp") : t("vault.approval.scope.always.detail.otp");
  return t("vault.approval.scope.always.detail.password");
}

/** The scope rows, in the words of the Mac's approval card. An unknown scope keeps the daemon's label. */
function vaultScopeOption<Option extends { value: string; label: string; description?: string | undefined }>(option: Option, params: VaultApprovalParams): Option {
  switch (option.value as VaultScope) {
    case "once":
      return { ...option, label: t("vault.approval.scope.once") };
    case "session":
      return { ...option, label: t("vault.approval.scope.session"), description: t("vault.approval.scope.session.detail") };
    case "always":
      return { ...option, label: t("vault.approval.scope.always"), description: vaultAlwaysDetail(params) };
    default:
      return option;
  }
}

/** The question and its title render inline markdown, so a name or an address with `*` or `_` in it must stay as typed. */
function escapeInlineMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+!<>~|]/g, "\\$&");
}

/**
 * This request as the room shows it: localized title, description, question prompt, and
 * Allow / Don't allow buttons when the daemon sent a code this build knows, otherwise the
 * request untouched. Answer values and ids never change, so answering is unaffected.
 */
export function localizedForDisplay(request: PickyExtensionUiRequest): PickyExtensionUiRequest {
  const copy = localizedConfirmation(request.presentation);
  if (!copy) return request;
  const vault = request.presentation?.code === "vaultUseApproval" ? request.presentation.params : undefined;
  const questions = request.questions?.map((question) => ({
    ...question,
    prompt: copy.title,
    ...(question.options
      ? {
          options: question.options.map((option) =>
            vault
              ? vaultScopeOption(option, vault)
              : option.value === "allow"
                ? { ...option, label: t("hud.question.allow") }
                : option.value === "deny"
                  ? { ...option, label: t("hud.question.deny") }
                  : option,
          ),
        }
      : {}),
  }));
  return { ...request, title: copy.title, description: copy.detail, ...(questions ? { questions } : {}) };
}

/**
 * A Vault approval without "Always allow", which by default only the Mac offers (plan decision 15, the same rule as
 * Telegram), and a line under it that says where to choose it and that the Mac can let the phone choose it too. The gateway
 * refuses that answer anyway; this keeps the card from offering it. With the Mac's switch on (`alwaysAllowed`), and for any
 * other request, the request is returned untouched.
 */
export function withoutMacOnlyChoices(request: PickyExtensionUiRequest, alwaysAllowed = false): PickyExtensionUiRequest {
  if (alwaysAllowed || !isVaultUseApproval(request) || !request.questions) return request;
  let removed = false;
  const questions = request.questions.map((question) => {
    const options = question.options;
    if (!options?.some((option) => option.value === MAC_ONLY_VAULT_SCOPE)) return question;
    const offered = options.filter((option) => remoteMayOfferVaultScope(option.value));
    // Nothing left to pick would leave only "Skip"; keep the card as it was and let the gateway refuse.
    if (offered.length === 0) return question;
    removed = true;
    return { ...question, options: offered };
  });
  if (!removed) return request;
  const note = t("remote.room.vault.alwaysOnMac");
  return { ...request, questions, description: request.description ? `${request.description}\n\n${note}` : note };
}
