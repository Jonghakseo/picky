/** When the check of a temporary address asks, and what it concludes. Ported from `PickyTests/PickyEntranceReachabilityTests.swift`. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { classifyFailure, createReachabilityCheck, fetchOnce, type Reachability, type ReachabilityResponse } from "./reachability.js";

type Answer = "picky" | number | Error;
const failure = (code: string): Error => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
const TIMEOUT = failure("UND_ERR_CONNECT_TIMEOUT");

async function run(answers: Answer[], address = "https://calm-river.trycloudflare.com"): Promise<{ result: Reachability; urls: URL[]; slept: number[] }> {
  const [urls, slept]: [URL[], number[]] = [[], []];
  const check = createReachabilityCheck({
    fetch: async (url): Promise<ReachabilityResponse> => {
      urls.push(new URL(url));
      const answer = answers[urls.length - 1] ?? TIMEOUT;
      if (answer instanceof Error) throw answer;
      if (answer === "picky") return { status: 200, headers: { "cf-ray": "a-ICN" }, body: JSON.stringify({ picky: "gateway", nonce: urls.at(-1)?.searchParams.get("nonce") }) };
      return { status: answer, headers: { "cf-ray": "a-ICN", server: "cloudflare" }, body: "" };
    },
    sleep: async (ms) => { slept.push(ms); },
  });
  return { result: await check(address, new AbortController().signal), urls, slept };
}

it("asks the address itself, late enough for its name to exist", async () => {
  const { result, urls, slept } = await run(["picky"]);
  expect(result).toEqual({ kind: "reachable" });
  expect(slept).toEqual([10_000]);
  expect(urls[0]?.href).toMatch(/^https:\/\/calm-river\.trycloudflare\.com\/api\/reachability\?nonce=[0-9a-f]{32}$/);
});

it.each<[string, Answer[], Reachability, number[]]>([
  ["two strangers", [404, 404], { kind: "unreachable", status: 404 }, [10_000, 5_000]],
  ["one 502 while the gateway restarted", [502, "picky"], { kind: "reachable" }, [10_000, 5_000]],
  ["one stranger among timeouts", [404, TIMEOUT, TIMEOUT], { kind: "unknown" }, [10_000, 5_000, 5_000]],
  ["a name that does not exist, which is not asked for again", [failure("ENOTFOUND"), 404, 404], { kind: "unknown" }, [10_000]],
  ["a network that lets nothing through", [TIMEOUT, failure("ECONNREFUSED"), TIMEOUT], { kind: "unknown" }, [10_000, 5_000, 5_000]],
])("concludes from %s", async (_name, answers, expected, sleeps) => {
  const { result, slept } = await run(answers);
  expect(result).toEqual(expected);
  expect(slept).toEqual(sleeps);
});

it("asks nothing for an address that is not https", async () => {
  expect(await run(["picky"], "http://calm-river.trycloudflare.com")).toMatchObject({ result: { kind: "unknown" }, urls: [] });
});

it("ends without a result when it is given up while it waits", async () => {
  const stop = new AbortController();
  const result = createReachabilityCheck()("https://calm-river.trycloudflare.com", stop.signal);
  stop.abort();
  expect(await result).toEqual({ kind: "unchecked" });
});

it("tells a missing name from other failures of Node's own fetch", async () => {
  const refused = await fetch("http://127.0.0.1:1/").catch((error: unknown) => error);
  expect(classifyFailure(refused)).toEqual({ kind: "unknown" });
  expect(classifyFailure(failure("ENOTFOUND"))).toEqual({ kind: "dnsFailure" });
});

it("takes a redirect as the answer, sends no cookie, and does not read a stranger's page to its end", async () => {
  const asked: { url?: string; cookie?: string }[] = [];
  const server = createServer((request, response) => {
    asked.push({ url: request.url, cookie: request.headers.cookie });
    if (request.url === "/endless") {
      const timer = setInterval(() => response.write("x".repeat(64 * 1024)), 1);
      response.on("close", () => clearInterval(timer));
      return;
    }
    response.writeHead(302, { location: "/login", "CF-Ray": "a", "set-cookie": "id=1" }).end("moved");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { signal } = new AbortController();
  try {
    expect(await fetchOnce(`${base}/a`, signal)).toMatchObject({ status: 302, headers: { "cf-ray": "a" }, body: "moved" });
    expect((await fetchOnce(`${base}/endless`, signal)).body.length).toBeLessThan(4 * 1024 * 1024);
    expect(asked).toEqual([{ url: "/a", cookie: undefined }, { url: "/endless", cookie: undefined }]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
