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
import { locale, t } from "../i18n";

type Presentation = NonNullable<PickySessionMessage["presentation"]>;
type MergeMethod = "merge" | "squash" | "rebase";

/** Localized body for a journal entry Picky authored. `null` when the daemon sent no code this build knows. */
export function localizedPresentationText(message: Pick<PickySessionMessage, "presentation">): string | null {
  const presentation = message.presentation;
  if (!presentation) return null;
  switch (presentation.code) {
    case "sessionCancelledByUser":
      return t("hud.message.cancelledByUser");
    case "agentFailedWithoutDetail":
      return t("hud.message.agentFailed");
    case "sessionPinnedFromIdlePi":
      return t("hud.message.pinnedFromIdlePi");
    case "userBashFailed":
      return t("hud.message.bashFailed", presentation.params.detail);
    case "providerAuthRequired":
      // Pi's own text asks for `/login`, which Picky does not offer.
      return t("hud.message.providerAuthRequired");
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
      // A login fill or a one-time code setup has no sentence in this catalog yet: the daemon's English stands (docs/vault-implementation.md 10.6).
      return presentation.params.route === undefined ? vaultApprovalCopy(presentation.params) : null;
    default:
      return null;
  }
}

type VaultApprovalParams = Extract<NonNullable<PickyExtensionUiRequest["presentation"]>, { code: "vaultUseApproval" }>["params"];
type VaultScope = VaultApprovalParams["scopes"][number];

/** Port of PickyVaultApprovalPresentation: who asks to use which token, and that Picky attaches the value so the agent never sees it. */
function vaultApprovalCopy(params: VaultApprovalParams): ConfirmationCopy {
  const target = escapeInlineMarkdown(params.target);
  const label = params.requesterLabel?.trim() ?? "";
  // The main agent is named by its fixed role, not the name the user gave it: the Korean sentence needs a particle that fits.
  const detail =
    params.requesterKind === "pickle"
      ? label.length > 0
        ? t("vault.approval.card.detail.pickle", escapeInlineMarkdown(label), target)
        : t("vault.approval.card.detail.pickleUnnamed", target)
      : t("vault.approval.card.detail.main", target);
  return { title: t("vault.approval.card.title", escapeInlineMarkdown(params.item)), detail };
}

/** The scope rows, in the words of the Mac's approval card. An unknown scope keeps the daemon's label. */
function vaultScopeOption<Option extends { value: string; label: string; description?: string | undefined }>(option: Option): Option {
  switch (option.value as VaultScope) {
    case "once":
      return { ...option, label: t("vault.approval.scope.once") };
    case "session":
      return { ...option, label: t("vault.approval.scope.session"), description: t("vault.approval.scope.session.detail") };
    case "always":
      return { ...option, label: t("vault.approval.scope.always"), description: t("vault.approval.scope.always.detail") };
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
  const vault = request.presentation?.code === "vaultUseApproval";
  const questions = request.questions?.map((question) => ({
    ...question,
    prompt: copy.title,
    ...(question.options
      ? {
          options: question.options.map((option) =>
            vault
              ? vaultScopeOption(option)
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
