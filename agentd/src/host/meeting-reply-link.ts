import type { MeetingReplier } from "../domain/meeting.js";
import type { PrimaryClientLink } from "./primary-client-link.js";

/**
 * The Host's way to the primary's conversation model for virtual meetings (docs/virtual-meeting-implementation.md, unit T2). The Host
 * has no model of its own: its client link to the primary sends `replyVirtualMeeting`, hands over each `virtualMeetingReplySentence`
 * as it arrives, and settles on `virtualMeetingReplyResult` (`PrimaryClientLink.replyVirtualMeeting`). Aborting the signal sends
 * `cancelVirtualMeetingReply`, which stops the model call in the primary. It rejects when the primary is not reachable.
 */
export function createMeetingReplier(link: Pick<PrimaryClientLink, "replyVirtualMeeting">): MeetingReplier {
  return { reply: (request, onSentence, signal) => link.replyVirtualMeeting(request, onSentence, signal) };
}
