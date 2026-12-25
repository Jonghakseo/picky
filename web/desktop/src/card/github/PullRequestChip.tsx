/** The pull request on the context line (Picky/HUD/Conversation/GitHub/PickyGithubPullRequestChipView.swift). */
import type { JSX } from "preact";
import { Icon } from "@ui/icon/Icon";
import { Mark } from "@ui/icon/Mark";
import { CI_LOOK, REVIEW_LOOK, STATE_COLOR, type Chip } from "./presentation";

export function PullRequestChip({ chip }: { chip: Chip }): JSX.Element {
  const { review, approvals, unresolved, ci } = chip;
  const [verdict, checks] = [REVIEW_LOOK[review], CI_LOOK[ci]];
  return (
    <span class="gh-chip" style={{ "--gh-state": STATE_COLOR[chip.state] }}>
      <Mark name="github-logo" size={11} />
      <span class="gh-chip-number">#{chip.number}</span>
      {chip.word ? <span class="gh-chip-word">{chip.word}</span> : null}
      {review === "waiting" && approvals
        ? <span class="gh-chip-count" data-part="approvals"><Icon name="checkmark.circle" size={10.5} />{approvals.approved}/{approvals.total}</span>
        : verdict.symbol ? <span style={{ color: verdict.color }} data-part={review}><Icon name={verdict.symbol} size={10.5} /></span> : null}
      {unresolved > 0 ? <span class="gh-chip-count" data-part="threads"><Icon name="text.bubble" size={10.5} />{unresolved}</span> : null}
      {/* Approved with CI passing is one check, not two. */}
      {checks.symbol && !(ci === "passing" && review === "approved") ? <span style={{ color: checks.color }} data-part={ci}><Icon name={checks.symbol} size={9} /></span> : null}
      {chip.isUnread ? <span class="gh-chip-dot" /> : null}
    </span>
  );
}
