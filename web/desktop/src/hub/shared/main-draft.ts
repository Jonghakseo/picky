/** The unsent message to the main agent, for `host.shared`: the conversation page draws it, other pages put examples in it. */
import { createDraft, type ConversationDraft } from "@ui/hub/conversation/draft";

export const mainDraft = (): ConversationDraft => createDraft();
