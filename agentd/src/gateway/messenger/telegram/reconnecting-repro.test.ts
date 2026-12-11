/**
 * Reproduction for "Telegram stays on reconnecting (network)" (Picky 0.23.18 feedback, 2026-12-11).
 * Characterizes what the adapter reports today for each way a fetch can fail. These tests pin the CURRENT
 * behavior so the report can point at it; a fix that keeps the cause is expected to change the marked ones.
 * See tools/telegram-reconnecting-repro/README.md.
 */
import { describe, expect, it } from "vitest";
import { TelegramAdapter } from "./adapter.js";
import { TelegramApiError, TelegramBotApi, type TelegramFetch } from "./bot-api.js";
import type { MessengerConnection } from "../types.js";

const TOKEN = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** What undici's fetch rejects with: `TypeError("fetch failed")` whose `cause` carries the real reason. */
function fetchFailed(cause: Error & { code?: string }): TypeError {
  return new TypeError("fetch failed", { cause });
}

function codeError(name: string, code: string, message = code): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.name = name;
  error.code = code;
  return error;
}

const happyEyeballsTimeout = (): Error => {
  // Node 20+ `net` happy eyeballs giving up after 250 ms per address (nodejs/node#54359).
  const aggregate = new AggregateError([codeError("Error", "ETIMEDOUT"), codeError("Error", "EHOSTUNREACH")], "") as AggregateError & { code: string };
  aggregate.code = "ETIMEDOUT";
  return aggregate;
};

const failures: Array<[string, () => unknown]> = [
  ["DNS failure ENOTFOUND", () => fetchFailed(codeError("Error", "ENOTFOUND", "getaddrinfo ENOTFOUND api.telegram.org"))],
  ["refused ECONNREFUSED", () => fetchFailed(codeError("Error", "ECONNREFUSED"))],
  ["happy eyeballs AggregateError ETIMEDOUT", () => fetchFailed(happyEyeballsTimeout() as Error)],
  ["undici connect timeout", () => fetchFailed(codeError("ConnectTimeoutError", "UND_ERR_CONNECT_TIMEOUT"))],
  ["TLS interception UNABLE_TO_GET_ISSUER_CERT_LOCALLY", () => fetchFailed(codeError("Error", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "unable to get local issuer certificate"))],
  ["TLS interception SELF_SIGNED_CERT_IN_CHAIN", () => fetchFailed(codeError("Error", "SELF_SIGNED_CERT_IN_CHAIN"))],
  ["socket reset ECONNRESET", () => fetchFailed(codeError("Error", "ECONNRESET"))],
  ["a programming error, not the network", () => new TypeError("Cannot read properties of undefined (reading 'json')")],
];

describe("TelegramBotApi turns every fetch rejection into kind network", () => {
  it.each(failures)("%s", async (_label, make) => {
    const fetch: TelegramFetch = () => Promise.reject(make());
    const error = await new TelegramBotApi(TOKEN, fetch).call("getMe").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TelegramApiError);
    expect((error as TelegramApiError).kind).toBe("network");
    expect((error as TelegramApiError).failureCode).toBe("network");
    // CURRENT: the cause (code, errno, cert reason) is gone; the message is the same for all of them.
    expect((error as TelegramApiError).message).toBe("telegram getMe failed: network");
    expect((error as Error).cause).toBeUndefined();
  });

  it("a fetch that throws synchronously (not a rejection) is a network failure too", async () => {
    const fetch: TelegramFetch = () => { throw new TypeError("fetchImpl is not a function"); };
    const error = await new TelegramBotApi(TOKEN, fetch).call("getMe").catch((caught: unknown) => caught);
    expect((error as TelegramApiError).kind).toBe("network");
  });

  it("a timed-out call is network, with nothing saying it was a timeout", async () => {
    const fetch: TelegramFetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
    const error = await new TelegramBotApi(TOKEN, fetch).call("getMe", {}, AbortSignal.timeout(20)).catch((caught: unknown) => caught);
    expect((error as TelegramApiError).kind).toBe("network");
    expect((error as TelegramApiError).message).toBe("telegram getMe failed: network");
  });

  it("an HTML 200 from a captive portal or proxy is not network: getMe fails for good", async () => {
    const fetch: TelegramFetch = async () => ({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError("Unexpected token <")), arrayBuffer: async () => new ArrayBuffer(0) });
    const error = await new TelegramBotApi(TOKEN, fetch).call("getMe").catch((caught: unknown) => caught);
    expect((error as TelegramApiError).kind).toBe("badRequest");
  });

  it("a 5xx (a proxy's 502/503) shows as network too", async () => {
    const fetch: TelegramFetch = async () => ({ ok: false, status: 503, json: () => Promise.reject(new SyntaxError("x")), arrayBuffer: async () => new ArrayBuffer(0) });
    const error = await new TelegramBotApi(TOKEN, fetch).call("getMe").catch((caught: unknown) => caught);
    expect((error as TelegramApiError).kind).toBe("server");
    expect((error as TelegramApiError).failureCode).toBe("network");
  });
});

describe("TelegramAdapter retries a getMe that can never work, forever, as reconnecting network", () => {
  async function run(fetch: TelegramFetch, waitsWanted: number, options: { callTimeoutMs?: number } = {}): Promise<{ connections: MessengerConnection[]; waits: number[] }> {
    const connections: MessengerConnection[] = [];
    const waits: number[] = [];
    let release: () => void = () => {};
    const done = new Promise<void>((resolve) => { release = resolve; });
    const adapter = new TelegramAdapter({
      token: TOKEN,
      fetch,
      ...options,
      // Default backoff numbers (1 s doubling to 30 s), but no real waiting.
      sleep: async (ms) => {
        waits.push(ms);
        if (waits.length >= waitsWanted) release();
      },
    });
    adapter.start({
      account: async () => {},
      connection: (connection) => connections.push(connection),
      readCursor: () => undefined,
      writeCursor: async () => {},
      receive: async () => {},
      commandMenu: () => [],
    });
    await done;
    await adapter.stop();
    return { connections, waits };
  }

  it.each(failures)("%s", async (_label, make) => {
    const { connections, waits } = await run(() => Promise.reject(make()), 8);
    expect(connections[0]).toEqual({ state: "connecting" });
    expect(connections.slice(1).every((connection) => connection.state === "reconnecting" && connection.reason === "network")).toBe(true);
    // Steady state: one getMe every 30 s plus however long the failing call took (0.25 s for happy eyeballs,
    // 10 s for undici's connect timeout, 30 s for a call that hangs until TELEGRAM_CALL_TIMEOUT_MS).
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  });

  it("a getMe that hangs is cut by the call timeout and reported as network", async () => {
    const hanging: TelegramFetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
    const { connections } = await run(hanging, 2, { callTimeoutMs: 20 });
    expect(connections.slice(1).every((connection) => connection.state === "reconnecting" && connection.reason === "network")).toBe(true);
  });

  it("a getMe that works but an account write that throws leaves the status on connecting, silently", async () => {
    const connections: MessengerConnection[] = [];
    const fetch: TelegramFetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { id: 1, is_bot: true, first_name: "Bot" } }), arrayBuffer: async () => new ArrayBuffer(0) });
    const adapter = new TelegramAdapter({ token: TOKEN, fetch });
    adapter.start({
      account: async () => { throw new Error("EACCES: permission denied, open 'messenger/telegram.json'"); },
      connection: (connection) => connections.push(connection),
      readCursor: () => undefined,
      writeCursor: async () => {},
      receive: async () => {},
      commandMenu: () => [],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await adapter.stop();
    // Not this report's symptom (it would read "connecting", not "reconnecting (network)"), but nothing is logged either.
    expect(connections).toEqual([{ state: "connecting" }]);
  });
});
