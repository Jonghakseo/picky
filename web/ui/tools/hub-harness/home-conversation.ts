/** The main conversation on fixture data: the one of the Mac's render gallery. */
import { signal } from "@preact/signals";
import type { ConversationActions, ConversationData } from "../../src/hub/conversation/ConversationPage";
import { createDraft } from "../../src/hub/conversation/draft";
import { recorded } from "./fixture";

const at = (seconds: number): string => new Date((1_784_000_000 + seconds) * 1000).toISOString();
export const conversation = signal<ConversationData>({
  isLoaded: true, isResetting: false, notificationsBlocked: false, pickles: {}, resumeCommand: "cd '/tmp/hub-gallery' && pi --session '/tmp/hub-gallery.jsonl'",
  messages: [
    { id: "m0", role: "user", text: "What did we decide about the rollout?", createdAt: at(0), meeting: { id: "m_gallery01", title: "Weekly product sync" } },
    { id: "m1", role: "assistant", text: "You agreed to ship the beta on Thursday and keep the old flow behind a flag.", createdAt: at(60) },
    { id: "m2", role: "user", text: "Find out why the monthly report fails.", createdAt: at(120), inboxItem: { id: "inbox-gallery-report", title: "Monthly report failed overnight" } },
    { id: "m3", role: "assistant", text: "Running the report now. I'll tell you what I find.", createdAt: at(128) },
    { id: "m4", role: "assistant", text: "A code bug applies the 10% discount ten times, so the report stops on a negative total.", createdAt: at(190) },
  ],
  tasks: [{
    id: "report", revision: 1, title: "Check the monthly report", status: "blocked", cwd: "/Users/you/shop", readonly: false, instructions: ["Run scripts/monthly_report.py and find out why it fails."], createdAt: at(125), updatedAt: at(189), revisionStartedAt: at(125), tier: "balanced",
    report: { status: "blocked", summary: "pricing.py applies the discount percent as a multiplier.", artifacts: [], verification: ["python3 scripts/monthly_report.py: ValueError"], blockers: [], escalation: "production_code" }, canStop: false, canResume: false,
  }],
  decisions: [{ id: "fix", state: "pending", title: "Fix the discount math and rerun the report", instructions: "Fix pricing.py.", question: "Hand the discount fix to a Pickle?", createdAt: at(190.5), updatedAt: at(190.5), fromTaskId: "report" }],
});
export const changeConversation = (part: Partial<ConversationData>): void => { conversation.value = { ...conversation.value, ...part }; };
export const longConversation = (count: number): ConversationData["messages"] => Array.from({ length: count }, (_, index) => ({ id: `l${index}`, role: index % 2 ? "assistant" as const : "user" as const, text: `Line ${index}. ${"Words that take some room. ".repeat(index % 2 ? 12 : 1)}`, createdAt: at(index * 60) }));

export const draft = createDraft();
export const answersConversation: { sent: { ok: true } | { ok: false; reason: string }; refusal?: string; notify: "ok" | "blocked" | "failed"; delay: number } = { sent: { ok: true }, notify: "ok", delay: 0 };
const later = (): Promise<void> => new Promise((done) => setTimeout(done, answersConversation.delay));
const none = (): void => undefined;
export const conversationActions = recorded<ConversationActions>({
  send: async () => { await later(); return answersConversation.sent; }, newConversation: none, copy: none, openLink: none, openFile: none, openPickle: none, openNotificationSettings: none, recheckNotifications: none, openVoicePractice: none,
  fileUrl: () => "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  controlTask: async () => { await later(); return answersConversation.refusal; }, resolveDelegation: async () => { await later(); return answersConversation.refusal; },
  setNotify: async (id, notifies) => {
    if (answersConversation.notify === "blocked") return { ok: false, reason: "blocked" };
    if (answersConversation.notify === "failed") return { ok: false, reason: "failed", detail: "offline" };
    changeConversation({ pickles: { ...conversation.value.pickles, [id]: { ...conversation.value.pickles[id]!, notifies } } });
    return { ok: true };
  },
}, "conversation.");
