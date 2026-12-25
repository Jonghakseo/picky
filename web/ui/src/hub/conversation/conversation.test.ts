/** The Hub conversation's rules (`PickyHubOnboardingConversationTests`, `PickyMainTaskTests`, `PickyHubLayoutPolicyTests`). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MainDelegationDecision, MainTask } from "@src/features/main-tasks/schema";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale } from "../../i18n";
import { createDraft } from "./draft";
import { isNearEnd, isQuestionInView, messageTime, pickleCardView, roomTask, scrollTarget, showsNextSteps, taskLook, timeline, waitingQuestion, type ConversationMessage, type HandedPickle } from "./model";

const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "UTC";
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});
afterAll(() => { process.env.TZ = zone; });

const start = Date.UTC(2026, 6, 14, 12, 33);
const at = (seconds: number): string => new Date(start + seconds * 1000).toISOString();
const messages = (...roles: ConversationMessage["role"][]): ConversationMessage[] => roles.map((role, index) => ({ id: `m${index}`, role, text: `text ${index}`, createdAt: at(index) }));
const decision = (id: string, seconds: number, part: Partial<MainDelegationDecision> = {}): MainDelegationDecision => ({ id, state: "pending", title: `Title ${id}`, instructions: "x", createdAt: at(seconds), updatedAt: at(seconds), ...part });
const task = (part: Partial<MainTask> = {}): MainTask => ({ id: "t", revision: 1, title: "Task", status: "running", cwd: "/w", readonly: false, instructions: ["one", "two"], createdAt: at(1.5), updatedAt: at(1.5), canStop: true, canResume: false, ...part });

describe("the transcript", () => {
  // parity: P11-222
  it("puts a Task after the answer that announced it, whatever its state becomes", () => {
    const keys = (status: MainTask["status"]) => timeline(messages("user", "assistant", "user", "assistant"), [task({ status })], []).map(({ key }) => key);
    expect(keys("running")).toEqual(["m0", "m1", "task-t", "m2", "m3"]);
    expect(keys("completed")).toEqual(keys("running"));
  });

  // parity: P11-223
  it("reads a Task's report and handoff, and marks each state", () => {
    expect(roomTask(task({ handoff: { decisionId: "d", pickleSessionId: "s" } }))).toMatchObject({ instructions: "one\ntwo", handoffStarted: true, handoffSessionId: "s" });
    const look = (status: MainTask["status"], part: Partial<MainTask> = {}) => taskLook(roomTask(task({ status, ...part }))).tone;
    expect([look("running"), look("waiting"), look("completed"), look("blocked"), look("blocked", { handoff: { decisionId: "d", pickleSessionId: "s" } }), look("failed"), look("cancelled")]).toEqual(["action", "action", "success", "warning", "tertiary", "danger", "tertiary"]);
  });

  // parity: P23-111, P23-112, P23-113, P23-114
  it("has a word, a picture and a colour for every state, also for one it does not know", () => {
    const look = (status: string, part: Partial<MainTask> = {}) => { const { status: word, icon, tone } = taskLook(roomTask(task({ status: status as MainTask["status"], ...part }))); return [word, icon, tone]; };
    expect(["queued", "evaluating", "running", "waiting", "stopping", "completed", "failed", "blocked", "cancelled", "interrupted", "paused"].map((status) => look(status))).toEqual([
      ["Queued", "clock", "tertiary"], ["Running", "gearshape.2", "action"], ["Running", "gearshape.2", "action"], ["Running", "gearshape.2", "action"], ["Stopping", "stop.circle", "action"],
      ["Completed", "checkmark.circle.fill", "success"], ["Failed", "exclamationmark.triangle.fill", "danger"], ["Needs input", "hand.raised.fill", "warning"], ["Stopped", "stop.circle.fill", "tertiary"],
      ["Interrupted", "pause.circle.fill", "warning"], ["Unknown state", "questionmark.circle", "tertiary"],
    ]);
    expect(look("blocked", { handoff: { decisionId: "d", pickleSessionId: "s" } })).toEqual(["Handed to Pickle", "arrow.turn.up.right", "tertiary"]);
  });

  // parity: P23-128
  it("leaves out a question in a state it does not know, and keeps the rest", () => {
    expect(timeline(messages("user"), [task()], [decision("new", 0.5, { state: "delegated" as never }), decision("open", 0.6)]).map(({ key }) => key)).toEqual(["m0", "decision-open", "task-t"]);
  });

  // parity: P11-213
  it("follows new entries only from within 32 points of the end", () => {
    const from = (left: number) => isNearEnd({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 - left });
    expect([from(0), from(32), from(33), from(900)]).toEqual([true, true, false, false]);
  });

  // parity: P11-219
  it("points at the newest open question unless its buttons can be reached", () => {
    const entries = timeline(messages("user", "assistant"), [], [decision("old", 0.5), decision("new", 1.5, { question: "Hand it over?" }), decision("done", 1.7, { state: "task" })]);
    expect(waitingQuestion(entries)).toEqual({ key: "decision-new", text: "Hand it over?" });
    expect(waitingQuestion(timeline([], [], [decision("only", 0)]))?.text).toBe("Title only");
    const inView = (top: number, bottom: number) => isQuestionInView({ top, bottom }, 500);
    expect([inView(100, 200), inView(435, 520), inView(436, 520), inView(-80, 0), inView(-80, 1)]).toEqual([true, true, false, false, true]);
  });

  // parity: P11-214, P12-218
  it("goes to the answer written then, waits for it, or ends at the newest", () => {
    const entries = timeline(messages("user", "assistant", "user", "assistant"), [], []);
    expect(scrollTarget(entries, start + 1000.4, true)).toEqual({ kind: "entry", key: "m1" });
    expect(scrollTarget(entries, start, true)).toEqual({ kind: "end" });
    expect(scrollTarget([], start + 1000, false)).toEqual({ kind: "wait" });
    expect([scrollTarget([], start + 1000, true), scrollTarget(entries, undefined, true)]).toEqual([{ kind: "end" }, { kind: "end" }]);
  });

  // parity: P11-216
  it("names today and yesterday above a message", () => {
    const now = Date.UTC(2026, 6, 14, 20);
    const text = (time: number): string => messageTime(time, now).replaceAll("\u202f", " ");
    expect([text(start), text(start - 86_400_000), text(start - 3 * 86_400_000)]).toEqual(["Today at 12:33 PM", "Yesterday at 12:33 PM", "Jul 11, 2026 at 12:33 PM"]);
    setLocale("ko");
    expect(text(start)).toBe("\uc624\ub298 \uc624\ud6c4 12:33");
    setLocale("en");
  });

  // parity: P12-226, P11-221
  it("suggests a next step only in a first, short conversation", () => {
    const shows = (list: ConversationMessage[], first: number | undefined = start + 1000, decisions: MainDelegationDecision[] = [], tasks: MainTask[] = []) => showsNextSteps(timeline(list, tasks, decisions), first);
    expect(shows(messages("user", "assistant"))).toBe(true);
    expect([showsNextSteps(timeline(messages("user", "assistant"), [], []), undefined), shows([]), shows(messages("user", "assistant", "user", "assistant", "user", "assistant")), shows(messages("user", "assistant"), start + 1000, [decision("d", 1)]), shows(messages("user", "assistant"), start + 1000, [], [task()])]).toEqual([false, false, false, false, false]);
    // A new session never had the first answer.
    expect(shows(messages("user", "assistant"), start + 3_600_000)).toBe(false);
  });
});

describe("the card of a Pickle that got the work", () => {
  const pickle = (part: Partial<HandedPickle>): HandedPickle => ({ title: "Fix it", status: "running", notifies: false, ...part });

  // parity: P12-219, P12-220, P11-229
  it("follows the real Pickle, and says when it cannot", () => {
    expect(pickleCardView(undefined, "Asked for")).toMatchObject({ phase: "unavailable", title: "Asked for", status: "Status unknown", canOpen: false, canNotify: false });
    const running = pickleCardView(pickle({ lastSummary: "half way" }), "x");
    expect([running.status, running.summary, running.canNotify]).toEqual(["Running", undefined, true]);
    expect((["completed", "failed", "blocked"] as const).map((status) => pickleCardView(pickle({ status, lastSummary: " Done. " }), "x").summary)).toEqual(["Done.", "Done.", "Done."]);
    expect((["queued", "waiting_for_input", "blocked", "completed", "cancelled"] as const).map((status) => pickleCardView(pickle({ status }), "x").canNotify)).toEqual([true, true, true, false, false]);
  });
});

describe("the draft", () => {
  // parity: P12-215
  it("stays whole when it is refused, and keeps what was typed since when it is sent", async () => {
    const draft = createDraft("Plan three days");
    draft.reply({ role: "assistant", excerpt: "x" });
    expect(await draft.submit(async () => ({ ok: false, reason: "Finish setup" }))).toEqual({ ok: false, reason: "Finish setup" });
    expect(draft.state.value).toMatchObject({ text: "Plan three days", replyTo: { excerpt: "x" } });
    await draft.submit(async (text) => { draft.setText(`${text} and more`); return { ok: true }; });
    expect([draft.state.value.text, draft.state.value.replyTo]).toEqual(["Plan three days and more", undefined]);
    await draft.submit(async () => ({ ok: true }));
    expect(draft.state.value.text).toBe("");
    draft.setText(" \n");
    expect(await draft.submit(async () => { throw new Error("sent"); })).toBeUndefined();
  });

  // parity: P12-217, P10-205
  it("takes an example in without sending it, after what is there, and once", () => {
    const draft = createDraft();
    draft.insertExample(" Sum up my week ");
    expect([draft.state.value.text, draft.takeFocusRequest(), draft.takeFocusRequest()]).toEqual(["Sum up my week", true, false]);
    draft.setText("Look at this first");
    draft.insertExample("Sum up my week");
    draft.insertExample("Sum up my week");
    expect(draft.state.value.text).toBe("Look at this first\nSum up my week");
    draft.setText("Note\n");
    draft.insertExample("Plan tomorrow");
    expect(draft.state.value.text).toBe("Note\nPlan tomorrow");
    draft.setText("  \n ");
    draft.insertExample("Plan tomorrow");
    expect(draft.state.value.text).toBe("Plan tomorrow");
  });
});
