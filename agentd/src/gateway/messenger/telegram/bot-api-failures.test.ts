/**
 * How a failed Telegram call is reported (0.23.18 feedback: Telegram stayed on "reconnecting (network)" and nothing said
 * why). Every fetch failure still retries as `network`, but the error keeps its codes and the addresses tried, never the
 * URL that holds the token. tools/telegram-reconnecting-repro/README.md has the live reproduction.
 */
import { describe, expect, it } from "vitest";
import { TelegramAdapter } from "./adapter.js";
import { TelegramApiError, TelegramBotApi, type TelegramFetch } from "./bot-api.js";
import type { MessengerConnection } from "../types.js";

const TOKEN = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const URL_IN_MESSAGE = `request to https://api.telegram.org/bot${TOKEN}/getMe failed`;

/** What undici's fetch rejects with: `TypeError("fetch failed")` whose `cause` carries the real reason. */
function fetchFailed(cause: Error): TypeError {
  return new TypeError(`fetch failed: ${URL_IN_MESSAGE}`, { cause });
}

function codeError(name: string, code: string, extra: { address?: string; port?: number } = {}): Error {
  const error = new Error(`${code} ${URL_IN_MESSAGE}`) as Error & { code: string };
  error.name = name;
  error.code = code;
  Object.assign(error, extra);
  return error;
}

const happyEyeballsTimeout = (): Error => {
  // Node 20+ `net` giving up on each address after the attempt timeout (nodejs/node#54359).
  const aggregate = new AggregateError([
    codeError("Error", "ETIMEDOUT", { address: "149.154.166.110", port: 443 }),
    codeError("Error", "EHOSTUNREACH", { address: "2001:67c:4e8:f004::9", port: 443 }),
  ], URL_IN_MESSAGE) as AggregateError & { code: string };
  aggregate.code = "ETIMEDOUT";
  return aggregate;
};

const failures: Array<[string, () => unknown, string]> = [
  ["DNS failure", () => fetchFailed(codeError("Error", "ENOTFOUND")), "ENOTFOUND"],
  ["refused", () => fetchFailed(codeError("Error", "ECONNREFUSED", { address: "149.154.166.110", port: 443 })), "ECONNREFUSED 149.154.166.110:443"],
  ["happy eyeballs giving up", () => fetchFailed(happyEyeballsTimeout()), "ETIMEDOUT [ETIMEDOUT 149.154.166.110:443, EHOSTUNREACH 2001:67c:4e8:f004::9:443]"],
  ["undici connect timeout", () => fetchFailed(codeError("ConnectTimeoutError", "UND_ERR_CONNECT_TIMEOUT")), "UND_ERR_CONNECT_TIMEOUT"],
  ["TLS interception", () => fetchFailed(codeError("Error", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY")), "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"],
  ["socket reset", () => fetchFailed(codeError("Error", "ECONNRESET")), "ECONNRESET"],
  ["an error with no code", () => new TypeError(URL_IN_MESSAGE), "TypeError"],
];

describe("a fetch that fails", () => {
  it.each(failures)("%s keeps its codes and addresses as detail, not the URL", async (_label, make, detail) => {
    const fetch: TelegramFetch = () => Promise.reject(make());
    const error = await new TelegramBotApi(TOKEN, fetch).call("getMe").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TelegramApiError);
    expect((error as TelegramApiError).kind).toBe("network");
    expect((error as TelegramApiError).failureCode).toBe("network");
    expect((error as TelegramApiError).detail).toBe(detail);
    expect((error as TelegramApiError).message).toBe(`telegram getMe failed: network [${detail}]`);
    expect((error as TelegramApiError).message).not.toContain(TOKEN);
  });

  it("a download keeps the detail too", async () => {
    const fetch: TelegramFetch = () => Promise.reject(fetchFailed(codeError("Error", "ECONNRESET")));
    const error = await new TelegramBotApi(TOKEN, fetch).downloadFile("photos/a.jpg", 1000).catch((caught: unknown) => caught);
    expect((error as TelegramApiError).detail).toBe("ECONNRESET");
    expect((error as TelegramApiError).message).not.toContain(TOKEN);
  });

  it("a call cut by its own deadline says timeout", async () => {
    const fetch: TelegramFetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
    const error = await new TelegramBotApi(TOKEN, fetch).call("getMe", {}, AbortSignal.timeout(20)).catch((caught: unknown) => caught);
    expect((error as TelegramApiError).kind).toBe("network");
    expect((error as TelegramApiError).detail).toBe("timeout");
  });

  it("a code or address that is not a plain identifier is left out", async () => {
    const odd = codeError("Error", `bot${TOKEN}`, { address: `https://api.telegram.org/bot${TOKEN}` });
    const fetch: TelegramFetch = () => Promise.reject(fetchFailed(odd));
    const error = await new TelegramBotApi(TOKEN, fetch).call("getMe").catch((caught: unknown) => caught);
    expect((error as TelegramApiError).detail).toBe("Error");
    expect((error as TelegramApiError).message).not.toContain(TOKEN);
  });
});

describe("TelegramAdapter retries a getMe that fails on the network", () => {
  it("as reconnecting network, backing off to every 30 s", async () => {
    const connections: MessengerConnection[] = [];
    const waits: number[] = [];
    let release: () => void = () => {};
    const done = new Promise<void>((resolve) => { release = resolve; });
    const adapter = new TelegramAdapter({
      token: TOKEN,
      fetch: () => Promise.reject(fetchFailed(happyEyeballsTimeout())),
      sleep: async (ms) => {
        waits.push(ms);
        if (waits.length >= 8) release();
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
    expect(connections[0]).toEqual({ state: "connecting" });
    expect(connections.slice(1).every((connection) => connection.state === "reconnecting" && connection.reason === "network")).toBe(true);
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  });
});

describe("the connection log", () => {
  type Line = { event: string; fields: Record<string, unknown> };

  async function runWith(outcomes: Array<() => Promise<unknown>>): Promise<Line[]> {
    const lines: Line[] = [];
    let index = 0;
    let release: () => void = () => {};
    const done = new Promise<void>((resolve) => { release = resolve; });
    const ok = (result: unknown) => ({ ok: true, status: 200, json: async () => ({ ok: true, result }), arrayBuffer: async () => new ArrayBuffer(0) });
    const fetch: TelegramFetch = async (url) => {
      const method = url.split("/").pop();
      if (method === "getMe") {
        const outcome = outcomes[index++];
        if (outcome) return outcome() as never;
        return ok({ id: 1, is_bot: true, first_name: "Bot" });
      }
      if (method === "getUpdates") release();
      return ok([]);
    };
    const adapter = new TelegramAdapter({
      token: TOKEN,
      fetch,
      sleep: async () => {},
      log: (event, fields = {}) => { lines.push({ event, fields }); },
    });
    adapter.start({
      account: async () => {},
      connection: () => {},
      readCursor: () => undefined,
      writeCursor: async () => {},
      receive: async () => {},
      commandMenu: () => [],
    });
    await done;
    await adapter.stop();
    return lines;
  }

  const timedOut = (first: string) => () => {
    const aggregate = new AggregateError([
      codeError("Error", "ETIMEDOUT", { address: first, port: 443 }),
      codeError("Error", "EHOSTUNREACH", { address: "2001:67c:4e8:f004::9", port: 443 }),
    ], "") as AggregateError & { code: string };
    aggregate.code = "ETIMEDOUT";
    return Promise.reject(fetchFailed(aggregate));
  };

  it("logs a repeating failure the first time and every 20th time, a new reason at once, and the recovery", async () => {
    // 25 timeouts whose first address alternates (DNS rotating), then 2 resets, then success.
    const outcomes = [
      ...Array.from({ length: 25 }, (_, n) => timedOut(n % 2 === 0 ? "149.154.166.110" : "149.154.167.220")),
      () => Promise.reject(fetchFailed(codeError("Error", "ECONNRESET"))),
      () => Promise.reject(fetchFailed(codeError("Error", "ECONNRESET"))),
    ];
    const lines = await runWith(outcomes);
    const failed = lines.filter((line) => line.event === "telegram call failed");
    expect(failed.map((line) => line.fields.inARow)).toEqual([1, 20, 1]);
    expect(failed[0]?.fields.detail).toBe("ETIMEDOUT [ETIMEDOUT 149.154.166.110:443, EHOSTUNREACH 2001:67c:4e8:f004::9:443]");
    expect(failed[2]?.fields.detail).toBe("ECONNRESET");
    expect(lines.filter((line) => line.event === "telegram reachable again")).toEqual([
      { event: "telegram reachable again", fields: { method: "getMe", failedInARow: 2 } },
    ]);
    expect(JSON.stringify(lines)).not.toContain(TOKEN);
  });
});
