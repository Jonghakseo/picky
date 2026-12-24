/**
 * A pull request hand-off, drawn in place of the English instruction the Pickle received:
 * one quiet line (pull request icon, what was handed over, the counts). A tap opens the pull
 * request on GitHub, https only. It is a reference, not a primary action, so it never takes
 * the accent color. Source: PickyGithubActivityReferenceView.swift.
 */
import type { JSX } from "preact";

import type { PickyGithubActivityReference } from "@src/protocol-github-activity";
import { t } from "@ui/room/i18n";
import { githubActivitySentence, githubActivityUrl } from "@ui/room/policy/github-activity";
import { PullRequest } from "./transcript-icons";

export interface GithubActivityLineProps {
  reference: PickyGithubActivityReference;
  onOpenExternal?: ((url: string) => void) | undefined;
}

export function GithubActivityLine({ reference, onOpenExternal }: GithubActivityLineProps): JSX.Element {
  const sentence = githubActivitySentence(reference);
  const url = githubActivityUrl(reference);
  return (
    <div class="row row--user github-activity">
      <button
        class="github-activity-line"
        type="button"
        disabled={url === null || !onOpenExternal}
        title={url === null ? undefined : t("hud.github.pr.footer.openOnGitHub")}
        onClick={() => {
          if (url !== null) onOpenExternal?.(url);
        }}
      >
        <PullRequest />
        <span>{sentence}</span>
      </button>
    </div>
  );
}
