import { describe, expect, it, vi } from "vitest";
import { GoogleApi } from "./google-api.js";
import { GoogleAccessError, type GoogleAccessRequest } from "./google-account.js";

function reply(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function setup(statuses: number[], tokens: (call: number) => string = (call) => `token-${call}`) {
  let tokenCalls = 0;
  const requests: Array<{ request: unknown }> = [];
  const getToken = vi.fn(async (request?: GoogleAccessRequest) => { requests.push({ request }); return tokens(++tokenCalls); });
  const seen: Array<string | null> = [];
  let call = 0;
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get("authorization"));
    return reply(statuses[call++] ?? 200, { ok: true });
  }) as typeof fetch;
  return { api: new GoogleApi(getToken, fetchImpl), getToken, seen };
}

describe("GoogleApi when Google rejects the token", () => {
  it("asks for a fresh token once and retries, so a revoked or replaced token does not fail the tool", async () => {
    const { api, getToken, seen } = setup([401, 200]);
    await expect(api.request("GET", "https://example.test/x")).resolves.toEqual({ ok: true });
    expect(seen).toEqual(["Bearer token-1", "Bearer token-2"]);
    expect(getToken.mock.calls[1]![0]).toEqual({ forceRefresh: true, rejectedToken: "token-1" });
  });

  it("tells the token owner when the fresh token is rejected too, and reports that the sign-in has to be redone", async () => {
    const { api, getToken } = setup([401, 401]);
    getToken.mockImplementation(async (request?: GoogleAccessRequest) => {
      // The owner of the tokens ends the sign-in when the token its own forced refresh produced comes back rejected.
      if (request?.rejectedToken === "token-fresh") throw new GoogleAccessError("needsReauth", "Google needs to be connected again.");
      return request?.forceRefresh ? "token-fresh" : "token-1";
    });
    await expect(api.request("GET", "https://example.test/x")).rejects.toMatchObject({ code: "needsReauth" });
    expect(getToken).toHaveBeenCalledTimes(3);
  });

  it("does not loop on a token owner that keeps answering", async () => {
    const { api } = setup([401, 401, 401, 401]);
    await expect(api.request("GET", "https://example.test/x")).rejects.toBeInstanceOf(GoogleAccessError);
  });

  it("leaves other errors alone", async () => {
    const { api, getToken } = setup([403]);
    await expect(api.request("GET", "https://example.test/x")).rejects.toMatchObject({ status: 403 });
    expect(getToken).toHaveBeenCalledTimes(1);
  });
});
