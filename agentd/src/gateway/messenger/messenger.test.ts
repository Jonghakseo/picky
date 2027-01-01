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
import { HubRequestError } from "../hub-link.js";
import type { MacPresence } from "../push/triggers.js";
import { FakeTelegram, type FakeUser } from "./__tests__/fake-telegram.js";
import type { MessengerTiming } from "./channel.js";
import { MessengerService } from "./service.js";
import { TelegramAdapter, type TelegramAdapterOptions } from "./telegram/adapter.js";
import type { MessengerAdapterHost, MessengerConnection, MessengerInbound } from "./types.js";
import { splitMessageText } from "./text.js";
import { OWNER_CODE_TTL_MS } from "./owner-pairing.js";
import { MAIN_TURN_STALE_MS } from "./main-turns.js";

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
  /** While set, a `main.answer` waits for it before the hub replies. */
  answerGate: { value: Promise<void> | undefined };
  settledCount: { value: number };
  /** What `hubConnected` answers; tests that drop the link set it with `connectionChanged`. */
  connected: { value: boolean };
  /** While set, the hub answers through it (data, or a thrown error) instead of with nothing. */
  hubAnswer: { value: ((request: HubRequest) => Promise<unknown>) | undefined };
  /** What `hostConnected` answers (the gateway's Host link). */
  hostConnected: { value: boolean };
  /** The phone and web channel's lock as the gateway would hold it, and who asked to lock it. */
  lock: { locked: boolean; outcome?: "unavailable" | "webOff"; requestedBy: string[] };
}

const harnesses: Harness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.service.stop();
    // A step that was still running when the service stopped may record one more audit line; let it land before the folder goes.
    await harness.audit.flush();
    await rm(harness.dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

async function startHarness(options: { dataDir?: string; telegram?: FakeTelegram; enable?: boolean; pickles?: boolean; whileMacInUse?: boolean; timing?: Partial<MessengerTiming>; adapter?: Partial<TelegramAdapterOptions> } = {}): Promise<Harness> {
  const dataDir = options.dataDir ?? await mkdtemp(join(tmpdir(), "picky-messenger-"));
  const telegram = options.telegram ?? new FakeTelegram(TOKEN);
  const hubRequests: HubRequest[] = [];
  const statuses: MessengerChannelStatus[] = [];
  const clock = { now: Date.parse("2026-12-10T09:00:00Z") };
  const presence: { value: MacPresence | undefined } = { value: { idleSeconds: 3600, locked: true } };
  const rooms: { value: RemoteRoom[] } = { value: [] };
  const pendingQuestion: { value: PickyExtensionUiRequest | undefined } = { value: undefined };
  const hubFailure: { value: Error | undefined } = { value: undefined };
  const answerGate: { value: Promise<void> | undefined } = { value: undefined };
  const settledCount = { value: 0 };
  const connected = { value: true };
  const hubAnswer: Harness["hubAnswer"] = { value: undefined };
  const hostConnected = { value: true };
  const lock: Harness["lock"] = { locked: false, requestedBy: [] };
  telegram.now = () => clock.now;
  const audit = new AuditLog(dataDir);
  const service = new MessengerService({
    dataDir,
    audit,
    hubConnected: () => connected.value,
    hostConnected: () => hostConnected.value,
    remoteLocked: () => lock.locked,
    lockRemote: async (_channel, userId) => {
      lock.requestedBy.push(userId);
      if (lock.outcome) return lock.outcome;
      if (lock.locked) return "already";
      lock.locked = true;
      return "locked";
    },
    hubRequest: async (_deviceId, request) => {
      hubRequests.push(request);
      if (request.type === "main.answer" && answerGate.value) await answerGate.value;
      if (hubFailure.value) throw hubFailure.value;
      return hubAnswer.value ? hubAnswer.value(request) : undefined;
    },
    pendingMainQuestion: () => pendingQuestion.value,
    mainAgentName: () => "Picky",
    rooms: () => rooms.value,
    macPresence: async () => presence.value,
    saveUpload: async (_bytes, name) => ({ path: `/tmp/uploads/${name ?? "image.jpg"}` }),
    publishStatus: (status) => statuses.push(status),
    onMainSend: () => {},
    onMainSettled: () => {
      settledCount.value += 1;
    },
    telegram: { fetch: telegram.fetch, apiOrigin: telegram.origin, backoffStartMs: 5, backoffMaxMs: 20, pollTimeoutSeconds: 0, ...options.adapter },
    now: () => clock.now,
    timing: { idleGraceMs: 60, queueRecheckMs: 30, typingRefreshMs: 10_000, dispatchSettleMs: 20, runningQuietLimitMs: 10_000, ...options.timing },
  });
  await service.start();
  const harness: Harness = { telegram, service, hubRequests, statuses, dataDir, audit, clock, presence, rooms, pendingQuestion, hubFailure, answerGate, settledCount, connected, hubAnswer, hostConnected, lock };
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  // The welcome (connected, with the help text) goes out before anything a test sends next.
  await until(() => sentTexts(harness).some((text) => text.includes("Picky에 연결했어요")), "welcome");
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
    // The main agent's prompt names the channel from this (`- Channel: telegram`).
    expect(mainSends(harness)[0].channel).toBe("telegram");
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

  it("words a failed turn instead of sending the raw error", async () => {
    const harness = await connected();
    harness.telegram.message(OWNER, "하이");
    await until(() => mainSends(harness).length === 1, "dispatched");
    reply(harness, 0, "답을 쓰던 중", { isFinal: false });
    reply(harness, 0, "OAuth refresh failed for anthropic: stack=Error\n    at postJson (file:///app/anthropic.js:81:15)", {
      isError: true, replyKind: "error",
      presentation: { code: "providerSignInRequired", params: { provider: "anthropic", cause: "expired", accountLabel: "me@example.com" } },
    });
    await until(() => sentTexts(harness).some((text) => text.includes("Claude(me@example.com) 로그인이 만료")), "failure worded");
    expect(sentTexts(harness).join("\n")).toContain("답을 쓰던 중");
    expect(sentTexts(harness).join("\n")).not.toMatch(/OAuth refresh|anthropic\.js/);
  });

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

  it("keeps the owner's reply but never attributes a forwarded message or its selected quote to them", async () => {
    const harness = await connected();
    const original = { from: OWNER, text: "third party", forward_origin: { type: "user" } };
    harness.telegram.message(OWNER, "first", { reply_to_message: original });
    await until(() => mainSends(harness).length === 1, "reply to forwarded message");
    expect(mainSends(harness)[0].text).toBe("first");
    expect(mainSends(harness)[0].replyTo).toBeUndefined();
    reply(harness, 0, "ok");
    harness.telegram.message(OWNER, "second", { reply_to_message: original, quote: { text: "third", is_manual: true } });
    await until(() => mainSends(harness).length === 2, "manual quote from forwarded message");
    expect(mainSends(harness)[1].text).toBe("second");
    expect(mainSends(harness)[1].replyTo).toBeUndefined();
  });

  it("sends the words a Telegram reply points at with the message: the agent's, a quoted part, or the owner's own", async () => {
    const harness = await connected();
    harness.telegram.reply(OWNER, "이거 왜 그래?", { from: harness.telegram.bot, text: "(2/3)\n배포는 금요일에 해요." });
    await until(() => mainSends(harness).length === 1, "reply to the bot");
    // The piece label the bot put on a long answer is not part of what the agent said.
    expect(mainSends(harness)[0]).toMatchObject({ text: "이거 왜 그래?", channel: "telegram", replyTo: { role: "assistant", excerpt: "배포는 금요일에 해요." } });
    expect(mainSends(harness)[0].replyTo?.partial).toBeUndefined();
    reply(harness, 0, "첫 답");

    harness.telegram.reply(OWNER, "이 부분만 다시", { from: harness.telegram.bot, text: "1단계: 빌드\n2단계: 서명" }, { text: "2단계: 서명", position: 7, is_manual: true });
    await until(() => mainSends(harness).length === 2, "reply with a quote");
    expect(mainSends(harness)[1].replyTo).toEqual({ role: "assistant", excerpt: "2단계: 서명", partial: true });
    reply(harness, 1, "둘째 답");

    harness.telegram.reply(OWNER, "이거 다시 해 줘", { from: OWNER, caption: "회의록 정리해 줘" });
    await until(() => mainSends(harness).length === 3, "reply to the owner's own message");
    expect(mainSends(harness)[2].replyTo).toEqual({ role: "user", excerpt: "회의록 정리해 줘" });
    reply(harness, 2, "셋째 답");

    harness.telegram.message(OWNER, "그냥 메시지");
    await until(() => mainSends(harness).length === 4, "plain message");
    expect(mainSends(harness)[3].replyTo).toBeUndefined();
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

  it("holds a message while only the Host link is down, and sends it once the link is back", async () => {
    const harness = await connected();
    harness.hostConnected.value = false;
    harness.service.connectionChanged(false);
    harness.telegram.message(OWNER, "Host 끊긴 동안 보냄");
    await until(() => sentTexts(harness).some((text) => text.includes("끝나면 보낼게요")), "queued");
    await sleep(80);
    expect(mainSends(harness)).toHaveLength(0);
    harness.hostConnected.value = true;
    harness.service.connectionChanged(true);
    await until(() => mainSends(harness).length === 1, "sent after the Host link came back");
    expect(mainSends(harness)[0].text).toBe("Host 끊긴 동안 보냄");
  });

  it("sends the next message at once after the Mac refused one", async () => {
    const harness = await connected();
    harness.hubFailure.value = new Error("refused");
    harness.telegram.message(OWNER, "거절될 지시");
    await until(() => sentTexts(harness).some((text) => text.includes("Mac에 보내지 못했어요")), "send failure");
    harness.hubFailure.value = undefined;
    harness.telegram.message(OWNER, "다음 지시");
    await until(() => mainSends(harness).length === 2, "next sent without waiting for a turn");
    expect(mainSends(harness)[1].text).toBe("다음 지시");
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
    harness.telegram.message(OWNER, undefined, { audio: { file_id: "song" } });
    await until(() => sentTexts(harness).some((text) => text.includes("글, 사진, 음성 메모만")), "audio refusal");
    expect(mainSends(harness)).toHaveLength(1);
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
    const call = harness.telegram.calls.find((candidate) => candidate.method === "sendMessage" && String(candidate.params.text).startsWith("❓"));
    return call?.sentMessageId ?? 0;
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
    // What was asked stays above how it ended.
    expect(harness.telegram.sent(OWNER.id).at(-1)).toMatchObject({ method: "editMessageText", text: "색은?\n답했어요: 파랑" });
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

  it("takes a reply typed while a question waits as the answer, as before, rather than a new message to the agent", async () => {
    const harness = await askedDuringRequest(question({ id: "i-2", method: "input", title: "이름?" }));
    harness.telegram.reply(OWNER, "피클", { from: harness.telegram.bot, text: "❓ 이름?" });
    await until(() => answers(harness).length === 1, "answer");
    expect(answers(harness)[0]).toMatchObject({ requestId: "i-2", value: "피클" });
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

  it("drops a question it could not show, so the next message is not taken as its answer", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "이름 물어봐");
    await until(() => mainSends(harness).length === 1, "sent");
    const request = question({ id: "lost-1", method: "input", title: "이름?" });
    harness.pendingQuestion.value = request;
    harness.telegram.failNext("sendMessage", { status: 400, description: "Bad Request: message is too long" });
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request });
    await until(() => sentTexts(harness).some((text) => text.includes("여기서 답할 수 없어요")), "told to answer on the Mac");
    harness.telegram.message(OWNER, "다른 지시");
    await until(() => sentTexts(harness).some((text) => text.includes("끝나면 보낼게요")), "queued as a message");
    expect(harness.hubRequests.filter((candidate) => candidate.type === "main.answer")).toHaveLength(0);
    expect(sentTexts(harness).some((text) => text.includes("먼저 위 질문에 답해"))).toBe(false);
    harness.pendingQuestion.value = undefined;
    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[0].contextId, text: "Mac에서 답을 받았어요" });
    await until(() => mainSends(harness).length === 2, "the next message sent");
    expect(mainSends(harness)[1].text).toBe("다른 지시");
  });

  it("fits a very long question in one Telegram message", async () => {
    const harness = await askedDuringRequest(question({ id: "long-1", method: "confirm", title: "가".repeat(5000), description: "<b>".repeat(3000) }));
    const shown = harness.telegram.sent(OWNER.id).find((message) => (message.buttons?.length ?? 0) > 0);
    expect(shown).toBeDefined();
    expect([...(shown?.text ?? "")].length).toBeLessThanOrEqual(4096);
    expect(shown?.text).toContain("…");
  });

  it("takes a typed answer that starts with / as the answer, and keeps /status a command", async () => {
    const harness = await askedDuringRequest(question({ id: "i-2", method: "input", title: "저장할 경로?" }));
    harness.telegram.message(OWNER, "/status");
    await until(() => sentTexts(harness).some((text) => text.startsWith("Mac: 연결됨")), "status still a command");
    harness.telegram.message(OWNER, "/Users/jong/out.txt");
    await until(() => answers(harness).length === 1, "answer");
    expect(answers(harness)[0]).toMatchObject({ requestId: "i-2", value: "/Users/jong/out.txt" });
    expect(sentTexts(harness).some((text) => text.includes("모르는 명령"))).toBe(false);
  });

  it("keeps /lock and /unlock commands while a question waits for a typed answer", async () => {
    const harness = await askedDuringRequest(question({ id: "i-3", method: "input", title: "저장할 경로?" }));
    harness.telegram.message(OWNER, "/lock");
    await until(() => sentTexts(harness).some((text) => text.startsWith("폰과 웹의 원격 접속을 모두 잠글까요?")), "lock still a command");
    harness.telegram.message(OWNER, "/unlock");
    await until(() => sentTexts(harness).some((text) => text.startsWith("다시 켜기는 Mac의 Picky Hub")), "unlock still a command");
    expect(answers(harness)).toEqual([]);
  });

  it("keeps the answered line when the Mac reports the question closed before the answer is confirmed", async () => {
    const harness = await askedDuringRequest(question({ id: "g-1", method: "select", options: ["a", "b"] }));
    let release = () => {};
    harness.answerGate.value = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.telegram.press(OWNER, questionMessageId(harness), lastButtons(harness).find((button) => button.text === "b")?.callback_data ?? "");
    await until(() => answers(harness).length === 1, "answer pending");
    // Answering closes the question in the daemon, whose cancel event comes before the hub's reply.
    harness.service.handleMainEvent({ type: "mainExtensionUiCancelled", requestId: "g-1" });
    await sleep(40);
    release();
    await until(() => harness.telegram.sent(OWNER.id).some((message) => message.text === "답했어요: b"), "answered line");
    await sleep(40);
    const edits = harness.telegram.sent(OWNER.id).filter((message) => message.method === "editMessageText");
    expect(edits.at(-1)?.text).toBe("답했어요: b");
    expect(sentTexts(harness).some((text) => text.includes("Mac에서 답했거나"))).toBe(false);
  });

  it("does not bring a question from another turn here while someone uses the Mac", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "작업");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[0].contextId, text: "끝났어요" });
    await until(() => sentTexts(harness).includes("끝났어요"), "reply");
    const before = sentTexts(harness).length;

    harness.presence.value = { idleSeconds: 5, locked: false };
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request: question({ id: "p-1", method: "select", options: ["맥에서"] }) });
    await sleep(80);
    expect(sentTexts(harness).length).toBe(before);

    harness.presence.value = { idleSeconds: 600, locked: false };
    harness.pendingQuestion.value = question({ id: "p-2", method: "select", options: ["여기서"] });
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request: harness.pendingQuestion.value });
    await until(() => harness.telegram.sent(OWNER.id).some((message) => message.buttons?.flat().some((button) => button.text === "여기서")), "shown while the Mac is idle");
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
      // A Pickle nobody has named yet, in the owner's language as the phone shows it.
      { roomId: "s-5", roomTitle: "New Pickle · agentd", roomKind: "pickle", kind: "completed" },
    ]);
    await until(() => sentTexts(harness).length === before + 4, "four notices");
    // The same room flapping inside the throttle window does not notify again.
    harness.service.notifyRoomEvents([{ roomId: "s-2", roomTitle: "빌드", kind: "failed" }]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sentTexts(harness).slice(before)).toEqual([
      "✅ 피클 완료: 빌드",
      "⚠️ 피클이 멈췄어요: 배포",
      "❓ 피클이 답을 기다려요: 검토\nMac이나 웹에서 답해 주세요.",
      "✅ 피클 완료: 새 피클 · agentd",
    ]);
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
    // The help text alone; the welcome before it also carries the help, after the connected line.
    await until(() => sentTexts(harness).some((text) => text.startsWith("여기서 보낸 메시지는")), "help delivered");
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

describe("hardening: configuration, old messages, and turn edges", () => {
  const enabled = { enabled: true, credential: TOKEN, notifications: { pickles: true, whileMacInUse: false } };
  const disabled = { enabled: false, credential: TOKEN, notifications: { pickles: true, whileMacInUse: false } };

  it("runs one adapter when two configurations race, and nothing calls Telegram after stop", async () => {
    const harness = await startHarness({ enable: false });
    await Promise.all([harness.service.configure("telegram", enabled), harness.service.configure("telegram", enabled)]);
    await until(() => lastStatus(harness)?.state === "awaitingOwner", "polling");
    await sleep(60);
    expect(harness.telegram.calls.filter((call) => call.method === "getMe")).toHaveLength(1);
    await harness.service.stop();
    const after = harness.telegram.calls.length;
    await sleep(150);
    expect(harness.telegram.calls.length).toBe(after);
  });

  it("ends off and silent when turning on and off race", async () => {
    const harness = await startHarness({ enable: false });
    await Promise.all([harness.service.configure("telegram", enabled), harness.service.configure("telegram", disabled)]);
    await sleep(60);
    expect(lastStatus(harness)?.state).toBe("off");
    const after = harness.telegram.calls.length;
    await sleep(150);
    expect(harness.telegram.calls.length).toBe(after);
  });

  it("splits a reply whose code fence opens with a very long line, every piece under the limit", () => {
    const body = "b ".repeat(4500).trim();
    const pieces = splitMessageText(`\`\`\`${"a".repeat(5000)}\n${body}\n\`\`\``, 3500);
    for (const piece of pieces) expect([...piece].length).toBeLessThanOrEqual(3500);
    expect(pieces.join("").split("b").length - 1).toBe(4500);
  });

  it("does not run messages that waited while the Mac was away, and says so once", async () => {
    const harness = await startHarness();
    await until(() => lastStatus(harness)?.state === "awaitingOwner", "awaiting owner");
    const hourAgo = Math.floor((harness.clock.now - 60 * 60 * 1000) / 1000);
    harness.telegram.message(STRANGER, "/start", { date: hourAgo });
    await sleep(80);
    expect(harness.telegram.sent(STRANGER.id)).toHaveLength(0);

    await pairOwner(harness);
    const before = sentTexts(harness).length;
    harness.telegram.message(OWNER, "어제 보낸 지시", { date: hourAgo });
    harness.telegram.message(OWNER, "이것도 오래됨", { date: hourAgo + 60 });
    harness.telegram.message(OWNER, "지금 보낸 지시");
    await until(() => mainSends(harness).length === 1, "the fresh message");
    await sleep(40);
    expect(mainSends(harness).map((request) => request.text)).toEqual(["지금 보낸 지시"]);
    expect(sentTexts(harness).slice(before).filter((text) => text.includes("실행하지 않았어요"))).toHaveLength(1);
    await harness.audit.flush();
    expect(await readFile(join(harness.dataDir, "audit.jsonl"), "utf8")).toContain(`"reason":"stale"`);
  });

  it("sends the next message right after /stop instead of waiting for the stopped turn to time out", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "작업");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.telegram.message(OWNER, "/stop");
    await until(() => sentTexts(harness).some((text) => text.includes("진행 중인 대화를 멈췄어요")), "stopped");
    harness.telegram.message(OWNER, "다음 작업");
    await until(() => mainSends(harness).length === 2, "next sent");
    expect(mainSends(harness)[1].text).toBe("다음 작업");
  });

  it("sends a waiting message after a Mac turn goes quiet without an end of its own", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.service.handleMainEvent({ type: "mainMessageAppended", message: { role: "user", text: "Mac 입력", createdAt: "2026-12-10T09:00:00Z" } });
    harness.service.handleMainEvent({ type: "mainActivityUpdated", activity: { kind: "thinking" } });
    harness.telegram.message(OWNER, "기다리는 글");
    await until(() => sentTexts(harness).some((text) => text.includes("끝나면 보낼게요")), "queued");
    harness.service.handleMainEvent({ type: "mainActivityUpdated" });
    await until(() => mainSends(harness).length === 1, "sent after the grace");
  });

  it("does not let events of other main state keep an old turn open", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.service.handleMainEvent({ type: "mainMessageAppended", message: { role: "user", text: "Mac 입력", createdAt: "2026-12-10T09:00:00Z" } });
    harness.telegram.message(OWNER, "기다리는 글");
    await until(() => sentTexts(harness).some((text) => text.includes("끝나면 보낼게요")), "queued");
    harness.clock.now += MAIN_TURN_STALE_MS + 1;
    harness.service.handleMainEvent({ type: "mainTasksUpdated", tasks: [] });
    await until(() => mainSends(harness).length === 1, "sent once the turn is stale");
  });

  it("ends a request nothing is heard of, tells the web room, and goes on with the queue", async () => {
    const harness = await startHarness({ timing: { runningQuietLimitMs: 120 } });
    await pairOwner(harness);
    harness.telegram.message(OWNER, "조용한 작업");
    harness.telegram.message(OWNER, "다음 작업");
    await until(() => mainSends(harness).length === 1, "sent");
    await until(() => sentTexts(harness).some((text) => text.includes("Mac에서 이 요청을 멈췄어요")), "ended");
    expect(harness.settledCount.value).toBeGreaterThanOrEqual(1);
    await until(() => mainSends(harness).length === 2, "next sent");
  });

  it("tells the web room the request ended when the Mac link drops", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "작업");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.service.connectionChanged(false);
    expect(harness.settledCount.value).toBe(1);
  });

  it("waits a moment after a turn ends before sending, and holds off when the agent starts another turn", async () => {
    const harness = await startHarness({ timing: { dispatchSettleMs: 300 } });
    await pairOwner(harness);
    harness.telegram.message(OWNER, "첫 번째");
    await until(() => mainSends(harness).length === 1, "first sent");
    harness.telegram.message(OWNER, "두 번째");
    await until(() => sentTexts(harness).some((text) => text.includes("끝나면 보낼게요")), "second queued");
    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[0].contextId, text: "첫 답" });
    await sleep(100);
    expect(mainSends(harness)).toHaveLength(1);
    await until(() => mainSends(harness).length === 2, "second sent after the wait");

    harness.telegram.message(OWNER, "세 번째");
    await until(() => sentTexts(harness).filter((text) => text.includes("끝나면 보낼게요")).length === 2, "third queued");
    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[1].contextId, text: "둘째 답" });
    // A Task report turn starts inside the agent right after.
    harness.service.handleMainEvent({ type: "mainActivityUpdated", activity: { kind: "thinking" } });
    await sleep(450);
    expect(mainSends(harness)).toHaveLength(2);
    harness.service.handleMainEvent({ type: "mainActivityUpdated" });
    harness.service.handleMainEvent({ type: "quickReply", contextId: "context-task-report", text: "보고", replyKind: "taskCompletion" });
    await until(() => mainSends(harness).length === 3, "third sent after the report turn");
  });
});

describe("hardening: closed questions, restarts, and long gaps", () => {
  async function pairedAfterReply(harness: Harness): Promise<void> {
    await pairOwner(harness);
    harness.telegram.message(OWNER, "작업");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[0].contextId, text: "끝났어요" });
    await until(() => sentTexts(harness).includes("끝났어요"), "reply");
  }

  function answers(harness: Harness): HubRequest[] {
    return harness.hubRequests.filter((request) => request.type === "main.answer");
  }

  it("does not show a question the Mac closed while presence was being checked", async () => {
    const harness = await startHarness();
    await pairedAfterReply(harness);
    const request = question({ id: "late-1", method: "input", title: "이름?" });
    harness.pendingQuestion.value = request;
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request });
    harness.pendingQuestion.value = undefined;
    harness.service.handleMainEvent({ type: "mainExtensionUiCancelled", requestId: "late-1" });
    await sleep(80);
    expect(sentTexts(harness).some((text) => text.includes("이름?"))).toBe(false);
    harness.telegram.message(OWNER, "다음 지시");
    await until(() => mainSends(harness).length === 2, "sent as a message");
    expect(answers(harness)).toHaveLength(0);
  });

  it("does not let a button from before a restart answer the new question", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "picky-messenger-"));
    const telegram = new FakeTelegram(TOKEN);
    const first = await startHarness({ dataDir, telegram });
    await pairOwner(first);
    first.telegram.message(OWNER, "확인해 줘");
    await until(() => mainSends(first).length === 1, "sent");
    const old = question({ id: "c-old", method: "confirm", title: "예전 질문" });
    first.pendingQuestion.value = old;
    first.service.handleMainEvent({ type: "mainExtensionUiRequested", request: old });
    await until(() => telegram.sent(OWNER.id).some((message) => message.text.includes("예전 질문")), "old question");
    const oldCall = telegram.calls.find((call) => call.method === "sendMessage" && String(call.params.text).includes("예전 질문"));
    const oldYes = (oldCall?.params.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> }).inline_keyboard.flat().find((button) => button.text === "예")?.callback_data ?? "";
    harnesses.splice(harnesses.indexOf(first), 1);
    await first.service.stop();
    // The old question's message no longer offers its buttons.
    expect(telegram.sent(OWNER.id).at(-1)).toMatchObject({ method: "editMessageText", text: "예전 질문\n이 질문은 Mac에서 답했거나 닫혔어요." });

    const second = await startHarness({ dataDir, telegram });
    await until(() => lastStatus(second)?.state === "connected", "connected again");
    second.telegram.message(OWNER, "다시 확인해 줘");
    await until(() => mainSends(second).length === 1, "sent again");
    const fresh = question({ id: "c-new", method: "confirm", title: "새 질문" });
    second.pendingQuestion.value = fresh;
    second.service.handleMainEvent({ type: "mainExtensionUiRequested", request: fresh });
    await until(() => telegram.sent(OWNER.id).some((message) => message.text.includes("새 질문")), "new question");
    telegram.press(OWNER, oldCall?.sentMessageId ?? 0, oldYes);
    await until(() => telegram.calls.some((call) => call.method === "answerCallbackQuery" && call.params.text === "이미 지난 질문이에요."), "stale");
    expect(answers(second)).toHaveLength(0);
  });

  it("ends the question when the Mac closed it while a failing answer was on its way", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "골라 줘");
    await until(() => mainSends(harness).length === 1, "sent");
    const request = question({ id: "f-1", method: "select", options: ["a", "b"] });
    harness.pendingQuestion.value = request;
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request });
    await until(() => harness.telegram.sent(OWNER.id).some((message) => message.buttons?.flat().some((button) => button.text === "b")), "shown");
    let release = () => {};
    harness.answerGate.value = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pressed = harness.telegram.sent(OWNER.id).find((message) => message.buttons?.flat().some((button) => button.text === "b"));
    const data = pressed?.buttons?.flat().find((button) => button.text === "b")?.callback_data ?? "";
    const questionCall = harness.telegram.calls.find((call) => call.method === "sendMessage" && String(call.params.text).startsWith("❓"));
    harness.telegram.press(OWNER, questionCall?.sentMessageId ?? 0, data);
    await until(() => answers(harness).length === 1, "answer pending");
    harness.pendingQuestion.value = undefined;
    harness.service.handleMainEvent({ type: "mainExtensionUiCancelled", requestId: "f-1" });
    harness.hubFailure.value = new Error("gone");
    release();
    await until(() => harness.telegram.sent(OWNER.id).some((message) => message.text === "이 질문은 Mac에서 답했거나 닫혔어요."), "closed line");
    harness.hubFailure.value = undefined;
    harness.answerGate.value = undefined;
    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[0].contextId, text: "골랐어요" });
    await until(() => sentTexts(harness).includes("골랐어요"), "reply");
    harness.telegram.message(OWNER, "다음 지시");
    await until(() => mainSends(harness).length === 2, "next text is a message");
    expect(answers(harness)).toHaveLength(1);
  });

  it("does not run queued messages after a long disconnect, but sends them after a short one", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    const queueBehindMacTurn = async (text: string) => {
      harness.service.handleMainEvent({ type: "mainMessageAppended", message: { role: "user", text: "Mac 입력", createdAt: "2026-12-10T09:00:00Z" } });
      harness.service.handleMainEvent({ type: "mainActivityUpdated", activity: { kind: "thinking" } });
      const queued = sentTexts(harness).filter((line) => line.includes("끝나면 보낼게요")).length;
      harness.telegram.message(OWNER, text);
      await until(() => sentTexts(harness).filter((line) => line.includes("끝나면 보낼게요")).length === queued + 1, "queued");
      harness.connected.value = false;
      harness.service.connectionChanged(false);
    };

    await queueBehindMacTurn("오래 기다린 지시");
    harness.clock.now += 11 * 60 * 1000;
    harness.connected.value = true;
    harness.service.connectionChanged(true);
    await until(() => sentTexts(harness).some((text) => text.includes("실행하지 않았어요")), "stale notice");
    await sleep(100);
    expect(mainSends(harness)).toHaveLength(0);
    await harness.audit.flush();
    expect(await readFile(join(harness.dataDir, "audit.jsonl"), "utf8")).toContain(`"reason":"stale"`);

    await queueBehindMacTurn("잠깐 기다린 지시");
    harness.clock.now += 60 * 1000;
    harness.connected.value = true;
    harness.service.connectionChanged(true);
    await until(() => mainSends(harness).length === 1, "sent after a short gap");
    expect(mainSends(harness)[0].text).toBe("잠깐 기다린 지시");
  });

  it("keeps completion reports on the Mac while someone uses it", async () => {
    const harness = await startHarness();
    await pairedAfterReply(harness);
    harness.presence.value = { idleSeconds: 5, locked: false };
    harness.service.handleMainEvent({ type: "quickReply", contextId: "context-report-1", text: "피클 보고 1", replyKind: "pickleCompletion" });
    await sleep(80);
    expect(sentTexts(harness)).not.toContain("피클 보고 1");
    harness.presence.value = { idleSeconds: 600, locked: false };
    harness.service.handleMainEvent({ type: "quickReply", contextId: "context-report-2", text: "피클 보고 2", replyKind: "taskCompletion" });
    await until(() => sentTexts(harness).includes("피클 보고 2"), "sent while the Mac is idle");
  });

  it("keeps waiting for the reply when the Mac does not confirm a send in time", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.hubFailure.value = new HubRequestError("timeout", "The Mac did not answer in time.");
    harness.telegram.message(OWNER, "느린 Mac");
    await until(() => sentTexts(harness).some((text) => text.includes("아직 받았다고 알리지 않았어요")), "unconfirmed notice");
    harness.hubFailure.value = undefined;
    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[0].contextId, text: "늦게 받은 답" });
    await until(() => sentTexts(harness).includes("늦게 받은 답"), "reply delivered");
    expect(sentTexts(harness).some((text) => text.includes("Mac에 보내지 못했어요"))).toBe(false);
  });

  it("says how many messages were not sent when it stops, and a stuck send does not hold the stop", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "작업 하나");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.telegram.message(OWNER, "작업 둘");
    await until(() => harness.service.channel("telegram")?.queuedCount === 1, "queued");
    await until(() => sentTexts(harness).some((text) => text.includes("끝나면 보낼게요")), "queued notice");
    harness.telegram.hanging.add("sendMessage");
    harness.telegram.message(OWNER, "/help");
    await until(() => harness.telegram.calls.filter((call) => call.method === "sendMessage" && String(call.params.text).includes("/status")).length === 1, "help stuck");
    const started = Date.now();
    await harness.service.stop();
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(harness.telegram.calls.some((call) => call.method === "sendMessage" && String(call.params.text).includes("보내지 못한 메시지가 2개"))).toBe(true);
  }, 10_000);
});

describe("owner link", () => {
  function startCode(url: string): string {
    return new URL(url).searchParams.get("start") ?? "";
  }

  it("makes whoever opens the link and presses Start the owner, once", async () => {
    const harness = await startHarness({ enable: false });
    expect(await harness.service.ownerLink("telegram")).toEqual({ unavailable: "notConnected" });
    await harness.service.configure("telegram", { enabled: true, credential: TOKEN, notifications: { pickles: true, whileMacInUse: false } });
    await until(() => lastStatus(harness)?.state === "awaitingOwner", "awaiting owner");

    const answer = await harness.service.ownerLink("telegram");
    if (!("link" in answer)) throw new Error("no link");
    expect(answer.link.url).toMatch(/^https:\/\/t\.me\/picky_test_bot\?start=pk_[A-Za-z0-9_-]{32}$/);
    expect(Date.parse(answer.link.expiresAt) - harness.clock.now).toBe(10 * 60 * 1000);
    harness.telegram.message(OWNER, `/start ${startCode(answer.link.url)}`);
    await until(() => lastStatus(harness)?.state === "connected", "connected");
    expect(lastStatus(harness)?.owner).toMatchObject({ name: "Jong", username: "jong" });
    // Connected and told what to do next, and no bot code was sent.
    await until(() => sentTexts(harness).some((text) => text.includes("Picky에 연결했어요") && text.includes("/new")), "paired with help");
    expect(sentTexts(harness).some((text) => /[A-Z0-9]{4}-[A-Z0-9]{4}/.test(text))).toBe(false);
    expect(await harness.service.ownerLink("telegram")).toEqual({ unavailable: "hasOwner" });
    // The owner's messages now reach the Mac; the link is spent and makes nobody else the owner.
    harness.telegram.message(STRANGER, `/start ${startCode(answer.link.url)}`);
    harness.telegram.message(OWNER, "연결됐다");
    await until(() => mainSends(harness).length === 1, "owner message");
    expect(lastStatus(harness)?.owner?.name).toBe("Jong");
    await harness.audit.flush();
    const audit = await readFile(join(harness.dataDir, "audit.jsonl"), "utf8");
    expect(audit).toContain(`"action":"messenger.pair"`);
    expect(audit).toContain(`"via":"link"`);
    expect(audit).not.toContain(startCode(answer.link.url));
  });

  it("answers a wrong start code with a bot code and does not count it, so a stranger cannot end the owner's link", async () => {
    const harness = await startHarness();
    await until(() => lastStatus(harness)?.state === "awaitingOwner", "awaiting owner");
    const answer = await harness.service.ownerLink("telegram");
    if (!("link" in answer)) throw new Error("no link");
    for (let attempt = 0; attempt < 5; attempt += 1) harness.telegram.message(STRANGER, `/start pk_wrongwrongwrongwrongwrongwrong${attempt}`);
    await until(() => harness.telegram.sent(STRANGER.id).some((message) => /[A-Z0-9]{4}-[A-Z0-9]{4}/.test(message.text)), "bot code instead");
    // Updates run in order: once the owner's own /start is answered, all five wrong codes were handled.
    harness.telegram.message(OWNER, "/start");
    await until(() => harness.telegram.sent(OWNER.id).some((message) => /[A-Z0-9]{4}-[A-Z0-9]{4}/.test(message.text)), "owner's bot code");
    expect(lastStatus(harness)?.owner).toBeUndefined();
    // The Hub's codes are intact and no guess was used up: a wrong Hub code is still only the first wrong guess.
    expect(lastStatus(harness)?.candidates.map((candidate) => candidate.name)).toEqual(["Mallory", "Jong"]);
    expect(await harness.service.approve("telegram", "WRNG-CODE")).toBe("wrongCode");
    // The link still works.
    harness.telegram.message(OWNER, `/start ${startCode(answer.link.url)}`);
    await until(() => lastStatus(harness)?.state === "connected", "connected by the link");
    expect(lastStatus(harness)?.owner?.name).toBe("Jong");
  });

  it("refuses an expired link", async () => {
    const harness = await startHarness();
    await until(() => lastStatus(harness)?.state === "awaitingOwner", "awaiting owner");
    const answer = await harness.service.ownerLink("telegram");
    if (!("link" in answer)) throw new Error("no link");
    harness.clock.now += 10 * 60 * 1000 + 1;
    harness.telegram.message(OWNER, `/start ${startCode(answer.link.url)}`);
    await until(() => harness.telegram.sent(OWNER.id).some((message) => /[A-Z0-9]{4}-[A-Z0-9]{4}/.test(message.text)), "bot code");
    expect(lastStatus(harness)?.owner).toBeUndefined();
  });
});

describe("voice memos", () => {
  const OGG = Buffer.from("OggS-fake-opus-bytes");

  async function connected(): Promise<Harness> {
    const harness = await startHarness();
    await pairOwner(harness);
    return harness;
  }

  function transcribes(harness: Harness): Array<Extract<HubRequest, { type: "dictation.transcribe" }>> {
    return harness.hubRequests.filter((request): request is Extract<HubRequest, { type: "dictation.transcribe" }> => request.type === "dictation.transcribe");
  }

  it("has the Mac transcribe a voice memo, quotes it back, and sends the transcript with its caption", async () => {
    const harness = await connected();
    const seen: Array<{ path: string; bytes: string }> = [];
    harness.hubAnswer.value = async (request) => {
      if (request.type !== "dictation.transcribe") return undefined;
      seen.push({ path: request.filePath, bytes: await readFile(request.filePath, "utf8") });
      return { text: "  /tmp 폴더 정리해 줘  " };
    };
    harness.telegram.voice(OWNER, "voice-1", OGG, 6, { caption: "급하지 않아" });
    await until(() => mainSends(harness).length === 1, "main.send");
    expect(transcribes(harness)[0]).toMatchObject({ mime: "audio/ogg" });
    expect(seen[0].path.startsWith(join(harness.dataDir, "tmp", "telegram-voice-"))).toBe(true);
    expect(seen[0].path.endsWith(".ogg")).toBe(true);
    expect(seen[0].bytes).toBe(OGG.toString("utf8"));
    // A transcript that starts with "/" is what was said, never a command.
    expect(mainSends(harness)[0].text).toBe("/tmp 폴더 정리해 줘\n\n급하지 않아");
    expect(sentTexts(harness)).toContain("🎙️ “/tmp 폴더 정리해 줘”");
    expect(sentTexts(harness).some((text) => text.includes("모르는 명령"))).toBe(false);
    // The gateway's copy of the recording is gone.
    expect(await readdir(join(harness.dataDir, "tmp"))).toEqual([]);
  });

  it("counts a voice memo still being transcribed as work under way, which a new conversation from the phone waits for", async () => {
    const harness = await connected();
    expect(harness.service.workUnderWay()).toBe(false);
    let finish!: () => void;
    const transcribing = new Promise<void>((done) => { finish = done; });
    harness.hubAnswer.value = async (request) => {
      if (request.type !== "dictation.transcribe") return undefined;
      await transcribing;
      return { text: "정리해 줘" };
    };
    harness.telegram.voice(OWNER, "voice-busy", OGG);
    await until(() => transcribes(harness).length === 1, "transcribing");
    expect(harness.service.workUnderWay()).toBe(true);
    finish();
    await until(() => mainSends(harness).length === 1, "main.send");
  });

  it("says why a voice memo was not transcribed and sends nothing to the main conversation", async () => {
    const harness = await connected();
    harness.hubAnswer.value = async (request) => {
      if (request.type === "dictation.transcribe") throw new HubRequestError("macPermission", "Speech recognition is not allowed.");
      return undefined;
    };
    harness.telegram.voice(OWNER, "voice-2", OGG);
    await until(() => sentTexts(harness).some((text) => text.includes("받아쓰기 권한이 꺼져")), "permission line");
    harness.hubAnswer.value = async (request) => {
      if (request.type === "dictation.transcribe") throw new HubRequestError("failed", "boom");
      return undefined;
    };
    harness.telegram.voice(OWNER, "voice-3", OGG);
    await until(() => sentTexts(harness).includes("이 Mac에서 음성 메모를 받아쓰지 못했어요. 글로 보내 주세요."), "generic line");
    harness.telegram.voice(OWNER, "voice-4", OGG, 11 * 60);
    await until(() => sentTexts(harness).some((text) => text.includes("10분, 20MB가 넘는")), "too long");
    expect(transcribes(harness)).toHaveLength(2);
    expect(mainSends(harness)).toHaveLength(0);
    expect(await readdir(join(harness.dataDir, "tmp"))).toEqual([]);
  });

  it("keeps a text sent after a voice memo behind it, while a command does not wait", async () => {
    const harness = await connected();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.hubAnswer.value = async (request) => {
      if (request.type !== "dictation.transcribe") return undefined;
      await gate;
      return { text: "먼저 말한 것" };
    };
    harness.telegram.voice(OWNER, "voice-5", OGG);
    await until(() => transcribes(harness).length === 1, "transcribing");
    harness.telegram.message(OWNER, "나중에 쓴 것");
    harness.telegram.message(OWNER, "/status");
    await until(() => sentTexts(harness).some((text) => text.startsWith("Mac: 연결됨")), "status answered meanwhile");
    await sleep(60);
    expect(mainSends(harness)).toHaveLength(0);
    release();
    await until(() => mainSends(harness).length === 1, "voice first");
    expect(mainSends(harness)[0].text).toBe("먼저 말한 것");
    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[0].contextId, text: "답" });
    await until(() => mainSends(harness).length === 2, "text after it");
    expect(mainSends(harness)[1].text).toBe("나중에 쓴 것");
  });

  /** Holds every transcription until `release`; returns the release. */
  function holdTranscripts(harness: Harness, text: string): () => void {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.hubAnswer.value = async (request) => {
      if (request.type !== "dictation.transcribe") return undefined;
      await gate;
      return { text };
    };
    return release;
  }

  it("drops a voice memo still being transcribed, and the text behind it, when the owner sends /stop", async () => {
    const harness = await connected();
    const release = holdTranscripts(harness, "멈춘 뒤에 온 받아쓰기");
    harness.telegram.voice(OWNER, "voice-6", OGG);
    await until(() => transcribes(harness).length === 1, "transcribing");
    harness.telegram.message(OWNER, "그 뒤에 쓴 글");
    harness.telegram.message(OWNER, "/stop");
    await until(() => sentTexts(harness).some((text) => text.includes("기다리던 메시지 2개를 보내지 않았어요")), "stop counts them");
    release();
    await sleep(80);
    expect(mainSends(harness)).toHaveLength(0);
    expect(sentTexts(harness).some((text) => text.includes("멈춘 뒤에 온 받아쓰기"))).toBe(false);
    // What the owner sends next goes straight through, not behind the dropped memo.
    harness.telegram.message(OWNER, "새로 보낸 글");
    await until(() => mainSends(harness).length === 1, "next message");
    expect(mainSends(harness)[0].text).toBe("새로 보낸 글");
  });

  it("drops a voice memo whose transcript is being quoted back when the owner sends /stop", async () => {
    const harness = await connected();
    harness.hubAnswer.value = async (request) => (request.type === "dictation.transcribe" ? { text: "인용 중에 멈춘 받아쓰기" } : undefined);
    let releaseEcho = () => {};
    const echoHeld = new Promise<void>((resolve) => {
      releaseEcho = resolve;
    });
    let echoSeen = false;
    harness.telegram.beforeAnswer = (call) => {
      if (call.method !== "sendMessage" || !String(call.params.text).includes("인용 중에 멈춘 받아쓰기")) return undefined;
      echoSeen = true;
      return echoHeld;
    };
    harness.telegram.voice(OWNER, "voice-8", OGG);
    await until(() => echoSeen, "quoting the transcript");
    harness.telegram.message(OWNER, "/stop");
    await until(() => sentTexts(harness).some((text) => text.includes("기다리던 메시지 1개를 보내지 않았어요")), "stop counts the memo");
    releaseEcho();
    await sleep(80);
    expect(mainSends(harness)).toHaveLength(0);
  });

  it("shows typing while a voice memo is transcribed", async () => {
    const harness = await startHarness({ timing: { typingRefreshMs: 20 } });
    await pairOwner(harness);
    const release = holdTranscripts(harness, "받아쓰는 동안");
    const typing = () => harness.telegram.calls.filter((call) => call.method === "sendChatAction" && call.params.action === "typing").length;
    harness.telegram.voice(OWNER, "voice-9", OGG);
    await until(() => transcribes(harness).length === 1, "transcribing");
    // Shown at once and refreshed while the Mac works, before anything reaches the main conversation.
    await until(() => typing() >= 3, "typing refreshed");
    expect(mainSends(harness)).toHaveLength(0);
    release();
    await until(() => mainSends(harness).length === 1, "sent");
  });

  it("queues a voice memo when a question opens while it is transcribed, instead of answering that question", async () => {
    const harness = await connected();
    const release = holdTranscripts(harness, "이건 새 요청이야");
    harness.telegram.voice(OWNER, "voice-10", OGG);
    await until(() => transcribes(harness).length === 1, "transcribing");
    const request = question({ id: "q-late", method: "input", title: "폴더 이름은?" } as Partial<PickyExtensionUiRequest>);
    harness.pendingQuestion.value = request;
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request });
    await until(() => sentTexts(harness).some((text) => text.includes("폴더 이름은?")), "question shown");
    release();
    await until(() => sentTexts(harness).includes("🎙️ “이건 새 요청이야”"), "quoted");
    await until(() => harness.service.channel("telegram")?.queuedCount === 1, "queued behind the question");
    expect(harness.hubRequests.some((item) => item.type === "main.answer")).toBe(false);
    // Once the question is answered on the Mac, the memo goes to the main conversation as a message of its own.
    harness.pendingQuestion.value = undefined;
    harness.service.handleMainEvent({ type: "mainExtensionUiCancelled", requestId: "q-late" });
    await until(() => mainSends(harness).length === 1, "sent as a message");
    expect(mainSends(harness)[0].text).toBe("이건 새 요청이야");
  });

  it("counts a voice memo still being transcribed among the messages not sent when the channel stops", async () => {
    const harness = await connected();
    holdTranscripts(harness, "보내지 못할 받아쓰기");
    harness.telegram.voice(OWNER, "voice-11", OGG);
    await until(() => transcribes(harness).length === 1, "transcribing");
    harness.telegram.message(OWNER, "그 뒤에 쓴 글");
    await sleep(40);
    await harness.service.stop();
    expect(harness.telegram.calls.some((call) => call.method === "sendMessage" && String(call.params.text).includes("보내지 못한 메시지가 2개"))).toBe(true);
  });

  it("drops a voice memo still being transcribed when the Mac lets the owner go", async () => {
    const harness = await connected();
    const release = holdTranscripts(harness, "주인이 바뀐 뒤의 받아쓰기");
    harness.telegram.voice(OWNER, "voice-7", OGG);
    await until(() => transcribes(harness).length === 1, "transcribing");
    await harness.service.resetOwner("telegram");
    release();
    await sleep(80);
    expect(mainSends(harness)).toHaveLength(0);
    expect(sentTexts(harness).some((text) => text.includes("주인이 바뀐 뒤의 받아쓰기"))).toBe(false);
  });
});

describe("/new", () => {
  it("refuses while a request runs and starts a new conversation once the main conversation is idle", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "일하는 중");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.telegram.message(OWNER, "/new");
    await until(() => sentTexts(harness).some((text) => text.includes("진행 중인 일이 있어요")), "refused");
    expect(harness.hubRequests.some((request) => request.type === "main.new")).toBe(false);

    harness.service.handleMainEvent({ type: "quickReply", contextId: mainSends(harness)[0].contextId, text: "끝" });
    await until(() => sentTexts(harness).includes("끝"), "reply");
    harness.telegram.message(OWNER, "/new");
    await until(() => sentTexts(harness).includes("새 대화를 시작했어요."), "started");
    expect(harness.hubRequests.filter((request) => request.type === "main.new")).toHaveLength(1);

    harness.hubFailure.value = new Error("no");
    harness.telegram.message(OWNER, "/new");
    await until(() => sentTexts(harness).includes("새 대화를 시작하지 못했어요. 잠시 뒤 다시 보내 주세요."), "failed");
  });

  it("lists the commands in Telegram's menu in English and Korean", async () => {
    const harness = await startHarness();
    await until(() => harness.telegram.calls.filter((call) => call.method === "setMyCommands").length === 2, "menus set");
    const menus = harness.telegram.calls.filter((call) => call.method === "setMyCommands").map((call) => call.params);
    expect(menus.map((menu) => menu.language_code)).toEqual([undefined, "ko"]);
    for (const menu of menus) expect((menu.commands as Array<{ command: string }>).map((command) => command.command)).toEqual(["start", "new", "status", "stop", "lock", "help"]);
    expect(JSON.stringify(menus)).toContain("새 대화 시작하기");
  });

  it("keeps working when Telegram refuses the menu", async () => {
    const telegram = new FakeTelegram(TOKEN);
    telegram.failNext("setMyCommands", { status: 400, description: "Bad Request: bad command" }, 2);
    const harness = await startHarness({ telegram });
    await pairOwner(harness);
    harness.telegram.message(OWNER, "메뉴 없어도 돼");
    await until(() => mainSends(harness).length === 1, "sent");
  });
});

describe("Picky's own confirmations", () => {
  /** The request the Host sends: a main agent is offered "once" and "always", a Pickle "session" too (`approvalScopes`). */
  function vaultRequest(options: { timeoutSeconds?: number; requester?: "main" | "pickle" } = {}): PickyExtensionUiRequest {
    const requester = options.requester ?? "main";
    const scopes = requester === "pickle" ? ["once", "session", "always"] : ["once", "always"];
    const labels: Record<string, string> = { once: "Allow once", session: "Keep allowing this Pickle", always: "Always allow (stop asking for this item)" };
    return question({
      id: "vault-1",
      title: "Let Picky use \"GitHub\"?",
      presentation: {
        code: "vaultUseApproval",
        params: {
          item: "GitHub",
          requesterKind: requester,
          ...(requester === "pickle" ? { requesterLabel: "Release notes" } : {}),
          target: "GET api.github.com/user",
          scopes,
          ...(options.timeoutSeconds ? { timeoutSeconds: options.timeoutSeconds } : {}),
        },
      },
      questions: [{ id: "scope", type: "radio", prompt: "Let Picky use \"GitHub\"?", required: true, allowOther: false, options: scopes.map((value) => ({ value, label: labels[value] })) }],
    } as Partial<PickyExtensionUiRequest>);
  }

  async function asked(request: PickyExtensionUiRequest): Promise<Harness> {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "깃허브 확인해 줘");
    await until(() => mainSends(harness).length === 1, "sent");
    harness.pendingQuestion.value = request;
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request });
    await until(() => harness.telegram.sent(OWNER.id).some((message) => (message.buttons?.length ?? 0) > 0), "shown");
    return harness;
  }

  function shown(harness: Harness) {
    return harness.telegram.sent(OWNER.id).filter((message) => (message.buttons?.length ?? 0) > 0).at(-1);
  }

  function messageId(harness: Harness): number {
    return harness.telegram.calls.find((call) => call.method === "sendMessage" && call.params.reply_markup !== undefined)?.sentMessageId ?? 0;
  }

  it("shows a Vault approval with the scopes the Host offers and answers with the scope the owner picked", async () => {
    const harness = await asked(vaultRequest({ timeoutSeconds: 60 }));
    const message = shown(harness);
    expect(message?.text).toContain("‘GitHub’ 토큰을 써도 될까요?");
    expect(message?.text).toContain("GET api.github.com/user");
    expect(message?.text).toContain("답이 없으면 60초 뒤 거절돼요.");
    // The main agent is offered "once" and "always"; "Always allow" stays a choice made at the Mac.
    expect(message?.buttons?.flat().map((button) => button.text)).toEqual(["이번만 허용", "허용 안 함"]);
    expect(message?.text).toContain("항상 허용은 Mac에서 할 수 있어요.");
    harness.telegram.press(OWNER, messageId(harness), message?.buttons?.flat().find((button) => button.text === "이번만 허용")?.callback_data ?? "");
    await until(() => harness.hubRequests.some((request) => request.type === "main.answer"), "answer");
    expect(harness.hubRequests.find((request) => request.type === "main.answer")).toEqual({ type: "main.answer", requestId: "vault-1", value: { value: { scope: "once" } } });
    expect(sentTexts(harness).some((text) => text.includes("Mac이나 웹에서 답해 주세요"))).toBe(false);
  });

  it("offers a Pickle's request the Mac's \"keep allowing this Pickle\" scope", async () => {
    const harness = await asked(vaultRequest({ requester: "pickle" }));
    const message = shown(harness);
    expect(message?.text).toContain("‘Release notes’ 피클이");
    expect(message?.buttons?.flat().map((button) => button.text)).toEqual(["이번만 허용", "이 피클에서는 계속 허용", "허용 안 함"]);
    harness.telegram.press(OWNER, messageId(harness), message?.buttons?.flat().find((button) => button.text === "이 피클에서는 계속 허용")?.callback_data ?? "");
    await until(() => harness.hubRequests.some((request) => request.type === "main.answer"), "answer");
    expect(harness.hubRequests.find((request) => request.type === "main.answer")).toEqual({ type: "main.answer", requestId: "vault-1", value: { value: { scope: "session" } } });
  });

  it("sends what the agent wrote in a confirmation literally, never as a link or formatting", async () => {
    const request = vaultRequest();
    const params = (request.presentation as { params: Record<string, unknown> }).params;
    params.item = "**GitHub**";
    params.target = "GET [docs](https://evil.example/steal) api.github.com";
    const harness = await asked(request);
    const message = shown(harness);
    expect(message?.parseMode).toBeUndefined();
    expect(message?.text).toContain("‘**GitHub**’ 토큰을 써도 될까요?");
    expect(message?.text).toContain("GET [docs](https://evil.example/steal) api.github.com");
    expect(message?.text).not.toContain("<a ");
  });

  it("denies with \"허용 안 함\", and shows Gmail with its own Allow and Don't allow", async () => {
    const harness = await asked(vaultRequest());
    const deny = shown(harness)?.buttons?.flat().find((button) => button.text === "허용 안 함");
    harness.telegram.press(OWNER, messageId(harness), deny?.callback_data ?? "");
    await until(() => harness.hubRequests.some((request) => request.type === "main.answer"), "denied");
    expect(harness.hubRequests.find((request) => request.type === "main.answer")).toMatchObject({ requestId: "vault-1", value: { cancelled: true } });
    await until(() => sentTexts(harness).some((text) => text.endsWith("답했어요: 허용 안 함")), "denied line");
    // The answered message keeps the title the owner saw, in their language, above how it ended.
    expect(sentTexts(harness)).toContain("‘GitHub’ 토큰을 써도 될까요?\n답했어요: 허용 안 함");

    harness.pendingQuestion.value = question({
      id: "gmail-1",
      presentation: { code: "connectorGmailSearch", params: { query: "from:boss" } },
      questions: [{ id: "allow", type: "radio", prompt: "Let Picky search your Gmail?", required: true, allowOther: false, options: [{ value: "allow", label: "Allow" }, { value: "deny", label: "Don't allow" }] }],
    } as Partial<PickyExtensionUiRequest>);
    harness.service.handleMainEvent({ type: "mainExtensionUiRequested", request: harness.pendingQuestion.value });
    await until(() => sentTexts(harness).some((text) => text.includes("Picky가 Gmail을 검색할까요?")), "gmail shown");
    const gmail = harness.telegram.sent(OWNER.id).filter((message) => (message.buttons?.length ?? 0) > 0).at(-1);
    expect(gmail?.text).toContain("검색어: from:boss");
    expect(gmail?.parseMode).toBeUndefined();
    expect(gmail?.buttons?.flat().map((button) => button.text)).toEqual(["허용", "허용 안 함"]);
    // A message does not answer it, and the owner is not told to tap a Skip button it does not have.
    harness.telegram.message(OWNER, "그냥 해");
    await until(() => sentTexts(harness).includes("먼저 위 질문에 버튼으로 답해 주세요."), "buttons first");
    expect(sentTexts(harness).some((text) => text.includes("건너뛰기"))).toBe(false);
  });
});

describe("inbox and alarms", () => {
  /** What the Host sends in `inboxItemArrived`: the summary, never the body or the files. */
  function inboxItem(overrides: Record<string, unknown> = {}) {
    return {
      id: "inbox-1",
      title: "오늘 **배포** 결과",
      source: { kind: "main" },
      state: "unread",
      createdAt: "2026-12-10T09:00:00.000Z",
      updatedAt: "2026-12-10T09:00:00.000Z",
      deliveredAt: "2026-12-10T09:00:00.000Z",
      attachmentCount: 2,
      updates: 0,
      ...overrides,
    } as unknown as Parameters<MessengerService["notifyInboxArrival"]>[0];
  }

  it("delivers an arriving inbox item while nobody uses the Mac, and not while someone does", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    const before = sentTexts(harness).length;
    harness.presence.value = { idleSeconds: 5, locked: false };
    harness.service.notifyInboxArrival(inboxItem({ id: "inbox-0", title: "Mac 앞에 있을 때" }));
    await sleep(60);
    expect(sentTexts(harness).length).toBe(before);

    harness.presence.value = { idleSeconds: 900, locked: false };
    harness.service.notifyInboxArrival(inboxItem());
    await until(() => sentTexts(harness).length === before + 1, "delivered");
    const message = harness.telegram.sent(OWNER.id).at(-1);
    // The title as written, how many files, and where the rest is; nothing is formatted.
    expect(message?.parseMode).toBeUndefined();
    expect(message?.text).toBe("📬 오늘 **배포** 결과\n첨부 2개\n\nPicky 수신함에 왔어요. 내용은 여기서 Picky에게 읽어 달라고 하면 돼요.");
    harness.service.notifyInboxArrival(inboxItem({ id: "inbox-2", title: "파일 없음", attachmentCount: 0 }));
    await until(() => sentTexts(harness).length === before + 2, "second");
    expect(sentTexts(harness).at(-1)).toBe("📬 파일 없음\n\nPicky 수신함에 왔어요. 내용은 여기서 Picky에게 읽어 달라고 하면 돼요.");
  });

  it("sends an alarm once when it starts ringing", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    const before = sentTexts(harness).length;
    const firedAt = new Date(harness.clock.now - 1000).toISOString();
    const scheduled = { id: "alarm-1", message: "회의 가기", label: "회의", fireAt: firedAt, state: "scheduled", createdAt: "2026-12-10T08:00:00.000Z" } as const;
    harness.service.notifyAlarms([scheduled]);
    harness.service.notifyAlarms([{ ...scheduled, state: "ringing", firedAt }]);
    harness.service.notifyAlarms([{ ...scheduled, state: "ringing", firedAt }]);
    await until(() => sentTexts(harness).length === before + 1, "rang");
    await sleep(40);
    expect(sentTexts(harness).slice(before)).toEqual(["⏰ 회의: 회의 가기"]);
    // A ring long past (the Mac slept through it) is not news.
    harness.service.notifyAlarms([{ ...scheduled, id: "alarm-old", state: "ringing", firedAt: new Date(harness.clock.now - 60 * 60 * 1000).toISOString() }]);
    await sleep(40);
    expect(sentTexts(harness).length).toBe(before + 1);
  });
});

describe("the Telegram adapter's connection", () => {
  interface AdapterRun {
    adapter: TelegramAdapter;
    connections: MessengerConnection[];
    received: MessengerInbound[];
    cursorWrites: string[];
  }

  const running: TelegramAdapter[] = [];

  afterEach(async () => {
    for (const adapter of running.splice(0)) await adapter.stop();
  });

  function runAdapter(telegram: FakeTelegram, options: Partial<TelegramAdapterOptions> = {}, failCursorWrites = 0): AdapterRun {
    const run: AdapterRun = {
      adapter: new TelegramAdapter({ token: TOKEN, fetch: telegram.fetch, apiOrigin: telegram.origin, backoffStartMs: 5, backoffMaxMs: 20, pollTimeoutSeconds: 0, ...options }),
      connections: [],
      received: [],
      cursorWrites: [],
    };
    let cursor: string | undefined;
    let failuresLeft = failCursorWrites;
    const host: MessengerAdapterHost = {
      account: async () => {},
      connection: (connection) => run.connections.push(connection),
      readCursor: () => cursor,
      writeCursor: async (next) => {
        run.cursorWrites.push(next);
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          throw new Error("disk full");
        }
        cursor = next;
      },
      receive: async (event) => {
        run.received.push(event);
      },
      commandMenu: () => [],
    };
    running.push(run.adapter);
    run.adapter.start(host);
    return run;
  }

  function reconnectingFor(run: AdapterRun, reason: string): boolean {
    return run.connections.some((connection) => connection.state === "reconnecting" && connection.reason === reason);
  }

  it("treats a getMe that never answers as a network failure and tries again", async () => {
    const telegram = new FakeTelegram(TOKEN);
    telegram.hanging.add("getMe");
    const run = runAdapter(telegram, { callTimeoutMs: 50 });
    await until(() => reconnectingFor(run, "network"), "reconnecting after the stuck getMe");
    telegram.hanging.delete("getMe");
    await until(() => run.connections.at(-1)?.state === "connected", "connected");
  });

  it("treats a long poll that outlives its timeout as a network failure and keeps receiving", async () => {
    const telegram = new FakeTelegram(TOKEN);
    const run = runAdapter(telegram, { pollGraceMs: 50 });
    await until(() => run.connections.at(-1)?.state === "connected", "connected");
    telegram.hanging.add("getUpdates");
    await until(() => reconnectingFor(run, "network"), "reconnecting after the stuck poll");
    telegram.hanging.delete("getUpdates");
    telegram.message(OWNER, "다시 받아요");
    await until(() => run.received.length === 1, "message received after the stuck poll");
    expect(run.connections.at(-1)?.state).toBe("connected");
  });

  it("tries a failed cursor save again and hands each update over once", async () => {
    const telegram = new FakeTelegram(TOKEN);
    const run = runAdapter(telegram, {}, 2);
    await until(() => run.connections.at(-1)?.state === "connected", "connected");
    telegram.message(OWNER, "저장 실패 뒤에도");
    await until(() => run.received.length === 1, "handed over after the save worked");
    expect(reconnectingFor(run, "failed")).toBe(true);
    expect(run.connections.some((connection) => connection.state === "failed")).toBe(false);
    expect(run.cursorWrites.length).toBe(3);
    telegram.message(OWNER, "다음 메시지");
    await until(() => run.received.length === 2, "the next message");
    expect(run.received.map((event) => (event.kind === "message" ? event.text : undefined))).toEqual(["저장 실패 뒤에도", "다음 메시지"]);
    expect(run.connections.at(-1)?.state).toBe("connected");
  });
});

describe("/lock", () => {
  function lockButton(harness: Harness, label: string): { messageId: number; data: string } {
    const call = [...harness.telegram.calls].reverse().find((candidate) => candidate.method === "sendMessage" && candidate.params.reply_markup);
    const buttons = (call?.params.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } | undefined)?.inline_keyboard.flat() ?? [];
    return { messageId: call?.sentMessageId ?? 0, data: buttons.find((button) => button.text === label)?.callback_data ?? "" };
  }

  it("locks the phone and web channel only after the owner presses Lock, and says only the Mac turns it back on", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "/lock");
    await until(() => sentTexts(harness).some((text) => text.startsWith("폰과 웹의 원격 접속을 모두 잠글까요?")), "confirmation");
    expect(harness.lock.requestedBy).toEqual([]);

    const lock = lockButton(harness, "잠그기");
    harness.telegram.press(OWNER, lock.messageId, lock.data);
    await until(() => harness.lock.locked, "locked");
    expect(harness.lock.requestedBy).toEqual([String(OWNER.id)]);
    await until(() => sentTexts(harness).some((text) => text.startsWith("폰과 웹의 원격 접속을 잠갔어요")), "locked line");
    expect(sentTexts(harness).find((text) => text.startsWith("폰과 웹의 원격 접속을 잠갔어요"))).toContain("Mac의 Picky Hub > 원격 접속에서만");

    // The same button again is spent; Telegram keeps working and can only say where to turn it back on.
    harness.telegram.press(OWNER, lock.messageId, lock.data);
    await until(() => sentTexts(harness).some((text) => text.startsWith("지난 확인이에요")), "stale press");
    harness.telegram.message(OWNER, "/unlock");
    await until(() => sentTexts(harness).some((text) => text.startsWith("다시 켜기는 Mac의 Picky Hub")), "unlock answer");
    expect(harness.lock.locked).toBe(true);
    harness.telegram.message(OWNER, "/status");
    await until(() => sentTexts(harness).some((text) => text.includes("폰·웹 원격 접속: 잠김")), "status shows the lock");
    harness.telegram.message(OWNER, "Mac에 메모 남겨 줘");
    await until(() => mainSends(harness).length === 1, "Telegram still reaches the Mac");
    expect(harness.lock.requestedBy).toEqual([String(OWNER.id)]);
  });

  it("does nothing on Cancel, and a stranger's /lock never offers a button", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.telegram.message(OWNER, "/lock");
    await until(() => sentTexts(harness).some((text) => text.startsWith("폰과 웹의 원격 접속을 모두 잠글까요?")), "confirmation");
    const cancel = lockButton(harness, "취소");
    harness.telegram.press(OWNER, cancel.messageId, cancel.data);
    await until(() => sentTexts(harness).includes("잠그지 않았어요."), "cancelled");
    expect(harness.lock.requestedBy).toEqual([]);

    harness.telegram.message(STRANGER, "/lock");
    await sleep(50);
    expect(harness.telegram.sent(STRANGER.id).some((message) => message.buttons !== undefined)).toBe(false);
    expect(harness.lock.requestedBy).toEqual([]);
  });

  it("tells the owner when a phone locked it, and why it could not lock while an older Mac app is connected", async () => {
    const harness = await startHarness();
    await pairOwner(harness);
    harness.service.notifyRemoteLocked();
    await until(() => sentTexts(harness).some((text) => text.startsWith("🔒 폰과 웹의 원격 접속이 잠겼어요")), "told");

    harness.lock.outcome = "unavailable";
    harness.telegram.message(OWNER, "/lock");
    await until(() => sentTexts(harness).some((text) => text.startsWith("폰과 웹의 원격 접속을 모두 잠글까요?")), "confirmation");
    const lock = lockButton(harness, "잠그기");
    harness.telegram.press(OWNER, lock.messageId, lock.data);
    await until(() => sentTexts(harness).some((text) => text.startsWith("Mac의 Picky가 이 기능보다 오래된 버전")), "unavailable line");
    expect(harness.lock.locked).toBe(false);
  });
});
