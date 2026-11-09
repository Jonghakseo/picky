/**
 * Transcript bubbles, ported from Picky/HUD/Conversation/Bubbles/.
 *
 * Hover-only HUD details (send time, open-as-report, elapsed time) appear on
 * tap here: a phone has no hover. The tapped row keeps the HUD's visual, so a
 * capture of either side lines up.
 */
import { useState } from "preact/hooks";
import type { JSX } from "preact";

import { memo } from "../../ui/memo";

import type { PickyScreenContextAttachment, PickySubagentRun, PickyToolImage } from "../../../../src/protocol";
import type { PickyInboxItemReference } from "../../../../src/protocol-inbox-item";
import type { PickyMeetingReference } from "../../../../src/protocol-meeting-reference";
import { Markdown } from "../markdown/Markdown";
import { fileName } from "../format";
import { locale, t } from "../i18n";
import type { ActivityCategory } from "../policy/message";
import { isTruncated, truncatedMarkdown } from "../policy/message";
import type { Presence } from "../policy/presence";
import { elapsedText, presenceTitleKey } from "../policy/presence";
import { screenContextRows, screenName } from "../policy/screen-context";
import {
  ChevronDownSmall,
  ChevronRight,
  ChevronUp,
  Clock,
  Envelope,
  Waveform,
  InfoCircleFill,
  OpenReport,
  Photo,
  PhotoMissing,
} from "../icons";

export function DateDivider({ title }: { title: string }): JSX.Element {
  return (
    <div class="date-divider">
      <span>{title}</span>
    </div>
  );
}

interface LinkHandlers {
  onOpenExternal?: (url: string) => void;
  onOpenFile?: (path: string) => void;
}

export interface UserBubbleProps extends LinkHandlers {
  text: string;
  /** Send time, shown on tap. `null` keeps the slot empty. */
  time: string | null;
  /** `true` draws the clock pin the HUD shows while a message is still in flight. */
  pending?: boolean;
}

/** Memoized: a bubble whose text and time did not change keeps its rendered markdown. */
export const UserBubble = memo(function UserBubble({ text, time, pending, onOpenExternal, onOpenFile }: UserBubbleProps): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [tapped, setTapped] = useState(false);
  const foldable = isTruncated(text);
  const body = foldable && !expanded ? truncatedMarkdown(text) : text;
  return (
    <div class={`row row--user${tapped ? " row--tapped" : ""}`}>
      {/* The HUD puts a user bubble's time on its left, so the bubble itself
          stays flush with the right edge (PickyBubbleTimestampAccessory). */}
      {pending ? (
        <div class="sendtime sendtime--pinned">
          <Clock />
          <span class="sr-only">{t("common.sending")}</span>
        </div>
      ) : (
        <div class="sendtime">{time ?? ""}</div>
      )}
      <div class="bubble bubble--user" onClick={() => setTapped((value) => !value)}>
        <Markdown text={body} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />
        {foldable ? (
          <button
            class="bubble-expand"
            type="button"
            onClick={(event: MouseEvent) => {
              event.stopPropagation();
              setExpanded((value) => !value);
            }}
          >
            <span>{expanded ? t("common.collapse") : t("common.showMore")}</span>
            {expanded ? <ChevronUp /> : <ChevronDownSmall />}
          </button>
        ) : null}
      </div>
    </div>
  );
});

export interface ScreenContextThumbnailsProps {
  screenContext: PickyScreenContextAttachment;
  fileUrl: (path: string) => string;
  onOpen: (path: string) => void;
}

/**
 * The screenshots sent with a user message, under its bubble
 * (PickyScreenContextThumbnailsView.swift). A tap opens the image. The other
 * details stay behind a small info button, the phone's stand-in for the HUD's
 * hover-only one. Screenshots live in a temporary folder on the Mac, so one
 * that fails to load is dropped, and the row disappears with the last one.
 */
export function ScreenContextThumbnails({ screenContext, fileUrl, onOpen }: ScreenContextThumbnailsProps): JSX.Element | null {
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [showsDetails, setShowsDetails] = useState(false);
  const shots = screenContext.screenshots.filter((shot) => !missing.has(shot.path));
  if (shots.length === 0) return null;
  const multi = shots.length > 1;
  return (
    <div class="row row--user screen-context">
      <div class="screen-context-body">
        <div class="screen-context-thumbs">
          {shots.map((shot, index) => (
            <div class="screen-context-cell" key={shot.path}>
              <button class={`screen-context-thumb${multi ? " is-multi" : ""}`} type="button" onClick={() => onOpen(shot.path)}>
                <img
                  src={fileUrl(shot.path)}
                  alt=""
                  onError={() => setMissing((held) => new Set([...held, shot.path]))}
                />
                <span class="sr-only">{t("hud.screenContext.thumbnail.accessibilityLabel", screenName(shot))}</span>
              </button>
              {index === shots.length - 1 ? (
                <button
                  class="screen-context-info"
                  type="button"
                  aria-expanded={showsDetails}
                  onClick={() => setShowsDetails((value) => !value)}
                >
                  <InfoCircleFill />
                  <span class="sr-only">{t("hud.screenContext.showDetails")}</span>
                </button>
              ) : null}
            </div>
          ))}
        </div>
        {showsDetails ? (
          <div class="screen-context-details">
            <div class="screen-context-details-title">{t("hud.screenContext.details.title")}</div>
            <dl>
              {screenContextRows(screenContext, locale()).map((row) => (
                <div class="screen-context-details-row" key={row.label}>
                  <dt>{row.label}</dt>
                  <dd class={row.clamp === 2 ? "is-clamped-2" : "is-clamped-3"}>{row.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What a user message was written about (an inbox item, a meeting), under its bubble
 * (PickyMessageReferenceLineView.swift). The phone has no inbox or meeting page to open, so it is
 * a plain line: the page's icon and the title as it was when the message was sent.
 */
export function MessageReferenceLine({ reference, kind }: { reference: PickyInboxItemReference | PickyMeetingReference; kind: "inbox" | "meeting" }): JSX.Element {
  return (
    <div class="row row--user inbox-reference">
      <div class="inbox-reference-body">
        {kind === "inbox" ? <Envelope /> : <Waveform size={11} />}
        <span class="inbox-reference-title">{reference.title}</span>
      </div>
    </div>
  );
}

export interface AgentBubbleProps extends LinkHandlers {
  text: string;
  time: string | null;
  onOpenAsReport?: () => void;
}

/** Memoized like `UserBubble`. */
export const AgentBubble = memo(function AgentBubble({ text, time, onOpenAsReport, onOpenExternal, onOpenFile }: AgentBubbleProps): JSX.Element {
  const [tapped, setTapped] = useState(false);
  return (
    <div class={`row row--agent${tapped ? " row--tapped" : ""}`}>
      <div class="bubble bubble--agent" onClick={() => setTapped((value) => !value)}>
        <Markdown text={text} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />
        {onOpenAsReport ? (
          <button
            class="open-report"
            type="button"
            onClick={(event: MouseEvent) => {
              event.stopPropagation();
              onOpenAsReport();
            }}
          >
            <OpenReport />
            <span class="sr-only">{t("hud.message.openReport.help")}</span>
          </button>
        ) : null}
      </div>
      <div class="sendtime">{time ?? ""}</div>
    </div>
  );
});

/** A queued steer or follow-up: a dimmed user bubble with its own link row. */
export interface PendingQueueRowProps {
  text: string;
  /** Follow-ups can be edited in the composer, like the HUD. */
  onEdit?: () => void;
  onRemove: () => void;
  onSendNow?: () => void;
}

export function PendingQueueRow({ text, onEdit, onRemove, onSendNow }: PendingQueueRowProps): JSX.Element {
  return (
    <div class="steer">
      <span class="sr-only">{t("hud.queue.pending.steer")}</span>
      <div class="row row--user">
        <div class="sendtime sendtime--pinned" aria-hidden="true">
          <Clock />
        </div>
        <div class="bubble bubble--user">
          <p>{text}</p>
        </div>
      </div>
      <div class="steer-links">
        {onSendNow ? (
          <>
            <button type="button" onClick={onSendNow}>
              {t("hud.scheduled.row.sendNow")}
            </button>
            <span aria-hidden="true">·</span>
          </>
        ) : null}
        {onEdit ? (
          <>
            <button type="button" onClick={onEdit}>
              {t("hud.queue.steer.edit.short")}
            </button>
            <span aria-hidden="true">·</span>
          </>
        ) : null}
        <button type="button" onClick={onRemove}>
          {t("hud.queue.steer.cancel")}
        </button>
      </div>
    </div>
  );
}

export interface ScheduledRowProps {
  text: string;
  /** "5분 후" style title plus the absolute time. */
  when: string;
  onEdit: () => void;
  onCancel: () => void;
  onSendNow: () => void;
}

export function ScheduledRow({ text, when, onEdit, onCancel, onSendNow }: ScheduledRowProps): JSX.Element {
  return (
    <div class="scheduled-row">
      <span class="sr-only">{t("hud.scheduled.accessibilityLabel")}</span>
      <div class="row row--user">
        <div class="sendtime sendtime--pinned" aria-hidden="true">
          <Clock />
        </div>
        <div class="bubble bubble--user">
          <p>{text}</p>
        </div>
      </div>
      <div class="queue-row-links">
        <span class="scheduled-when">{when}</span>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={onSendNow}>
          {t("hud.scheduled.row.sendNow")}
        </button>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={onEdit}>
          {t("hud.scheduled.row.edit")}
        </button>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={onCancel}>
          {t("hud.scheduled.row.delete")}
        </button>
      </div>
    </div>
  );
}

export interface CronRunRowProps {
  /** Job name; the prompt itself stays in Cron's files. */
  name: string;
  /** "20시간 후 · 10월 28일 (수) 오후 4:37". */
  when: string;
  /** "매일 09:00" or "한 번만 실행". */
  rule: string;
}

/**
 * A session Cron run that will reach this Pickle. It sits with the timed
 * messages because both are input arriving at a set time, but it is read-only:
 * Cron owns the job, and the Mac's Hub calendar is where it is managed.
 */
export function CronRunRow({ name, when, rule }: CronRunRowProps): JSX.Element {
  return (
    <div class="scheduled-row cron-run-row">
      <span class="sr-only">{t("hub.plugins.card.cronMeta")}</span>
      <div class="row row--user">
        <div class="sendtime sendtime--pinned" aria-hidden="true">
          <Clock />
        </div>
        <div class="bubble bubble--user cron-run-bubble">
          <p>{name}</p>
        </div>
      </div>
      <div class="queue-row-links">
        <span class="scheduled-when">{when}</span>
        <span aria-hidden="true">·</span>
        <span>{rule}</span>
      </div>
    </div>
  );
}

export interface ActivitySummaryProps {
  /** "19분 동안 완료" style label, or plain "완료" when the turn has no leading user message. */
  label: string;
  counts: Array<{ category: ActivityCategory; count: number }>;
}

// Literal keys let the PWA build include these shared catalog strings.
const ACTIVITY_LABEL_KEY = {
  read: "hud.activity.category.read",
  bash: "hud.activity.category.bash",
  edit: "hud.activity.category.edit",
  write: "hud.activity.category.write",
  todo: "hud.activity.category.todo",
  subagent: "hud.activity.category.subagent",
  other: "hud.activity.category.other",
} satisfies Record<ActivityCategory, string>;

/** Collapsed by default; a tap expands the per-category grid, as hovering does on the Mac. */
export function ActivitySummary({ label, counts }: ActivitySummaryProps): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  return (
    <div class={`activity${expanded ? " activity--expanded" : ""}`}>
      <button class="activity-head" type="button" onClick={() => setExpanded((value) => !value)}>
        <span class="activity-title">{label}</span>
        <ChevronRight size={10} />
      </button>
      {expanded ? (
        <div class="activity-grid">
          {counts.map((entry) => (
            <div key={entry.category}>
              <span class="k">{t(ACTIVITY_LABEL_KEY[entry.category])}</span>
              <span class="v">{entry.count}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export interface PresenceRowProps {
  presence: Presence;
  now: number;
}

export function PresenceRow({ presence, now }: PresenceRowProps): JSX.Element {
  const [tapped, setTapped] = useState(false);
  const elapsed = elapsedText(presence.startedAt, now);
  const waiting = presence.phase === "waitingForInput";
  return (
    <div
      class={`presence${waiting ? " presence--waiting" : ""}${tapped ? " presence--tapped" : ""}`}
      onClick={() => setTapped((value) => !value)}
    >
      <div class="presence-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div class="presence-text">
        <span class="presence-title">{t(presenceTitleKey(presence.phase))}</span>
        {presence.detail ? (
          <>
            <span class="presence-sep" aria-hidden="true">
              ·
            </span>
            <span class="presence-detail" title={presence.detailHelp ?? presence.detail}>
              {presence.detail}
            </span>
          </>
        ) : null}
      </div>
      {waiting ? null : <span class="presence-elapsed">{elapsed ?? ""}</span>}
    </div>
  );
}

export interface ToolImageBubbleProps {
  toolImage: PickyToolImage;
  /** Thumbnail URL from the gateway; the journal keeps only the Mac-local path. */
  src: string;
  onOpen: () => void;
}

export function ToolImageBubble({ toolImage, src, onOpen }: ToolImageBubbleProps): JSX.Element {
  const [missing, setMissing] = useState(false);
  const name = fileName(toolImage.path);
  return (
    <div class="row row--agent">
      <div class="tool-image">
        <div class="tool-image-caption">
          <Photo />
          <span class="tool-image-name">{name}</span>
        </div>
        {missing ? (
          <div class="tool-image-missing">
            <PhotoMissing />
            <span>{t("hud.toolImage.missing")}</span>
          </div>
        ) : (
          <button class="tool-image-thumb" type="button" onClick={onOpen}>
            <img src={src} alt="" onError={() => setMissing(true)} />
            <span class="sr-only">{t("hud.toolImage.accessibilityLabel", name)}</span>
          </button>
        )}
      </div>
    </div>
  );
}

export function SubagentRuns({ runs }: { runs: PickySubagentRun[] }): JSX.Element | null {
  if (runs.length === 0) return null;
  const done = runs.filter((run) => run.status !== "running").length;
  return (
    <div class="subagents">
      <div class="subagents-head">
        {runs.length === 1
          ? t("hud.subagent.header.one", done, runs.length)
          : t("hud.subagent.header", runs.length, done, runs.length)}
      </div>
      {runs.map((run) => (
        <div class="subagent-row" key={run.runId}>
          <span class="subagent-name">{run.agent}</span>
          <span class="subagent-task">{run.displayTask ?? run.task}</span>
          <span class={`subagent-status${run.status === "running" ? " is-running" : run.status === "error" ? " is-error" : ""}`}>
            {t(
              run.status === "running"
                ? "hud.subagent.status.running"
                : run.status === "error"
                  ? "hud.subagent.status.error"
                  : "hud.subagent.status.done",
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
