/** Conversations with a persona (`PickyMeetingHubVirtualTests`, `PickyMeetingHubVirtualFlowTests`). The modal host is real; the test is the Host. */
import { signal } from "@preact/signals";
import { beforeAll, describe, expect, it } from "vitest";
import { setLocale, t } from "../../i18n";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { createModalHost } from "../model/modal-host";
import { whenText } from "./model/format";
import { rowMeta } from "./model/list";
import { canContinue, choiceLine, modeHint, openedDraft, personaInput, personaLimitLine, reconciled, recordingValue, rememberedTalk, startArguments, tooLong, transcriberValue, virtualBanner, virtualHeaderMeta, type StartDraft } from "./model/virtual";
import { at, iso, meeting, NOW, persona } from "./testing";
import type { MeetingsData, MeetingStatus, MeetingSummary, StartArguments } from "./types";
import { createVirtualFlow } from "./virtual-flow";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

const PERSONAS = [persona("devil", "asks for evidence"), persona("cfo", "   ")];
const draft = (part: Partial<StartDraft> = {}): StartDraft => ({ ...openedDraft({ mode: "pushToTalk" }, PERSONAS, true), agenda: "Raise the price?", ...part });
const talk = (status: MeetingStatus, part: Partial<MeetingSummary> = {}): MeetingSummary => meeting("v", { source: "virtual", status, startedAt: iso(at(0, 13)), durationMs: 1_085_000, virtual: { personaName: "Devil", mode: "handsFree" }, actionCounts: { total: 2, open: 2, handing: 0, running: 0, done: 0 }, ...part });

describe("the start sheet", () => {
  // parity: P11-161
  it("starts with an agenda alone, on one line", () => {
    const start = (part: Partial<StartDraft>) => startArguments(draft(part), PERSONAS, true);
    expect(start({ agenda: " Raise\nthe price? ", context: "  notes\n more " })).toEqual({ title: "Raise the price?", savePersona: false, mode: "pushToTalk", context: "notes\n more" });
    expect([start({ agenda: " \n" }), start({ agenda: "x".repeat(301) }), start({ context: "x".repeat(4_001) })]).toEqual([undefined, undefined, undefined]);
    expect(tooLong("x".repeat(312), "agenda")).toBe("Up to 300 characters. This has 312.");
    // The Host counts UTF-16 units, so an emoji is two.
    expect([tooLong("\u{1F44D}".repeat(150), "agenda"), tooLong(`${"\u{1F44D}".repeat(150)}x`, "agenda")]).toEqual([undefined, "Up to 300 characters. This has 301."]);
    expect(start({ mode: "handsFree" })?.mode).toBe("handsFree");
  });

  // parity: P11-160, P11-161, P11-167
  it("needs a description of a written persona, and a name to keep it", () => {
    const start = (part: Partial<StartDraft>, personas = PERSONAS) => startArguments(draft({ choice: { kind: "custom" }, ...part }), personas, true);
    expect([start({}), start({ customDescription: "numbers", savesCustom: true })]).toEqual([undefined, undefined]);
    expect(start({ customDescription: " numbers ", customName: "CFO" })).toMatchObject({ persona: { name: "Counterpart", description: "numbers" }, savePersona: false });
    expect(start({ customDescription: "numbers", savesCustom: true, customName: " CFO " })).toMatchObject({ persona: { name: "CFO" }, savePersona: true });
    const full = Array.from({ length: 50 }, (_, index) => persona(String(index)));
    expect([personaLimitLine(full), personaLimitLine(full.slice(1))]).toEqual(["You can keep up to 50 personas. Delete one to make a new one.", undefined]);
    expect(start({ customDescription: "numbers", savesCustom: true }, full)).toMatchObject({ savePersona: false });
  });

  // parity: P11-158, P11-159
  it("opens on the last choices that still exist and says what they are like", () => {
    const opened = (personaId?: string) => openedDraft({ mode: "handsFree", ...(personaId ? { personaId } : {}) }, PERSONAS, true).choice;
    expect([opened("devil"), opened("gone"), opened()]).toEqual([{ kind: "saved", id: "devil" }, { kind: "picky" }, { kind: "picky" }]);
    expect(reconciled(draft({ choice: { kind: "saved", id: "devil" } }), PERSONAS.slice(1)).choice).toEqual({ kind: "picky" });
    expect([choiceLine({ kind: "picky" }, PERSONAS), choiceLine({ kind: "saved", id: "devil" }, PERSONAS), choiceLine({ kind: "saved", id: "cfo" }, PERSONAS), choiceLine({ kind: "custom" }, PERSONAS)]).toEqual(["Picky talks as itself.", "asks for evidence", undefined, undefined]);
    expect(rememberedTalk({ title: "x", savePersona: false, mode: "handsFree", persona: { name: "a", description: "b" } })).toEqual({ mode: "handsFree" });
  });

  // parity: P11-162
  it("goes by push to talk where the end of speech cannot be heard", () => {
    expect([openedDraft({ mode: "handsFree" }, [], false).mode, startArguments(draft({ mode: "handsFree" }), PERSONAS, false)?.mode]).toEqual(["pushToTalk", "pushToTalk"]);
    expect(new Set([modeHint("handsFree", true), modeHint("pushToTalk", true), modeHint("pushToTalk", false)]).size).toBe(3);
  });

  // parity: P11-168
  it("takes a persona within the Host's limits", () => {
    const input = (part = {}) => personaInput({ name: " Lee ", description: " asks ", opens: "me", feedback: " all ", ...part });
    expect(input()).toEqual({ name: "Lee", description: "asks", opens: "me", feedback: "all" });
    expect([input({ name: " " }), input({ description: "" }), input({ name: "x".repeat(61) }), input({ description: "x".repeat(2_001) }), input({ feedback: "x".repeat(1_001) })]).toEqual(Array(5).fill(undefined));
  });
});

describe("a conversation in the list and the detail", () => {
  // parity: P11-171
  it("names the other side first", () => {
    expect((["recording", "paused", "transcribing", "summarizing", "ready"] as const).map((status) => rowMeta(talk(status)))).toEqual(["Devil \u00b7 In conversation", "Devil \u00b7 Paused", "Devil \u00b7 Summarizing", "Devil \u00b7 Summarizing", "Devil \u00b7 18 min \u00b7 2 to do"]);
    const { virtual: _, ...unnamed } = talk("recording");
    expect(rowMeta(unnamed)).toBe("Picky \u00b7 In conversation");
    expect(virtualHeaderMeta(talk("ready"))).toBe(`${whenText(talk("ready"))} \u00b7 Devil \u00b7 Hands-free`);
  });

  // parity: P11-172
  it("counts up while it runs and says why it paused", () => {
    expect([virtualBanner(talk("recording"), NOW), virtualBanner(talk("recording"), NOW, 5_000), virtualBanner(talk("paused"), NOW), virtualBanner(talk("paused", { virtual: { personaName: "x", mode: "handsFree", pausedBySilence: true } }), NOW), virtualBanner(talk("ready"), NOW)])
      .toEqual(["In conversation \u00b7 1:00:00", "In conversation \u00b7 00:05", "The conversation is paused.", "Paused after 5 minutes of silence.", undefined]);
    const failed = (failure: string) => virtualBanner(talk("failed", { failure }), NOW);
    expect(failed("Microphone access is off for Picky. Turn it on in System Settings > Privacy & Security > Microphone, then record again.")).toBe(t("hub.meetings.virtual.failure.microphone"));
    expect(failed("The meeting has no transcript to summarize.")).toBe("Couldn't finish this conversation.");
  });

  // parity: P11-064, P11-143
  it("can go on once it ended, and says who wrote what", () => {
    expect([talk("ready"), talk("failed"), talk("recording"), meeting("r")].map(canContinue)).toEqual([true, true, false, false]);
    expect([transcriberValue("handsFree"), transcriberValue("pushToTalk"), recordingValue(9_856_000), recordingValue(0)]).toEqual(["Apple (this Mac)", "Same as voice input", "Both voices \u00b7 9.9 MB", "None"]);
  });
});

describe("its dialogs", () => {
  const OPTIONS: StartArguments = { title: "Interview", savePersona: false, mode: "pushToTalk" };
  const refusal = { code: "meetingRecordingBusy" };
  function rig(personas = PERSONAS) {
    const modals = createModalHost();
    const data = signal<MeetingsData>({ meetings: [], personas, briefingPosts: {}, remembered: { mode: "pushToTalk" }, hasHandsFree: true });
    const asked: { name: string; answer: (failure?: { code: string }) => void }[] = [];
    const ask = <Value,>(name: string, value: Value) => () => new Promise<Value>((resolve, reject) => asked.push({ name, answer: (failure) => (failure ? reject(failure) : resolve(value)) }));
    const page = { started: [] as string[], notices: [] as string[], remembered: [] as unknown[] };
    const flow = createVirtualFlow({
      modals, data, actions: { startVirtual: ask("start", { meetingId: "v1" }), savePersona: ask("save", undefined), deletePersona: ask("delete", undefined), remember: (talked) => page.remembered.push(talked) },
      onStarted: (id) => page.started.push(id), onNotice: (message) => page.notices.push(message),
    });
    return { modals, data, asked, page, flow, shown: () => modals.presentation.peek()?.label };
  }
  const [START, LIST] = ["Meeting with Picky", "Personas"];

  // parity: P11-165
  it("go back one step, and the sheet keeps what was typed", () => {
    const { modals, flow, shown } = rig();
    const opened = flow.open();
    opened.value.value = { ...opened.value.peek(), agenda: "Interview", context: "a link" };
    const seen: (string | undefined)[] = [];
    flow.manage(opened);
    flow.edit(PERSONAS[0], opened);
    for (const step of [() => undefined, () => modals.requestDismiss(), () => flow.askDelete(PERSONAS[0]!, opened), () => modals.requestDismiss(), () => modals.requestDismiss()]) { step(); seen.push(shown()); }
    expect(seen).toEqual(["Edit Persona", LIST, "Delete 'devil'?", LIST, START]);
    expect(opened.value.peek()).toMatchObject({ agenda: "Interview", context: "a link" });
    modals.requestDismiss();
    expect(shown()).toBeUndefined();
  });

  // parity: P11-163
  it("close the sheet when the conversation began, not a dialog opened since", async () => {
    const { modals, flow, asked, page, shown } = rig();
    const opened = flow.open();
    const running = flow.start({ ...OPTIONS, personaId: "devil" }, opened);
    void flow.start(OPTIONS, opened);
    expect([asked.length, opened.isStarting.peek()]).toEqual([1, true]);
    modals.requestDismiss();
    modals.present({ label: "Other", content: () => null });
    asked[0]!.answer();
    await running;
    expect([page.started, shown(), page.remembered, opened.isStarting.peek()]).toEqual([["v1"], "Other", [{ personaId: "devil", mode: "pushToTalk" }], false]);
  });

  // parity: P11-164
  it("say a refusal in the sheet, or on the page when the sheet is gone", async () => {
    for (const closes of [false, true]) {
      const { modals, flow, asked, page, shown } = rig();
      const opened = flow.open();
      const running = flow.start(OPTIONS, opened);
      if (closes) modals.requestDismiss();
      asked[0]!.answer(refusal);
      await running;
      expect([opened.failure.peek(), page.notices, shown()]).toEqual(["Another meeting is recording.", closes ? ["Another meeting is recording."] : [], closes ? undefined : START]);
    }
  });

  // parity: P11-158, P11-165
  it("keep the list shut while a start is on its way, and forget a deleted persona", () => {
    const { data, flow, shown } = rig();
    data.value = { ...data.value, remembered: { mode: "pushToTalk", personaId: "devil" } };
    const opened = flow.open();
    expect(opened.value.peek().choice).toEqual({ kind: "saved", id: "devil" });
    data.value = { ...data.value, personas: [] };
    flow.open(opened);
    expect(opened.value.peek().choice).toEqual({ kind: "picky" });
    void flow.start(OPTIONS, opened);
    flow.manage(opened);
    expect(shown()).toBe(START);
  });

  // parity: P11-169
  it("say a failed save where the user is", async () => {
    const failure = "Couldn't save the persona. Try again.";
    for (const steps of [0, 1, 3]) {
      const { modals, flow, asked, page } = rig();
      const opened = flow.open();
      flow.manage(opened);
      const saving = flow.edit(PERSONAS[0], opened)({ name: "a", description: "b" });
      for (let step = 0; step < steps; step += 1) modals.requestDismiss();
      asked[0]!.answer(refusal);
      expect(await saving).toBe(false);
      // In the editor itself, in the list, or on the page.
      expect([opened.personaFailure.peek(), page.notices]).toEqual([steps === 0 ? undefined : failure, steps === 3 ? [failure] : []]);
    }
  });

  // parity: P11-170
  it("delete once, and stay until it is answered", async () => {
    const { modals, flow, asked, page, shown } = rig();
    const opened = flow.open();
    flow.manage(opened);
    const run = flow.askDelete(PERSONAS[0]!, opened);
    const deleting = run();
    void run();
    modals.requestDismiss();
    expect([asked.length, shown()]).toEqual([1, "Delete 'devil'?"]);
    asked[0]!.answer({ code: "meetingsUnavailable" });
    await deleting;
    expect([shown(), opened.personaFailure.peek(), page.notices]).toEqual([LIST, "Meetings aren't available right now.", []]);
  });
});
