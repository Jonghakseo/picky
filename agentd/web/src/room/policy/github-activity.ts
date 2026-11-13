/**
 * The pull request hand-off line that replaces the model's instruction in the conversation.
 *
 * Port of `PickyGithubActivityReferencePresentation`
 * (Picky/HUD/Conversation/Bubbles/PickyGithubActivityReferenceView.swift) and
 * `PickyGithubLinkPolicy.allows(_, as: .githubPage)`.
 */
import type { PickyGithubActivityReference } from "../../../../src/protocol-github-activity";
import { t } from "../i18n";

/** "PR #6296 새 활동을 피클에게 맡겼어요 · 리뷰 2개 · CI 실패" */
export function githubActivitySentence(reference: PickyGithubActivityReference): string {
  const parts = [
    reference.trigger === "autoManage"
      ? t("hud.githubActivity.handedByAutoManage", String(reference.number))
      : t("hud.githubActivity.handedByUser", String(reference.number)),
  ];
  if (reference.reviews !== undefined && reference.reviews > 0) {
    parts.push(
      reference.reviews === 1
        ? t("remote.room.githubActivity.reviews.one", reference.reviews)
        : t("remote.room.githubActivity.reviews.other", reference.reviews),
    );
  }
  if (reference.comments !== undefined && reference.comments > 0) {
    parts.push(
      reference.comments === 1
        ? t("remote.room.githubActivity.comments.one", reference.comments)
        : t("remote.room.githubActivity.comments.other", reference.comments),
    );
  }
  if (reference.ciFailed !== undefined) parts.push(t("hud.githubActivity.ciFailed"));
  if (reference.approvedBy !== undefined && reference.approvedBy.length > 0) {
    parts.push(t("hud.githubActivity.approvedBy", reference.approvedBy.map((login) => `@${login}`).join(", ")));
  }
  if (reference.ciPassed === true) parts.push(t("hud.githubActivity.ciPassed"));
  if (reference.conflict === true) parts.push(t("hud.githubActivity.conflict"));
  return parts.join(" · ");
}

/** The pull request's page, or `null` when the address is not an https GitHub page. */
export function githubActivityUrl(reference: Pick<PickyGithubActivityReference, "url">): string | null {
  let url: URL;
  try {
    url = new URL(reference.url);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "github.com" && !host.endsWith(".github.com")) return null;
  return url.toString();
}
