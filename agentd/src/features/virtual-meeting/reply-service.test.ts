import { describe, expect, it } from "vitest";
import type { MeetingReplyRequest } from "../../domain/meeting.js";
import type { RuntimeStreamMessage, RuntimeTextStreamer } from "../../runtime/types.js";
import { OPENING_CUE } from "./prompt.js";
import { mockVirtualMeetingStreamer } from "./mock-streamer.js";
import { VirtualMeetingReplyService } from "./reply-service.js";

interface StreamCall {
  system: string;
  messages: readonly RuntimeStreamMessage[];
  signal?: AbortSignal;
  cacheKey?: string;
}

/** A model that writes `reply` in pieces of four characters and records what it was asked. */
function scriptedStreamer(reply: string | ((call: StreamCall) => Promise<void>), calls: StreamCall[] = []): RuntimeTextStreamer {
  return {
    async stream(input, onText) {
      const call: StreamCall = { system: input.system, messages: input.messages, ...(input.signal ? { signal: input.signal } : {}), ...(input.cacheKey ? { cacheKey: input.cacheKey } : {}) };
      calls.push(call);
      if (typeof reply === "function") return await reply(call);
      for (let index = 0; index < reply.length; index += 4) onText(reply.slice(index, index + 4));
    },
  };
}

const REQUEST: MeetingReplyRequest = {
  meetingId: "meeting-1",
  title: "Pro 요금제 가격 인상",
  persona: { name: "악마의 대변인", description: "내 주장에 반대 입장을 맡아 근거를 요구한다." },
  mode: "pushToTalk",
  history: [{ speaker: "me", text: "가격을 15달러로 올려도 이탈은 크지 않을 거예요." }],
  opening: false,
};

async function collect(service: VirtualMeetingReplyService, request: MeetingReplyRequest, signal?: AbortSignal): Promise<string[]> {
  const sentences: string[] = [];
  await service.reply(request, (text) => sentences.push(text), signal);
  return sentences;
}

describe("a virtual meeting's reply", () => {
  it("hands over each sentence as soon as the model finishes it, before the reply is complete", async () => {
    let release!: () => void;
    let written!: () => void;
    const firstWritten = new Promise<void>((resolve) => { written = resolve; });
    const service = new VirtualMeetingReplyService({
      streamer: {
        async stream(_input, onText) {
          onText("그 근거가 뭔가요? ");
          written();
          await new Promise<void>((resolve) => { release = resolve; });
          onText("지난 분기 이탈률부터 보죠.");
        },
      },
    });
    const sentences: string[] = [];
    const done = service.reply(REQUEST, (text) => sentences.push(text));
    await firstWritten;
    expect(sentences).toEqual(["그 근거가 뭔가요?"]);
    release();
    await done;
    expect(sentences).toEqual(["그 근거가 뭔가요?", "지난 분기 이탈률부터 보죠."]);
  });

  it("starts with the user's line and names the persona, its role, the agenda, and the talk rules in the system prompt", async () => {
    const calls: StreamCall[] = [];
    const service = new VirtualMeetingReplyService({ streamer: scriptedStreamer("근거가 뭔가요? 숫자로 말해 주세요.", calls) });
    expect(await collect(service, REQUEST)).toEqual(["근거가 뭔가요?", "숫자로 말해 주세요."]);
    const call = calls[0] as StreamCall;
    expect(call.messages).toEqual([{ role: "user", text: "가격을 15달러로 올려도 이탈은 크지 않을 거예요." }]);
    expect(call.system).toContain("\"악마의 대변인\"");
    expect(call.system).toContain("내 주장에 반대 입장을 맡아 근거를 요구한다.");
    expect(call.system).toContain("Pro 요금제 가격 인상");
    expect(call.system).toContain("two or three sentences");
    expect(call.system).toContain("Speak the language the user speaks");
    expect(call.cacheKey).toContain("meeting-1");
  });

  it("talks as Picky itself when the meeting has no persona, and opens the meeting when the persona speaks first", async () => {
    const calls: StreamCall[] = [];
    const service = new VirtualMeetingReplyService({ streamer: scriptedStreamer("Hi. Let us look at the price first.", calls) });
    await collect(service, { ...REQUEST, meetingId: "meeting-2", persona: { name: "Picky", description: "" }, history: [], opening: true });
    expect(calls[0]?.system).toContain("You are Picky, the user's assistant, talking as yourself");
    expect(calls[0]?.system).not.toContain("<role>");
    expect(calls[0]?.messages).toEqual([{ role: "user", text: OPENING_CUE }]);
  });

  it("keeps the meeting's first system prompt, so a material read later is a note on the line it came with and earlier messages stay the same", async () => {
    const calls: StreamCall[] = [];
    const service = new VirtualMeetingReplyService({ streamer: scriptedStreamer("Interesting. Why do you think so?", calls) });
    const first: MeetingReplyRequest = { ...REQUEST, history: [{ speaker: "persona", text: "가격 이야기부터 하죠." }, { speaker: "me", text: "15달러면 괜찮아요." }] };
    await collect(service, first);
    const material = { title: "Churn report", url: "https://example.com/churn", text: "Churn rose 2% after the last increase." };
    const second: MeetingReplyRequest = {
      ...first,
      materials: [material],
      history: [...first.history, { speaker: "persona", text: "Interesting. Why do you think so?" }, { speaker: "me", text: "고객 인터뷰 결과예요." }],
    };
    await collect(service, second);
    const third: MeetingReplyRequest = {
      ...second,
      history: [...second.history, { speaker: "persona", text: "Interesting. Why do you think so?" }, { speaker: "me", text: "그럼 다시 볼게요." }],
    };
    await collect(service, third);

    const [one, two, three] = calls as [StreamCall, StreamCall, StreamCall];
    expect(two.system).toBe(one.system);
    expect(three.system).toBe(one.system);
    expect(one.system).not.toContain("Churn rose");
    // The persona spoke first, so the opening cue stands in front of its line.
    expect(one.messages[0]).toEqual({ role: "user", text: OPENING_CUE });
    expect(two.messages.slice(0, one.messages.length)).toEqual(one.messages);
    const noted = two.messages.at(-1)?.text ?? "";
    expect(noted).toContain("Churn rose 2% after the last increase.");
    expect(noted.endsWith("고객 인터뷰 결과예요.")).toBe(true);
    expect(three.messages.slice(0, two.messages.length)).toEqual(two.messages);
    expect(three.messages.filter((message) => message.text.includes("Churn rose"))).toHaveLength(1);
  });

  it("tells the model of a renamed agenda and a talk mode changed for a continued conversation, keeping the first system prompt", async () => {
    const calls: StreamCall[] = [];
    const service = new VirtualMeetingReplyService({ streamer: scriptedStreamer("Okay. Go on please.", calls) });
    await collect(service, REQUEST);
    const continued: MeetingReplyRequest = {
      ...REQUEST,
      title: "Pro 요금제 20달러안",
      mode: "handsFree",
      history: [...REQUEST.history, { speaker: "persona", text: "Okay. Go on please." }, { speaker: "me", text: "20달러도 봐요." }],
    };
    await collect(service, continued);
    await collect(service, { ...continued, history: [...continued.history, { speaker: "persona", text: "Okay. Go on please." }, { speaker: "me", text: "네." }] });

    const [one, two, three] = calls as [StreamCall, StreamCall, StreamCall];
    expect(one.system).toContain("holds a key while speaking");
    expect(two.system).toBe(one.system);
    const noted = two.messages.at(-1)?.text ?? "";
    expect(noted).toContain("Pro 요금제 20달러안");
    expect(noted).toContain("hands-free");
    expect(noted.endsWith("20달러도 봐요.")).toBe(true);
    // Noted once, on the line it came with, and kept there.
    expect(three.messages.slice(0, two.messages.length)).toEqual(two.messages);
    expect(three.messages.filter((message) => message.text.includes("hands-free"))).toHaveLength(1);
  });

  it("asks the model to go on after a line of the persona's that nothing answered", async () => {
    const calls: StreamCall[] = [];
    const service = new VirtualMeetingReplyService({ streamer: scriptedStreamer("Still there? Take your time.", calls) });
    await collect(service, { ...REQUEST, history: [...REQUEST.history, { speaker: "persona", text: "왜죠?" }] });
    expect(calls[0]?.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  });

  it("reads the user's memories that name the persona or the agenda", async () => {
    const calls: StreamCall[] = [];
    const service = new VirtualMeetingReplyService({
      streamer: scriptedStreamer("Okay. Go on please.", calls),
      memory: { list: async () => ({ entries: [
        { title: "Pro 요금제 가격 인상", content: "지난번엔 12달러 안이 거절됐다." },
        { title: "Lunch", content: "Likes noodles." },
      ] as never }) },
    });
    await collect(service, REQUEST);
    expect(calls[0]?.system).toContain("지난번엔 12달러 안이 거절됐다.");
    expect(calls[0]?.system).not.toContain("noodles");
  });

  it("does not search the memories for Picky when the meeting has no persona", async () => {
    const calls: StreamCall[] = [];
    const service = new VirtualMeetingReplyService({
      streamer: scriptedStreamer("Okay. Go on please.", calls),
      memory: { list: async () => ({ entries: [{ title: "Picky release", content: "Picky ships on Fridays." }] as never }) },
    });
    await collect(service, { ...REQUEST, persona: { name: "Picky", description: "" } });
    expect(calls[0]?.system).not.toContain("Fridays");
  });

  it("stops at once when cancelled: no sentence after it, the model call is aborted, and the reply rejects", async () => {
    const abort = new AbortController();
    const sentences: string[] = [];
    let modelSignal: AbortSignal | undefined;
    const service = new VirtualMeetingReplyService({
      streamer: {
        async stream(input, onText) {
          modelSignal = input.signal;
          onText("First sentence goes out. ");
          abort.abort();
          onText("Second sentence must not. ");
          throw Object.assign(new Error("aborted"), { name: "AbortError" });
        },
      },
    });
    await expect(service.reply(REQUEST, (text) => sentences.push(text), abort.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(sentences).toEqual(["First sentence goes out."]);
    expect(modelSignal?.aborted).toBe(true);
  });

  it("fails when the model fails or writes nothing", async () => {
    const failing = new VirtualMeetingReplyService({ streamer: scriptedStreamer(async () => { throw new Error("rate limited"); }) });
    await expect(collect(failing, REQUEST)).rejects.toThrow("rate limited");
    const silent = new VirtualMeetingReplyService({ streamer: scriptedStreamer("  ") });
    await expect(collect(silent, REQUEST)).rejects.toThrow(/empty/);
  });

  it("comes from the mock runtime without a model, in sentences, and fails on request", async () => {
    const service = new VirtualMeetingReplyService({ streamer: mockVirtualMeetingStreamer });
    expect(await collect(service, { ...REQUEST, history: [], opening: true })).toEqual(["Mock opening on Pro 요금제 가격 인상.", "What would you like to start with?"]);
    expect(await collect(service, REQUEST)).toEqual([`Mock reply to "가격을 15달러로 올려도 이탈은 크지 않을 거예요.".`, "What else is on your mind?"]);
    await expect(collect(service, { ...REQUEST, history: [{ speaker: "me", text: "fail now" }] })).rejects.toThrow("Mock model failure");
  });
});
