/**
 * Transcript bubbles, ported from Picky/HUD/Conversation/Bubbles/.
 *
 * Hover-only HUD details (send time, open-as-report, elapsed time) appear on
 * tap here: a phone has no hover. The tapped row keeps the HUD's visual, so a
 * capture of either side lines up.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";

import { memo } from "../../ui/memo";

import type { PickyScreenContextAttachment, PickyToolImage } from "../../../../src/protocol";
import type { PickyInboxItemReference } from "../../../../src/protocol-inbox-item";
import type { PickyMeetingReference } from "../../../../src/protocol-meeting-reference";
import { Markdown } from "../markdown/Markdown";
import { fileName } from "../format";
import { knownImageBox, rememberImageBox, toolImageDisplaySize } from "../image-box";
import { useImageResize } from "../image-hold";
import { locale, t } from "../i18n";
import type { ActivityCategory } from "../policy/message";
import { isTruncated, truncatedMarkdown } from "../policy/message";
import type { Presence } from "../policy/presence";
import { elapsedText, presenceTitle } from "../policy/presence";
import { screenContextRows, screenName } from "../policy/screen-context";
import type { UserBubbleHeaderKind } from "../policy/user-message";
import { BubbleActions } from "./BubbleActions";
import { Bolt, ExclamationCircle, SlashCircle } from "./transcript-icons";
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
    <div class="date-divider" role="heading" aria-level={2}>
      <span>{title}</span>
    </div>
  );
}

interface LinkHandlers {
  onOpenExternal?: (url: string) => void;
  onOpenFile?: (path: string) => void;
}

export interface UserBubbleProps extends LinkHandlers {
  /** The body while folded; the same text as `expanded` when nothing folds. */
  folded: string;
  expanded: string;
  /** Offers "더 보기". */
  foldable: boolean;
  /** The slash command or skill the message invoked, above the body. */
  headerKind?: UserBubbleHeaderKind | undefined;
  headerTitle?: string | undefined;
  /** The main agent sent this on the user's behalf. */
  fromMainAgent?: boolean | undefined;
  /** A Pi extension (the terminal) sent this. */
  fromPiExtension?: boolean | undefined;
  /** Send time, shown on tap. `null` keeps the slot empty. */
  time: string | null;
  /** `true` draws the clock pin the HUD shows while a message is still in flight. */
  pending?: boolean;
  /** The text Copy puts on the clipboard; `null` offers no Copy. */
  actionText?: string | null | undefined;
  /** Puts the message back in the composer to edit and send again. */
  onReuseText?: (() => void) | undefined;
  /** Quotes the message in the composer to reply to it. */
  onReply?: (() => void) | undefined;
  onOpenAsReport?: (() => void) | undefined;
}

/** A plain body: it folds when long and has no chip. Main-room messages and queued input use this. */
export function plainUserBody(text: string): Pick<UserBubbleProps, "folded" | "expanded" | "foldable"> {
  return { folded: isTruncated(text) ? truncatedMarkdown(text) : text, expanded: text, foldable: isTruncated(text) };
}

function headerIcon(kind: UserBubbleHeaderKind): JSX.Element {
  switch (kind) {
    case "skill":
      return <Bolt />;
    case "command":
      return <SlashCircle />;
    case "failedCommand":
      return <ExclamationCircle />;
  }
}

function headerMetaKey(kind: UserBubbleHeaderKind): string {
  switch (kind) {
    case "skill":
      return "hud.userBubble.meta.skill";
    case "command":
      return "hud.userBubble.meta.command";
    case "failedCommand":
      return "hud.command.failed";
  }
}

/** Memoized: a bubble whose text and time did not change keeps its rendered markdown. */
export const UserBubble = memo(function UserBubble({
  folded,
  expanded: expandedBody,
  foldable,
  headerKind,
  headerTitle,
  fromMainAgent,
  fromPiExtension,
  time,
  pending,
  actionText,
  onReuseText,
  onReply,
  onOpenAsReport,
  onOpenExternal,
  onOpenFile,
}: UserBubbleProps): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [tapped, setTapped] = useState(false);
  const body = foldable && !expanded ? folded : expandedBody;
  return (
    <div class="bubble-unit">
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
        <div class={`bubble bubble--user${fromPiExtension ? " bubble--pi" : ""}`} onClick={() => setTapped((value) => !value)}>
          {fromMainAgent ? <div class="bubble-origin">{t("hud.message.fromMainAgent")}</div> : null}
          {headerKind ? (
            <div class={`bubble-chip is-${headerKind}`}>
              {headerIcon(headerKind)}
              <span class="bubble-chip-name">{headerTitle}</span>
              <span class="bubble-chip-meta">{t(headerMetaKey(headerKind))}</span>
            </div>
          ) : null}
          {body.length > 0 ? <Markdown text={body} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} /> : null}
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
      <BubbleActions open={tapped} side="user" text={actionText ?? null} onReuseText={onReuseText} onReply={onReply} onOpenAsReport={onOpenAsReport} />
    </div>
  );
});

export interface ScreenContextThumbnailsProps {
  screenContext: PickyScreenContextAttachment;
  fileUrl: (path: string) => string;
  onOpen: (path: string) => void;
  /**
   * What the images are: screens that went with a sent message, screens a waiting message will send, or image files
   * attached to one. Files have no screen details: no info button, and each is named by its file.
   */
  kind?: "sent" | "waiting" | "files";
}

function thumbnailLabel(kind: NonNullable<ScreenContextThumbnailsProps["kind"]>, shot: PickyScreenContextAttachment["screenshots"][number]): string {
  if (kind === "files") return t("hud.scheduled.row.image.accessibilityLabel", shot.path.slice(shot.path.lastIndexOf("/") + 1));
  return kind === "waiting" ? t("hud.scheduled.row.screen.accessibilityLabel", screenName(shot)) : t("hud.screenContext.thumbnail.accessibilityLabel", screenName(shot));
}

/**
 * The screenshots sent with a user message, under its bubble
 * (PickyScreenContextThumbnailsView.swift). A tap opens the image. The other
 * details stay behind a small info button, the phone's stand-in for the HUD's
 * hover-only one. Screenshots live in a temporary folder on the Mac, so one
 * that fails to load is dropped, and the row disappears with the last one.
 */
export function ScreenContextThumbnails({ screenContext, fileUrl, onOpen, kind = "sent" }: ScreenContextThumbnailsProps): JSX.Element | null {
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [showsDetails, setShowsDetails] = useState(false);
  const resize = useImageResize();
  const shots = screenContext.screenshots.filter((shot) => !missing.has(shot.path));
  if (shots.length === 0) return null;
  const multi = shots.length > 1;
  return (
    <div class="row row--user screen-context">
      <div class="screen-context-body">
        <div class="screen-context-thumbs">
          {shots.map((shot, index) => {
            const src = fileUrl(shot.path);
            const box = knownImageBox(src, { width: shot.widthInPixels, height: shot.heightInPixels });
            return (
            <div class="screen-context-cell" key={shot.path}>
              <button class={`screen-context-thumb${multi ? " is-multi" : ""}`} type="button" onClick={() => onOpen(shot.path)}>
                {/* Lazy, with the screenshot's own size reserved, so a long room does not fetch every image at once. */}
                <img
                  src={src}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  width={box?.width}
                  height={box?.height}
                  class={box ? undefined : "is-unsized"}
                  onLoad={(event) => {
                    if (box) return;
                    const image = event.currentTarget;
                    resize(image, () => rememberImageBox(src, image));
                  }}
                  onError={(event) => resize(event.currentTarget, () => setMissing((held) => new Set([...held, shot.path])))}
                />
                <span class="sr-only">{thumbnailLabel(kind, shot)}</span>
              </button>
              {index === shots.length - 1 && kind !== "files" ? (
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
            );
          })}
        </div>
        {showsDetails ? (
          <div class="screen-context-details">
            <div class="screen-context-details-title">{kind === "waiting" ? t("hud.scheduled.row.screen.detailsTitle") : t("hud.screenContext.details.title")}</div>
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
  /** Shows the report button on the bubble and in its tap actions. */
  onOpenAsReport?: (() => void) | undefined;
  /** Offers Copy under the tapped bubble; `false` for a placeholder that is not the message. */
  copyable?: boolean | undefined;
  /** Quotes the message in the composer to reply to it. */
  onReply?: (() => void) | undefined;
}

/** Memoized like `UserBubble`. */
export const AgentBubble = memo(function AgentBubble({
  text,
  time,
  onOpenAsReport,
  copyable = true,
  onReply,
  onOpenExternal,
  onOpenFile,
}: AgentBubbleProps): JSX.Element {
  const [tapped, setTapped] = useState(false);
  return (
    <div class="bubble-unit">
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
      <BubbleActions
        open={tapped}
        side="agent"
        text={copyable && text.trim().length > 0 ? text : null}
        onReply={onReply}
        shareText={copyable && text.trim().length > 0 ? text : null}
      />
    </div>
  );
});

/** The images a waiting message will send, under its bubble. One that fails to load is dropped; the row's note keeps the count. */
export interface WaitingRowImages {
  screenContext?: PickyScreenContextAttachment | undefined;
  attachedPaths: readonly string[];
  fileUrl: (path: string) => string;
  onOpen: (path: string) => void;
}

function WaitingImageThumbnails({ images }: { images: WaitingRowImages | undefined }): JSX.Element | null {
  if (!images) return null;
  return (
    <>
      {images.screenContext ? <ScreenContextThumbnails kind="waiting" screenContext={images.screenContext} fileUrl={images.fileUrl} onOpen={images.onOpen} /> : null}
      {images.attachedPaths.length > 0 ? (
        <ScreenContextThumbnails kind="files" screenContext={{ screenshots: images.attachedPaths.map((path) => ({ path })) }} fileUrl={images.fileUrl} onOpen={images.onOpen} />
      ) : null}
    </>
  );
}

/** A queued steer or follow-up: a dimmed user bubble with its own link row. */
export interface PendingQueueRowProps {
  text: string;
  /** "이미지 2개": what the message sends besides its words. */
  note?: string | undefined;
  images?: WaitingRowImages | undefined;
  /**
   * Follow-ups can be edited in the composer, like the HUD. `false` means the command failed,
   * so the row says so; a steer's edit withdraws it first, which is the part that can fail.
   */
  onEdit?: () => void | Promise<boolean>;
  /** `false` means the command failed. */
  onRemove: () => void | Promise<boolean>;
  onSendNow?: () => void;
  /**
   * Ask before cancelling (a steer, as in PickyPendingSteerBubbleView): the first tap swaps the
   * links for "전송을 취소할까요? 유지 · 전송 취소", so one stray tap cannot lose the message.
   */
  confirmRemove?: boolean;
}

/** How long a failed cancel stays on the row, as on the Mac. */
const QUEUE_ERROR_DISPLAY_MS = 4000;

export function PendingQueueRow({ text, note, images, onEdit, onRemove, onSendNow, confirmRemove }: PendingQueueRowProps): JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const failTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (failTimer.current !== null) clearTimeout(failTimer.current);
    },
    [],
  );

  // A command that came back `false` leaves its failure on the row for a few seconds.
  async function run(action: () => void | Promise<boolean>): Promise<void> {
    if (working) return;
    setWorking(true);
    setFailed(false);
    let ok: boolean | void = true;
    try {
      ok = await action();
    } finally {
      setWorking(false);
      setConfirming(false);
    }
    if (ok === false) {
      setFailed(true);
      if (failTimer.current !== null) clearTimeout(failTimer.current);
      failTimer.current = setTimeout(() => setFailed(false), QUEUE_ERROR_DISPLAY_MS);
    }
  }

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
      <WaitingImageThumbnails images={images} />
      <div class="steer-links">
        {failed ? (
          <span class="steer-failed" role="status">
            {t("hud.queue.steer.cancel.failed")}
          </span>
        ) : confirming ? (
          <>
            <span class="steer-confirm">{t("hud.queue.steer.cancel.confirm")}</span>
            <span aria-hidden="true">·</span>
            <button type="button" disabled={working} onClick={() => setConfirming(false)}>
              {t("hud.queue.steer.cancel.keep")}
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" class="is-destructive" disabled={working} onClick={() => void run(onRemove)}>
              {t("hud.queue.steer.cancel")}
            </button>
          </>
        ) : (
          <>
            {note ? (
              <>
                <span class="scheduled-when">{note}</span>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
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
                <button type="button" disabled={working} onClick={() => void run(onEdit)}>
                  {t("hud.queue.steer.edit.short")}
                </button>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            <button type="button" disabled={working} onClick={() => (confirmRemove ? setConfirming(true) : void run(onRemove))}>
              {t("hud.queue.steer.cancel")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export interface ScheduledRowProps {
  text: string;
  /** "5분 후" style title plus the absolute time. */
  when: string;
  images?: WaitingRowImages | undefined;
  onEdit: () => void;
  onCancel: () => void;
  onSendNow: () => void;
}

export function ScheduledRow({ text, when, images, onEdit, onCancel, onSendNow }: ScheduledRowProps): JSX.Element {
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
      <WaitingImageThumbnails images={images} />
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
  /**
   * Opens the block's tool history, as a click does on the Mac. Missing where the gateway cannot answer it (an older one):
   * a tap then folds out the count grid, as before.
   */
  onOpen?: (() => void) | undefined;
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

/** Collapsed by default; a tap expands the per-category grid, as hovering does on the Mac, or opens the tool history. */
export function ActivitySummary({ label, counts, onOpen }: ActivitySummaryProps): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  if (onOpen) {
    return (
      <div class="activity activity--opens">
        <button class="activity-head" type="button" aria-haspopup="dialog" title={t("hud.toolHistory.open")} onClick={onOpen}>
          <span class="activity-title">{label}</span>
          <ChevronRight size={10} />
        </button>
      </div>
    );
  }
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
  /**
   * Opens the current request's tool history, as the Mac's work process panel. With it the elapsed time shows at all
   * times (the tap now opens the sheet); without it (an older gateway) a tap shows the elapsed time, as before.
   */
  onOpen?: (() => void) | undefined;
}

export function PresenceRow({ presence, now, onOpen }: PresenceRowProps): JSX.Element {
  const [tapped, setTapped] = useState(false);
  const elapsed = elapsedText(presence.startedAt, now);
  const waiting = presence.phase === "waitingForInput";
  const Row = onOpen ? "button" : "div";
  return (
    <Row
      {...(onOpen ? { type: "button" as const, "aria-haspopup": "dialog" as const, title: t("hud.toolHistory.open") } : {})}
      class={`presence${waiting ? " presence--waiting" : ""}${tapped ? " presence--tapped" : ""}${onOpen ? " presence--opens" : ""}`}
      onClick={onOpen ?? (() => setTapped((value) => !value))}
    >
      {/* Spans only: the row can be a button, which takes phrasing content. Both are flex boxes in room.css. */}
      <span class="presence-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span class="presence-text">
        <span class="presence-title">{presenceTitle(presence)}</span>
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
      </span>
      {waiting ? null : <span class="presence-elapsed">{elapsed ?? ""}</span>}
    </Row>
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
  // An image this page has not seen yet holds a placeholder until it loads (`image-box.ts`).
  const [box, setBox] = useState(() => knownImageBox(src));
  const size = box ? toolImageDisplaySize(box) : undefined;
  const resize = useImageResize();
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
          <button
            class={`tool-image-thumb${size ? "" : " is-loading"}`}
            type="button"
            style={size ? { width: `${size.width}px`, aspectRatio: `${size.width} / ${size.height}` } : undefined}
            onClick={onOpen}
          >
            <img
              src={src}
              alt=""
              loading="lazy"
              decoding="async"
              onLoad={(event) => {
                const image = event.currentTarget;
                rememberImageBox(src, image);
                // The file at a path can be written again with another size.
                if (box?.width === image.naturalWidth && box.height === image.naturalHeight) return;
                resize(image, () => setBox(knownImageBox(src)));
              }}
              onError={(event) => resize(event.currentTarget, () => setMissing(true))}
            />
            <span class="sr-only">{t("hud.toolImage.accessibilityLabel", name)}</span>
          </button>
        )}
      </div>
    </div>
  );
}
