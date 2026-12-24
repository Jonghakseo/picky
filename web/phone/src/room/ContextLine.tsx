/**
 * The line under the room header: "repository - branch", the uncommitted line counts, and what is ahead or behind.
 *
 * Source: Picky/HUD/Conversation/PickyConversationContextLineView.swift (`contextSummaryLine`). Both the text and the counts
 * open the work panel, which holds the rest of what the Mac's details popover shows. Push and pull stay display-only.
 */
import type { JSX } from "preact";

import type { ContextLine as Line } from "@ui/room/policy/context-line";
import { Folder } from "./icons";
import { t } from "@ui/room/i18n";

export interface ContextLineProps {
  line: Line;
  onOpen: () => void;
}

export function ContextLine({ line, onOpen }: ContextLineProps): JSX.Element {
  const counts = [line.uncommitted?.insertions, line.uncommitted?.deletions].filter((value): value is string => Boolean(value));
  const summary = line.workspace && line.branch ? `${line.workspace} - ${line.branch}` : (line.workspace ?? line.branch ?? "");
  return (
    <div class="context-line">
      <button class="context-summary" type="button" aria-label={t("hud.context.details.accessibilityLabel")} onClick={onOpen}>
        {line.branch ? null : <Folder size={11} class="context-folder" />}
        <span class="context-text" aria-hidden="true">
          {line.workspace && line.branch ? (
            <>
              <span class="context-workspace">{line.workspace}</span>
              <span class="context-sep">-</span>
              <span class="context-branch">{line.branch}</span>
            </>
          ) : (
            summary
          )}
        </span>
        <span class="sr-only">{summary}</span>
      </button>
      {counts.length > 0 ? (
        <button
          class="context-chip"
          type="button"
          aria-label={t("hud.context.summary.uncommitted.accessibilityValue", t("hud.context.section.git"), counts.join(" "))}
          onClick={onOpen}
        >
          {line.uncommitted?.insertions ? <span class="context-add">{line.uncommitted.insertions}</span> : null}
          {line.uncommitted?.deletions ? <span class="context-del">{line.uncommitted.deletions}</span> : null}
        </button>
      ) : null}
      {line.ahead > 0 ? (
        <span class="context-position" role="img" aria-label={line.ahead === 1 ? t("remote.room.work.git.ahead.one", line.ahead) : t("remote.room.work.git.ahead.other", line.ahead)}>
          ↑{line.ahead}
        </span>
      ) : null}
      {line.behind > 0 ? (
        <span class="context-position" role="img" aria-label={line.behind === 1 ? t("remote.room.work.git.behind.one", line.behind) : t("remote.room.work.git.behind.other", line.behind)}>
          ↓{line.behind}
        </span>
      ) : null}
    </div>
  );
}
