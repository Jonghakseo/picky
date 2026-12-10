/**
 * The messenger contract (docs/remote-messenger-plan.md), run through the real
 * common layer and the real Telegram adapter. Only the Bot API is fake
 * (`FakeTelegram`, in process) and so is the Mac: hub requests are recorded,
 * and main-agent events are fed in the way the gateway core hands them over.
 */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PickyExtensionUiRequest } from "../../protocol.js";
import type { HubRequest, MessengerChannelStatus } from "../../remote/hub-protocol.js";
import type { RemoteRoom } from "../../remote/protocol.js";
import { AuditLog } from "../audit.js";
import type { MacPresence } from "../push/triggers.js";
import { FakeTelegram, type FakeUser } from "./__tests__/fake-telegram.js";
import { MessengerService } from "./service.js";
import { OWNER_CODE_TTL_MS } from "./owner-pairing.js";

const TOKEN = "123456789:AAH-fake_token_for_tests_only_0123456";
const OWNER: FakeUser = { id: 4242, first_name: "Jong", username: "jong", language_code: "ko" };
const STRANGER: FakeUser = { id: 9999, first_name: "Mallory", username: "mallory", language_code: "en" };

interface Harness {
  telegram: FakeTelegram;
  service: MessengerService;
  hubRequests: HubRequest[];
  statuses: MessengerChannelStatus[];
  dataDir: string;
  audit: AuditLog;
  clock: { now: number };
  presence: { value: MacPresence | undefined };
  rooms: { value: RemoteRoom[] };
  pendingQuestion: { value: PickyExtensionUiRequest | undefined };
  hubFailure: { value: Error | undefined };
}

const harnesses: Harness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.service.stop();
    await rm(harness.dataDir, { recursive: true, force: true });
  }
});

async function startHarness(options: { dataDir?: string; telegram?: FakeTelegram; enable?: boolean; pickles?: boolean; whileMacInUse?: boolean } = {}): Promise<Harness> {
  const dataDir = options.dataDir ?? await mkdtemp(join(tmpdir(), "picky-messenger-"));
  const telegram = options.telegram ?? new FakeTelegram(TOKEN);
  const hubRequests: HubRequest[] = [];
  const statuses: MessengerChannelStatus[] = [];
  const clock = { now: Date.parse("2026-12-10T09:00:00Z") };
  const presence: { value: MacPresence | undefined } = { value: { idleSeconds: 3600, locked: true } };
  const rooms: { value: RemoteRoom[] } = { value: [] };
  const pendingQuestion: { value: PickyExtensionUiRequest | undefined } = { value: undefined };
  const hubFailure: { value: Error | undefined } = { value: undefined };
  const audit = new AuditLog(dataDir);
  const service = new MessengerService({
    dataDir,
    audit,
    hubConnected: () => true,
    hubRequest: async (_deviceId, request) => {
      hubRequests.push(request);
      if (hubFailure.value) throw hubFailure.value;
      return undefined;
    },
    pendingMainQuestion: () => pendingQuestion.value,
    mainAgentName: () => "Picky",
    rooms: () => rooms.value,
    macPresence: async () => presence.value,
    saveUpload: async (_bytes, name) => ({ path: `/tmp/uploads/${name ?? "image.jpg"}` }),
    publishStatus: (status) => statuses.push(status),
    onMainSend: () => {},
    onMainSettled: () => {},
    telegram: { fetch: telegram.fetch, apiOrigin: telegram.origin, backoffStartMs: 5, backoffMaxMs: 20, pollTimeoutSeconds: 0 },
    now: () => clock.now,
    timing: { idleGraceMs: 60, queueRecheckMs: 30, typingRefreshMs: 10_000 },
  });
  await service.start();
  const harness: Harness = { telegram, service, hubRequests, statuses, dataDir, audit, clock, presence, rooms, pendingQuestion, hubFailure };
  harnesses.push(harness);
  if (options.enable !== false) {
    await service.configure("telegram", {
      enabled: true,
      credential: TOKEN,
      notifications: { pickles: options.pickles ?? true, whileMacInUse: options.whileMacInUse ?? false },
    });
  }
  return harness;
}

async function until(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out: ${label}`);
}

function lastStatus(harness: Harness): MessengerChannelStatus | undefined {
  return harness.statuses.at(-1);
}

/** Connects OWNER through the real pairing path and returns once approved. */
async function pairOwner(harness: Harness): Promise<void> {
  await until(() => lastStatus(harness)?.state === "awaitingOwner", "awaiting owner");
  harness.telegram.message(OWNER, "/start");
  await until(() => harness.telegram.sent(OWNER.id).some((message) => /[A-Z0-9]{4}-[A-Z0-9]{4}/.test(message.text)), "code sent");
  const code = /([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(harness.telegram.sent(OWNER.id).at(-1)?.text ?? "")?.[1] ?? "";
  expect(await harness.service.approve("telegram", code)).toBe("approved");
  await until(() => lastStatus(harness)?.state === "connected", "connected");
}

function mainSends(harness: Harness): Array<Extract<HubRequest, { type: "main.send" }>> {
  return harness.hubRequests.filter((request): request is Extract<HubRequest, { type: "main.send" }> => request.type === "main.send");
}

function sentTexts(harness: Harness, user: FakeUser = OWNER): string[] {
  return harness.telegram.sent(user.id).map((message) => message.text);
}

function question(overrides: Partial<PickyExtensionUiRequest>): PickyExtensionUiRequest {
  return { id: "q-1", sessionId: "picky", method: "askUserQuestion", createdAt: "2026-12-10T09:00:00.000Z", ...overrides } as PickyExtensionUiRequest;
}

describe("who may reach the Mac", () => {
  it("gives a stranger a code but sends nothing to the Mac until the Hub approves that code", async () => {
    const harness = await startHarness();
    await until(() => lastStatus(harness)?.state === "awaitingOwner", "awaiting owner");
    harness.telegram.message(OWNER, "안녕");
    await until(() => sentTexts(harness).length === 1, "code reply");
    expect(sentTexts(harness)[0]).toMatch(/Picky 연결 코드: [A-Z0-9]{4}-[A-Z0-9]{4}/);
    await until(() => (lastStatus(harness)?.candidates.length ?? 0) === 1, "candidate listed");
    expect(lastStatus(harness)?.candidates[0]).toMatchObject({ name: "Jong", username: "jong" });
    // The Hub sees who asked but never the code.
    expect(JSON.stringify(harness.statuses)).not.toMatch(/[A-Z0-9]{4}-[A-Z0-9]{4}/);
    expect(mainSends(harness)).toHaveLength(0);

    expect(await harness.service.approve("telegram", "ZZZZ-ZZZZ")).toBe("wrongCode");
    const code = /([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(sentTexts(harness)[0])?.[1] ?? "";
    expect(await harness.service.approve("telegram", code.toLowerCase())).toBe("approved");
    await until(() => lastStatus(harness)?.state === "connected", "connected");
    expect(lastStatus(harness)?.owner).toMatchObject({ name: "Jong", username: "jong" });
    await until(() => sentTexts(harness).some((text) => text.includes("Picky에 연결했어요")), "paired notice");

    harness.telegram.message(OWNER, "지금 피클 상태 알려줘");
    await until(() => mainSends(harness).length === 1, "main.send");
    expect(mainSends(harness)[0].text).toBe("지금 피클 상태 알려줘");
    expect(mainSends(harness)[0].contextId).toMatch(/^context-/);
  });

  it("drops groups, channels, forwards, bots, edits, and other people before anything reaches the Mac", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    const before = sentTexts(harness).length;
    harness.telegram.message(OWNER, "그룹에서 보냄", {}, { id: -100123, type: "supergroup" });
    harness.telegram.message(OWNER, "포워드", { forward_origin: { type: "user" }, forward_date: 1 });
    harness.telegram.message({ ...STRANGER, is_bot: true }, "봇이 보냄");
    harness.telegram.edited(OWNER, "고친 메시지");
    harness.telegram.channelPost(-100777, "채널 글");
    harness.telegram.message(STRANGER, "/start");
    harness.telegram.message(STRANGER, "rm -rf ~");
    // The owner's own message in someone else's private chat cannot happen on Telegram, but the id check covers it.
    harness.telegram.message(OWNER, "다른 대화", {}, { id: 555, type: "private" });
    const marker = harness.telegram.message(OWNER, "이건 통과");
    await until(() => mainSends(harness).length === 1, "the owner's message");
    expect(mainSends(harness).map((request) => request.text)).toEqual(["이건 통과"]);
    expect(marker).toBeGreaterThan(0);
    // Nobody but the owner was answered, and the stranger got no code once an owner exists.
    expect(harness.telegram.sent(STRANGER.id)).toHaveLength(0);
    expect(harness.telegram.sent(-100123)).toHaveLength(0);
    expect(sentTexts(harness).length).toBe(before);
    await harness.audit.flush();
    const audit = await readFile(join(harness.dataDir, "audit.jsonl"), "utf8");
    for (const reason of ["notPrivate", "forwarded", "bot", "edited", "notOwner", "ownerOtherChat"]) expect(audit).toContain(`"reason":"${reason}"`);
  });

  it("refuses an expired code, ends every code after five wrong guesses, and never lets a message replace the owner", async () => {
    const harness = await startHarness();
    await until(() => lastStatus(harness)?.state === "awaitingOwner", "awaiting owner");
    harness.telegram.message(STRANGER, "hi");
    await until(() => harness.telegram.sent(STRANGER.id).length === 1, "code");
    const strangerCode = /([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(harness.telegram.sent(STRANGER.id)[0].text)?.[1] ?? "";
    expect(harness.telegram.sent(STRANGER.id)[0].text).toContain("connection code");
    harness.clock.now += OWNER_CODE_TTL_MS + 1;
    expect(await harness.service.approve("telegram", strangerCode)).toBe("expired");

    harness.telegram.message(OWNER, "/start");
    await until(() => harness.telegram.sent(OWNER.id).length === 1, "owner code");
    const ownerCode = /([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(harness.telegram.sent(OWNER.id)[0].text)?.[1] ?? "";
    const results = [];
    for (let attempt = 0; attempt < 5; attempt += 1) results.push(await harness.service.approve("telegram", "WRNG-CODE"));
    expect(results).toEqual(["wrongCode", "wrongCode", "wrongCode", "wrongCode", "exhausted"]);
    expect(await harness.service.approve("telegram", ownerCode)).toBe("noCandidate");

    // A fresh code after the reset window works; then nobody else can take over from Telegram.
    harness.clock.now += 31_000;
    harness.telegram.message(OWNER, "/start");
    await until(() => harness.telegram.sent(OWNER.id).length === 2, "second code");
    const fresh = /([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(harness.telegram.sent(OWNER.id)[1].text)?.[1] ?? "";
    expect(await harness.service.approve("telegram", fresh)).toBe("approved");
    harness.telegram.message(STRANGER, "/start");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(harness.telegram.sent(STRANGER.id)).toHaveLength(1);
    expect(await harness.service.approve("telegram", strangerCode)).toBe("unavailable");
    expect(lastStatus(harness)?.owner?.name).toBe("Jong");
    // Only the Mac resets the owner.
    await harness.service.resetOwner("telegram");
    await until(() => lastStatus(harness)?.state === "awaitingOwner", "owner reset");
  });
});

describe("each update runs once", () => {
  it("ignores a repeated update and does not run anything again after a restart", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "picky-messenger-"));
    const telegram = new FakeTelegram(TOKEN);
    const first = await startHarness({ dataDir, telegram });
    await pairOwner(first);
    const updateId = telegram.message(OWNER, "한 번만 실행해");
    await until(() => mainSends(first).length === 1, "first send");
    telegram.repeat(updateId);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(mainSends(first)).toHaveLength(1);
    harnesses.splice(harnesses.indexOf(first), 1);
    await first.service.stop();

    // A server that hands everything over again (as if it never learned the offset) still runs nothing twice.
    telegram.redeliver = true;
    telegram.repeat(updateId);
    const second = await startHarness({ dataDir, telegram });
    await until(() => lastStatus(second)?.state === "connected", "connected after restart");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(mainSends(second)).toHaveLength(0);
    expect(telegram.offsets.at(-1)).toBe(updateId + 1);
    const saved = JSON.parse(await readFile(join(dataDir, "messenger", "telegram.json"), "utf8")) as { cursor: string; owner: { userId: string } };
    expect(saved.cursor).toBe(String(updateId + 1));
    expect(saved.owner.userId).toBe(String(OWNER.id));
  });
});

describe("the main conversation", () => {
  async function connected(): Promise<Harness> {
    const harness = await startHarness();
    await pairOwner(harness);
    return harness;
  }

  function reply(harness: Harness, index: number, text: string, extra: Record<string, unknown> = {}): void {
    const contextId = mainSends(harness)[index].contextId ?? "";
    harness.service.handleMainEvent({ type: "quickReply", contextId, text, ...extra });
  }

  it("sends messages one at a time and answers each with its own turn's reply", async () => {
    const harness = await connected();
    harness.telegram.message(OWNER, "첫 번째");
    harness.telegram.message(OWNER, "두 번째");
    await until(() => mainSends(harness).length === 1, "first dispatched");
    await until(() => sentTexts(harness).some((text) => text.includes("끝나면 보낼게요")), "queued notice");
    expect(mainSends(harness)).toHaveLength(1);

    harness.service.handleMainEvent({ type: "mainActivityUpdated", activity: { kind: "thinking", thinkingPreview: "..." } });
    // A reply of another turn (a Pickle's spoken line) is not this request's.
    harness.service.handleMainEvent({ type: "quickReply", contextId: "context-other-pickle", text: "피클 보고", replyKind: "main", sessionId: "session-1" });
    reply(harness, 0, "중간 단계", { isFinal: false });
    harness.service.handleMainEvent({ type: "mainActivityUpdated" });
    reply(harness, 0, "첫 번째의 답");
    await until(() => sentTexts(harness).includes("첫 번째의 답"), "first reply");
    await until(() => mainSends(harness).length === 2, "second dispatched");
    expect(mainSends(harness)[1].text).toBe("두 번째");
    expect(mainSends(harness)[1].contextId).not.toBe(mainSends(harness)[0].contextId);
    reply(harness, 1, "두 번째의 답");
    await until(() => sentTexts(harness).includes("두 번째의 답"), "second reply");
    expect(sentTexts(harness)).not.toContain("피클 보고");
    expect(sentTexts(harness)).not.toContain("중간 단계");
  });

  it("waits while the Mac's own turn runs, and sends step texts when the turn ends without a final reply", async () => {
    const harness = await connected();
    harness.service.handleMainEvent({ type: "mainMessageAppended", message: { role: "user", text: "Mac에서 입력", createdAt: "2026-12-10T09:00:00Z" } });
    harness.service.handleMainEvent({ type: "mainActivityUpdated", activity: { kind: "tool", toolName: "bash" } });
    harness.telegram.message(OWNER, "기다렸다 보내");
    await until(() => sentTexts(harness).some((text) => text.includes("끝나면 보낼게요")), "queued");
    expect(mainSends(harness)).toHaveLength(0);
    harness.service.handleMainEvent({ type: "mainActivityUpdated" });
    harness.service.handleMainEvent({ type: "quickReply", contextId: "context-mac-turn", text: "Mac 답" });
    await until(() => mainSends(harness).length === 1, "sent after the Mac turn");
    expect(sentTexts(harness)).not.toContain("Mac 답");
    reply(harness, 0, "1단계", { isFinal: false });
    reply(harness, 0, "2단계", { isFinal: false });
    harness.service.handleMainEvent({ type: "mainTurnSettled", contextId: mainSends(harness)[0].contextId, isFinal: true });
    await until(() => sentTexts(harness).includes("1단계\n\n2단계"), "step texts");
  });

  it("tells the messenger when input on the Mac interrupts its request, and never hands it another turn's reply", async () => {
    const harness = await connected();
    harness.telegram.message(OWNER, "긴 작업");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.service.handleMainEvent({ type: "mainActivityUpdated", activity: { kind: "thinking" } });
    harness.service.handleMainEvent({ type: "mainMessageAppended", message: { role: "user", text: "Mac 끼어들기", createdAt: "2026-12-10T09:00:01Z" } });
    harness.service.handleMainEvent({ type: "quickReply", contextId: "context-mac-interrupt", text: "Mac 입력의 답" });
    await until(() => sentTexts(harness).some((text) => text.includes("Mac에서 새 입력이 들어와")), "interrupted notice");
    expect(sentTexts(harness)).not.toContain("Mac 입력의 답");
    // A late reply of the interrupted turn goes nowhere.
    reply(harness, 0, "늦게 온 답");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sentTexts(harness)).not.toContain("늦게 온 답");
  });

  it("says the request was stopped on the Mac when the turn goes quiet without ending", async () => {
    const harness = await connected();
    harness.telegram.message(OWNER, "멈출 작업");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.service.handleMainEvent({ type: "mainActivityUpdated", activity: { kind: "thinking" } });
    harness.service.handleMainEvent({ type: "mainActivityUpdated" });
    await until(() => sentTexts(harness).some((text) => text.includes("Mac에서 이 요청을 멈췄어요")), "stopped notice");
  });

  it("says the Mac went away instead of waiting forever, and reports a send the Mac refused", async () => {
    const harness = await connected();
    harness.telegram.message(OWNER, "보내 줘");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.service.connectionChanged(false);
    await until(() => sentTexts(harness).some((text) => text.includes("연결이 끊겨서")), "disconnected notice");
    harness.service.connectionChanged(true);
    harness.hubFailure.value = new Error("refused");
    harness.telegram.message(OWNER, "다시 보내 줘");
    await until(() => sentTexts(harness).some((text) => text.includes("Mac에 보내지 못했어요")), "send failure");
  });

  it("stops the current turn with /stop, drops the queue, and refuses unknown slash commands", async () => {
    const harness = await connected();
    harness.telegram.message(OWNER, "/doctor");
    await until(() => sentTexts(harness).some((text) => text.includes("모르는 명령")), "unknown command");
    harness.telegram.message(OWNER, "/status");
    await until(() => sentTexts(harness).some((text) => text.startsWith("Mac: 연결됨")), "status");
    expect(harness.hubRequests).toHaveLength(0);

    harness.telegram.message(OWNER, "작업 하나");
    harness.telegram.message(OWNER, "작업 둘");
    await until(() => mainSends(harness).length === 1, "first sent");
    harness.telegram.message(OWNER, "/stop");
    await until(() => harness.hubRequests.some((request) => request.type === "main.abort"), "abort");
    await until(() => sentTexts(harness).some((text) => text.includes("기다리던 메시지 1개")), "stopped notice");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(mainSends(harness).map((request) => request.text)).toEqual(["작업 하나"]);
    expect(mainSends(harness).every((request) => !request.text.startsWith("/"))).toBe(true);
  });

  it("splits a long reply under Telegram's limit and sends a piece Telegram cannot parse again as plain text", async () => {
    const harness = await connected();
    harness.telegram.message(OWNER, "길게 답해 줘");
    await until(() => mainSends(harness).length === 1, "sent");
    const paragraph = `${"가".repeat(900)}\n\n`;
    harness.telegram.failNext("sendMessage", { status: 400, description: "Bad Request: can't parse entities: unsupported start tag" });
    reply(harness, 0, `**제목**\n\n${paragraph.repeat(10)}끝`);
    await until(() => sentTexts(harness).some((text) => text.endsWith("끝")), "last piece");
    const pieces = harness.telegram.sent(OWNER.id).filter((message) => /^\(\d+\/\d+\)/.test(message.text));
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    for (const piece of pieces) expect([...piece.text].length).toBeLessThanOrEqual(4096);
    expect(pieces[0].text.startsWith(`(1/`)).toBe(true);
    // The refused HTML piece came back as plain text; the rest went as HTML.
    const firstAttempts = harness.telegram.calls.filter((call) => call.method === "sendMessage" && String(call.params.text).includes("(1/"));
    expect(firstAttempts.map((call) => call.params.parse_mode)).toEqual(["HTML", undefined]);
    expect(pieces.filter((piece) => !piece.text.startsWith("(1/")).every((piece) => piece.parseMode === "HTML")).toBe(true);
  });

  it("attaches a photo the way the web composer does", async () => {
    const harness = await connected();
    harness.telegram.addFile("photo-big", "photos/file_7.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    harness.telegram.message(OWNER, undefined, { caption: "이 화면 봐 줘", photo: [{ file_id: "photo-small", width: 90, height: 90 }, { file_id: "photo-big", width: 1280, height: 960, file_size: 7 }] });
    await until(() => mainSends(harness).length === 1, "sent");
    expect(mainSends(harness)[0].text).toBe("이 화면 봐 줘\n/tmp/uploads/file_7.jpg");
    harness.telegram.message(OWNER, undefined, { voice: { file_id: "v" } });
    await until(() => sentTexts(harness).some((text) => text.includes("음성 메시지는 아직")), "voice refusal");
  });
});

describe("main-agent questions", () => {
  async function askedDuringRequest(request: PickyExtensionUiRequest): Promise<Harness> {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "물어볼 게 있어");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.pendingQuestion.value = request;
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request });
    await until(() => harness.telegram.sent(OWNER.id).some((message) => (message.buttons?.length ?? 0) > 0 || message.text.includes("메시지로 보내")), "question shown");
    return harness;
  }

  function lastButtons(harness: Harness): Array<{ text: string; callback_data: string }> {
    const withButtons = harness.telegram.sent(OWNER.id).filter((message) => message.buttons && message.buttons.length > 0);
    return withButtons.at(-1)?.buttons?.flat() ?? [];
  }

  function questionMessageId(harness: Harness): number {
    const call = harness.telegram.calls.find((candidate) => candidate.method === "sendMessage" && String(candidate.params.text).includes("질문"));
    return Number(call?.params.message_id ?? 0) || 1;
  }

  function answers(harness: Harness): Array<Extract<HubRequest, { type: "main.answer" }>> {
    return harness.hubRequests.filter((request): request is Extract<HubRequest, { type: "main.answer" }> => request.type === "main.answer");
  }

  it("answers a radio question with a button", async () => {
    const harness = await askedDuringRequest(question({ questions: [{ id: "color", type: "radio", prompt: "색은?", options: [{ value: "red", label: "빨강" }, { value: "blue", label: "파랑" }] }] }));
    const blue = lastButtons(harness).find((button) => button.text === "파랑");
    harness.telegram.press(OWNER, questionMessageId(harness), blue?.callback_data ?? "");
    await until(() => answers(harness).length === 1, "answer");
    expect(answers(harness)[0]).toEqual({ type: "main.answer", requestId: "q-1", value: { value: { color: "blue" } } });
    await until(() => harness.telegram.sent(OWNER.id).some((message) => message.text.includes("답했어요: 파랑")), "answered line");
  });

  it("toggles checkboxes and submits them together", async () => {
    const harness = await askedDuringRequest(question({ questions: [{ id: "langs", type: "checkbox", prompt: "언어?", options: [{ value: "ts", label: "TS" }, { value: "swift", label: "Swift" }, { value: "go", label: "Go" }] }] }));
    const messageId = questionMessageId(harness);
    const button = (label: string) => lastButtons(harness).find((candidate) => candidate.text.endsWith(label))?.callback_data ?? "";
    harness.telegram.press(OWNER, messageId, button("Submit") || lastButtons(harness).find((candidate) => candidate.text === "제출")?.callback_data || "");
    await until(() => harness.telegram.calls.some((call) => call.method === "answerCallbackQuery" && call.params.text === "답이 필요해요."), "required notice");
    harness.telegram.press(OWNER, messageId, button("Swift"));
    await until(() => lastButtons(harness).some((candidate) => candidate.text === "☑ Swift"), "Swift checked");
    harness.telegram.press(OWNER, messageId, button("TS"));
    await until(() => lastButtons(harness).some((candidate) => candidate.text === "☑ TS"), "TS checked");
    harness.telegram.press(OWNER, messageId, lastButtons(harness).find((candidate) => candidate.text === "제출")?.callback_data ?? "");
    await until(() => answers(harness).length === 1, "answer");
    expect(answers(harness)[0].value).toEqual({ value: { langs: ["ts", "swift"] } });
  });

  it("takes several questions in order, including typed answers, and answers once", async () => {
    const harness = await askedDuringRequest(question({ questions: [
      { id: "plan", type: "radio", prompt: "어떻게 할까요?", options: [{ value: "a", label: "A안" }, { value: "b", label: "B안" }] },
      { id: "note", type: "text", prompt: "메모" },
      { id: "extra", type: "radio", prompt: "추가?", options: [{ value: "yes", label: "예" }] },
    ] }));
    harness.telegram.press(OWNER, questionMessageId(harness), lastButtons(harness).find((button) => button.text === "B안")?.callback_data ?? "");
    await until(() => harness.telegram.sent(OWNER.id).some((message) => message.text.includes("(2/3)")), "second step");
    // A stale button of the first step does nothing.
    harness.telegram.press(OWNER, questionMessageId(harness), "q1:0:o:0");
    await until(() => harness.telegram.calls.some((call) => call.method === "answerCallbackQuery" && call.params.text === "이미 지난 질문이에요."), "stale");
    harness.telegram.message(OWNER, "오늘 안에");
    await until(() => harness.telegram.sent(OWNER.id).some((message) => message.text.includes("(3/3)")), "third step");
    harness.telegram.message(OWNER, "직접 쓴 답");
    await until(() => answers(harness).length === 1, "answer");
    expect(answers(harness)[0].value).toEqual({ value: { plan: "b", note: "오늘 안에", extra: "직접 쓴 답" } });
    expect(mainSends(harness)).toHaveLength(1);
  });

  it("answers select, confirm, and input, and skips with the cancel answer", async () => {
    const select = await askedDuringRequest(question({ id: "s-1", method: "select", title: "어디로?", options: ["서울", "부산"] }));
    select.telegram.press(OWNER, questionMessageId(select), lastButtons(select).find((button) => button.text === "부산")?.callback_data ?? "");
    await until(() => answers(select).length === 1, "select");
    expect(answers(select)[0]).toMatchObject({ requestId: "s-1", value: "부산" });

    const confirm = await askedDuringRequest(question({ id: "c-1", method: "confirm", title: "진행할까요?" }));
    confirm.telegram.press(OWNER, questionMessageId(confirm), lastButtons(confirm).find((button) => button.text === "예")?.callback_data ?? "");
    await until(() => answers(confirm).length === 1, "confirm");
    expect(answers(confirm)[0].value).toBe(true);

    const input = await askedDuringRequest(question({ id: "i-1", method: "input", title: "이름?" }));
    input.telegram.message(OWNER, "피클");
    await until(() => answers(input).length === 1, "input");
    expect(answers(input)[0].value).toBe("피클");

    const skipped = await askedDuringRequest(question({ id: "k-1", method: "select", options: ["a", "b"] }));
    skipped.telegram.press(OWNER, questionMessageId(skipped), lastButtons(skipped).find((button) => button.text === "건너뛰기")?.callback_data ?? "");
    await until(() => answers(skipped).length === 1, "skip");
    expect(answers(skipped)[0].value).toEqual({ cancelled: true });
  });

  it("points to the Mac for a question it cannot show, and closes a question answered elsewhere", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "인증 정보 써 줘");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request: question({ id: "v-1", method: "confirm", presentation: { code: "connectorGmailSearch", params: { query: "x" } } }) });
    await until(() => sentTexts(harness).some((text) => text.includes("Mac이나 웹에서 답해 주세요")), "unsupported");

    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request: question({ id: "q-2", method: "select", options: ["a"] }) });
    await until(() => harness.telegram.sent(OWNER.id).some((message) => message.buttons?.flat().some((button) => button.text === "a")), "shown");
    harness.service.handleMainEvent({ type: "mainExtensionUiCancelled", requestId: "q-2" });
    await until(() => harness.telegram.sent(OWNER.id).some((message) => message.method === "editMessageText" && message.text.includes("Mac에서 답했거나")), "closed");
    expect(harness.hubRequests.filter((request) => request.type === "main.answer")).toHaveLength(0);
  });
});

describe("notifications", () => {
  it("stays quiet while someone uses the Mac and sends each Pickle event once otherwise", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    const before = sentTexts(harness).length;
    harness.presence.value = { idleSeconds: 10, locked: false };
    harness.service.notifyRoomEvents([{ roomId: "s-1", roomTitle: "리포트", kind: "completed" }]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sentTexts(harness).length).toBe(before);

    harness.presence.value = { idleSeconds: 600, locked: false };
    harness.service.notifyRoomEvents([
      { roomId: "s-2", roomTitle: "빌드", kind: "completed" },
      { roomId: "s-3", roomTitle: "배포", kind: "failed" },
      { roomId: "s-4", roomTitle: "검토", kind: "question" },
      { roomId: "main", roomTitle: "Picky", kind: "reply" },
    ]);
    await until(() => sentTexts(harness).length === before + 3, "three notices");
    // The same room flapping inside the throttle window does not notify again.
    harness.service.notifyRoomEvents([{ roomId: "s-2", roomTitle: "빌드", kind: "failed" }]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sentTexts(harness).slice(before)).toEqual(["✅ 피클 완료: 빌드", "⚠️ 피클이 멈췄어요: 배포", "❓ 피클이 답을 기다려요: 검토\nMac이나 웹에서 답해 주세요."]);
  });

  it("follows the Hub's switches", async () => {
    const off = await startHarness({ pickles: false });
    await pairOwner(off);
    const before = sentTexts(off).length;
    off.service.notifyRoomEvents([{ roomId: "s-1", roomTitle: "A", kind: "completed" }]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sentTexts(off).length).toBe(before);

    const always = await startHarness({ whileMacInUse: true });
    await pairOwner(always);
    always.presence.value = { idleSeconds: 1, locked: false };
    always.service.notifyRoomEvents([{ roomId: "s-1", roomTitle: "A", kind: "completed" }]);
    await until(() => sentTexts(always).includes("✅ 피클 완료: A"), "sent while in use");
  });

  it("forwards a completion report the main agent wrote soon after a message from here", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "피클에 맡겨 줘");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[0].contextId, text: "피클을 만들었어요" });
    await until(() => sentTexts(harness).includes("피클을 만들었어요"), "reply");
    harness.service.handleMainEvent({ type: "quickReply", contextId: "context-report", text: "피클이 끝났어요: 결과 요약", replyKind: "pickleCompletion" });
    harness.service.handleMainEvent({ type: "quickReply", contextId: "context-mac", text: "Mac 대화의 답", replyKind: "main" });
    await until(() => sentTexts(harness).includes("피클이 끝났어요: 결과 요약"), "report");
    expect(sentTexts(harness)).not.toContain("Mac 대화의 답");
  });
});

describe("status and failures", () => {
  it("shows token required, an invalid token, a refused token, and reconnecting with the reason", async () => {
    const harness = await startHarness({ enable: false });
    await harness.service.configure("telegram", { enabled: false, notifications: { pickles: true, whileMacInUse: false } });
    expect(lastStatus(harness)?.state).toBe("off");
    await harness.service.configure("telegram", { enabled: true, notifications: { pickles: true, whileMacInUse: false } });
    expect(lastStatus(harness)?.state).toBe("tokenRequired");
    await harness.service.configure("telegram", { enabled: true, credential: "not-a-token", notifications: { pickles: true, whileMacInUse: false } });
    expect(lastStatus(harness)).toMatchObject({ state: "failed", failure: { code: "invalidCredential" } });

    harness.telegram.failNext("getUpdates", { status: 429, description: "Too Many Requests: retry after 1", retryAfter: 0 });
    harness.telegram.failNext("getUpdates", { status: 0, network: true });
    await harness.service.configure("telegram", { enabled: true, credential: TOKEN, notifications: { pickles: true, whileMacInUse: false } });
    await until(() => harness.statuses.some((status) => status.state === "reconnecting" && status.failure?.code === "rateLimited"), "rate limited");
    await until(() => harness.statuses.some((status) => status.state === "reconnecting" && status.failure?.code === "network"), "network");
    await until(() => lastStatus(harness)?.state === "awaitingOwner", "recovered");
    expect(lastStatus(harness)?.account).toEqual({ name: "Picky Bot", username: "picky_test_bot" });

    await harness.service.configure("telegram", { enabled: true, credential: "123456789:AAH-a_different_token_that_is_wrong_0", notifications: { pickles: true, whileMacInUse: false } });
    await until(() => lastStatus(harness)?.state === "failed" && lastStatus(harness)?.failure?.code === "unauthorized", "unauthorized");
  });

  it("retries a rate-limited send and still delivers it", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.failNext("sendMessage", { status: 429, description: "Too Many Requests", retryAfter: 0 }, 2);
    harness.telegram.message(OWNER, "/help");
    await until(() => sentTexts(harness).some((text) => text.includes("/status")), "help delivered");
    expect(harness.statuses.some((status) => status.state === "reconnecting" && status.failure?.code === "rateLimited")).toBe(true);
    await until(() => lastStatus(harness)?.state === "connected", "back to connected");
  });

  it("keeps the token out of status, saved files, the audit log, and error messages", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.failNext("sendMessage", { status: 0, network: true }, 10);
    harness.telegram.message(OWNER, "/help");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await harness.audit.flush();
    const files = await readdir(harness.dataDir, { recursive: true });
    for (const file of files) {
      const content = await readFile(join(harness.dataDir, String(file)), "utf8").catch(() => "");
      expect(content, String(file)).not.toContain(TOKEN);
      expect(content, String(file)).not.toContain(TOKEN.split(":")[1]);
    }
    expect(JSON.stringify(harness.statuses)).not.toContain(TOKEN.split(":")[1]);
    const { TelegramBotApi, TelegramApiError } = await import("./telegram/bot-api.js");
    const api = new TelegramBotApi(TOKEN, harness.telegram.fetch, harness.telegram.origin);
    harness.telegram.failNext("getMe", { status: 0, network: true });
    const thrown = await api.call("getMe").catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(TelegramApiError);
    expect(String((thrown as Error).message)).not.toContain(TOKEN.split(":")[1]);
    expect(String((thrown as Error).stack)).not.toContain(TOKEN.split(":")[1]);
  });
});
