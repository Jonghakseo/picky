import type { PickyContextPacket } from "../protocol.js";
import type { PickyGithubActivityReference } from "../protocol-github-activity.js";
import type { PickyInboxItemReference } from "../protocol-inbox-item.js";
import type { PickyMeetingReference } from "../protocol-meeting-reference.js";
import type { PickyReplyReference } from "../protocol-reply-reference.js";

/**
 * The inbox item a user message was written about, or `undefined` when the context packet named
 * none. Recorded on the message so the conversation can show where it started, next to the
 * screen context from `screen-context-attachment.ts`.
 */
export function inboxItemReference(context: PickyContextPacket | undefined): PickyInboxItemReference | undefined {
  return context?.inboxItem;
}

/**
 * The pull request activity a Host hand-off carried, or `undefined` when the context packet named none. Recorded on the user
 * message so the conversation can draw a short line in place of the instruction text the model reads.
 */
export function githubActivityReference(context: PickyContextPacket | undefined): PickyGithubActivityReference | undefined {
  return context?.githubActivity;
}

/**
 * The meeting a user message asks about, or `undefined` when the context packet named none. Recorded on the
 * main agent's message so the conversation draws the meeting as a line under the bubble.
 */
export function meetingReference(context: PickyContextPacket | undefined): PickyMeetingReference | undefined {
  return context?.meeting;
}

/**
 * The earlier message a user message replies to, or `undefined` when the context packet named none. Recorded on the message so the
 * conversation can draw the excerpt above the bubble; the model reads it from the prompt's `## Replying to` section.
 */
export function replyReference(context: PickyContextPacket | undefined): PickyReplyReference | undefined {
  return context?.replyTo;
}
