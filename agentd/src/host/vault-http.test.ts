/**
 * The Vault's HTTP route (docs/vault-implementation.md 6): what is sent, what the agent gets back, and that the credential is in
 * neither the agent's reach nor any error text.
 */
import { describe, expect, it } from "vitest";
import { redactVaultValue, sendVaultHttpRequest, VaultHttpError, type VaultHttpCall } from "./vault-http.js";

const SECRET = "tok_live_9f8e7d6c5b4a";
const TARGET = { header: "Authorization", prefix: "Bearer " };

interface Seen { url: string; init: RequestInit & { headers: Headers } }

function fakeFetch(respond: (seen: Seen) => Response | Promise<Response>): { fetch: typeof fetch; calls: Seen[] } {
  const calls: Seen[] = [];
  const impl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const seen = { url: String(url), init: init as Seen["init"] };
    calls.push(seen);
    return respond(seen);
  };
  return { fetch: impl as typeof fetch, calls };
}

const call = (overrides: Partial<VaultHttpCall> = {}): VaultHttpCall => ({
  method: "GET",
  url: new URL("https://api.example.com/v1/issues"),
  target: TARGET,
  value: SECRET,
  ...overrides,
});

describe("the request that is sent", () => {
  it("puts prefix and value in the item's header and nothing else of the credential anywhere", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("[]"));
    await sendVaultHttpRequest(call({ headers: { Accept: "application/json" } }), { fetch });

    expect(calls[0]?.url).toBe("https://api.example.com/v1/issues");
    expect(calls[0]?.init.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(calls[0]?.init.headers.get("accept")).toBe("application/json");
  });

  it("drops the headers an agent may not set, and any attempt to set the credential's own header, whatever its case", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("ok"));
    await sendVaultHttpRequest(call({
      headers: { authorization: "Bearer agent-made-up", Host: "evil.example", "Content-Length": "1", Connection: "keep-alive", "Proxy-Authorization": "x", "proxy-connection": "y", "X-Keep": "1" },
    }), { fetch });

    const sent = calls[0]!.init.headers;
    expect(sent.get("authorization")).toBe(`Bearer ${SECRET}`);
    for (const name of ["host", "content-length", "connection", "proxy-authorization", "proxy-connection"]) expect(sent.has(name), name).toBe(false);
    expect(sent.get("x-keep")).toBe("1");
  });

  it("drops the headers that make a server act on another method than the one approved, and accept-encoding", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("ok"));
    await sendVaultHttpRequest(call({
      headers: { "X-HTTP-Method-Override": "DELETE", "x-method-override": "DELETE", "X-Http-Method": "DELETE", "Accept-Encoding": "br", "X-Keep": "1" },
    }), { fetch });

    const sent = calls[0]!.init.headers;
    for (const name of ["x-http-method-override", "x-method-override", "x-http-method", "accept-encoding"]) expect(sent.has(name), name).toBe(false);
    expect(sent.get("x-keep")).toBe("1");
  });

  it("uses the item's own header name and an empty prefix when the item says so", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("ok"));
    await sendVaultHttpRequest(call({ target: { header: "X-Api-Key", prefix: "" }, headers: { "x-api-key": "agent", Authorization: "Bearer own" } }), { fetch });

    const sent = calls[0]!.init.headers;
    expect(sent.get("x-api-key")).toBe(SECRET);
    expect(sent.get("authorization")).toBe("Bearer own");
  });

  it("does not follow a redirect: a 3xx comes back as it is, for the agent to see", async () => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }));
    const response = await sendVaultHttpRequest(call(), { fetch });

    expect(calls[0]?.init.redirect).toBe("manual");
    expect(response).toMatchObject({ status: 302, headers: { location: "https://elsewhere.example/" } });
    expect(calls).toHaveLength(1);
  });

  it("sends the body and method it was given, and none for HEAD in the answer", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("{}", { status: 201 }));
    const created = await sendVaultHttpRequest(call({ method: "POST", body: '{"a":1}' }), { fetch });
    expect(calls[0]?.init).toMatchObject({ method: "POST", body: '{"a":1}' });
    expect(created.status).toBe(201);

    const head = await sendVaultHttpRequest(call({ method: "HEAD" }), { fetch: fakeFetch(() => new Response("ignored")).fetch });
    expect(head.body).toBe("");
  });

  it("sends nothing when the value is empty", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("ok"));
    await expect(sendVaultHttpRequest(call({ value: "  " }), { fetch })).rejects.toMatchObject({ code: "vaultValueMissing" });
    expect(calls).toHaveLength(0);
  });

  it("trims a value pasted with a trailing newline instead of failing on the header", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("ok"));
    await sendVaultHttpRequest(call({ value: `${SECRET}\n` }), { fetch });
    expect(calls[0]?.init.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  });

  it("refuses a value with a control character inside, without echoing it", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("ok"));
    const error = await sendVaultHttpRequest(call({ value: "abc\u0001def" }), { fetch }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(VaultHttpError);
    expect((error as Error).message).not.toContain("abc");
    expect(calls).toHaveLength(0);
  });
});

describe("the answer the agent gets", () => {
  it("has the credential taken out of the body, the status text, and the headers, in every form", async () => {
    const b64 = Buffer.from(SECRET).toString("base64");
    const headerB64 = Buffer.from(`Bearer ${SECRET}`).toString("base64");
    const { fetch } = fakeFetch(() => new Response(
      JSON.stringify({ echoed: `Bearer ${SECRET}`, raw: SECRET, b64, headerB64, encoded: encodeURIComponent(SECRET), safe: "kept" }),
      { status: 200, statusText: `OK ${SECRET}`, headers: { "x-echo": `Bearer ${SECRET}`, "x-b64": b64, "content-type": "application/json" } },
    ));
    const response = await sendVaultHttpRequest(call(), { fetch });

    const everything = JSON.stringify(response);
    for (const form of [SECRET, b64, headerB64, encodeURIComponent(SECRET)]) expect(everything).not.toContain(form);
    expect(response.body).toContain("[redacted]");
    expect(response.body).toContain("kept");
    expect(response.headers["content-type"]).toBe("application/json");
    expect(response.statusText).toBe("OK [redacted]");
  });

  it("has the value taken out in hex, lower and upper case", async () => {
    const lower = Buffer.from(SECRET).toString("hex");
    const { fetch } = fakeFetch(() => new Response(JSON.stringify({ lower, upper: lower.toUpperCase(), safe: "kept" })));
    const response = await sendVaultHttpRequest(call(), { fetch });

    expect(response.body).not.toContain(lower);
    expect(response.body).not.toContain(lower.toUpperCase());
    expect(response.body).toContain("kept");
  });

  it("passes the cookies the service sets, so a login API's session reaches the agent, with the credential itself taken out", async () => {
    const headers = new Headers({ "content-type": "text/plain" });
    headers.append("set-cookie", "session=abc123; HttpOnly");
    headers.append("set-cookie", `echo=${SECRET}`);
    const { fetch } = fakeFetch(() => new Response("ok", { headers }));
    const response = await sendVaultHttpRequest(call(), { fetch });

    expect(response.headers["set-cookie"]).toContain("session=abc123");
    expect(response.headers["set-cookie"]).toContain("echo=[redacted]");
    expect(JSON.stringify(response.headers)).not.toContain(SECRET);
  });

  it("is cut at 200 KB and says so", async () => {
    const { fetch } = fakeFetch(() => new Response("a".repeat(300 * 1024)));
    const response = await sendVaultHttpRequest(call(), { fetch });
    expect(response.truncated).toBe(true);
    expect(Buffer.byteLength(response.body)).toBeLessThanOrEqual(200 * 1024);
    expect(response.body.length).toBeGreaterThan(190 * 1024);
  });

  it("is not marked cut when it fits", async () => {
    const { fetch } = fakeFetch(() => new Response("a".repeat(200 * 1024)));
    const response = await sendVaultHttpRequest(call(), { fetch });
    expect(response.truncated).toBe(false);
    expect(response.body).toHaveLength(200 * 1024);
  });

  it("never lets the cut leave the front of a credential at the end of the body", async () => {
    const limit = 1_000;
    for (const offset of [limit - SECRET.length - 2, limit - SECRET.length, limit - 10, limit - 1, limit]) {
      const body = `${"x".repeat(offset)}${SECRET}${"y".repeat(500)}`;
      const { fetch } = fakeFetch(() => new Response(body));
      const response = await sendVaultHttpRequest(call(), { fetch, maxBodyBytes: limit });
      expect(response.truncated, String(offset)).toBe(true);
      for (let length = 3; length <= SECRET.length; length += 1) expect(response.body.endsWith(SECRET.slice(0, length)), `${offset}/${length}`).toBe(false);
      expect(response.body).not.toContain(SECRET);
    }
  });
});

describe("when the request does not complete", () => {
  it("gives up after the time limit and says how long it waited", async () => {
    const { fetch } = fakeFetch((seen) => new Promise<Response>((_resolve, reject) => {
      seen.init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const error = await sendVaultHttpRequest(call(), { fetch, timeoutMs: 20 }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "vaultRequestFailed", message: expect.stringContaining("timed out") });
  });

  it("keeps the credential out of the error text, even when the failure itself quotes it", async () => {
    const { fetch } = fakeFetch(() => { throw new TypeError(`bad header value: Bearer ${SECRET}`); });
    const error = await sendVaultHttpRequest(call(), { fetch }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(VaultHttpError);
    expect((error as Error).message).not.toContain(SECRET);
  });

  it("returns an error status as a result, not as a failure", async () => {
    const { fetch } = fakeFetch(() => new Response("nope", { status: 401, statusText: "Unauthorized" }));
    await expect(sendVaultHttpRequest(call(), { fetch })).resolves.toMatchObject({ status: 401, statusText: "Unauthorized", body: "nope" });
  });
});

describe("redacting a credential", () => {
  it("replaces the longest form first, so the header form does not leave its prefix behind", () => {
    expect(redactVaultValue(`sent Bearer ${SECRET} ok`, SECRET, "Bearer ")).toBe("sent [redacted] ok");
  });

  it("does nothing for an empty value", () => {
    expect(redactVaultValue("abc", "", "Bearer ")).toBe("abc");
  });
});
