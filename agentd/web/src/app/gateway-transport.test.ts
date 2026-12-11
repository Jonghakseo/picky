/**
 * How the phone reads the gateway's pairing and lockout answers
 * (docs/remote-pwa-implementation.md 2.3), with `fetch` answering as the gateway does.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayTransport } from "./gateway-transport";
import { askMe } from "./me-answer";

function answer(status: number, body: unknown, headers: Record<string, string> = {}): void {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })));
}

function transport(): GatewayTransport {
  return new GatewayTransport({ locale: "ko", isVisible: () => true, onRevoked: () => {} });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pairing answers", () => {
  it("reads how long a lockout has left", async () => {
    answer(429, { error: { code: "rateLimited", message: "", retryAfterSeconds: 312 } }, { "retry-after": "312" });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "locked", retryAfterSeconds: 312 });
  });

  it("falls back to Retry-After when the body does not say", async () => {
    answer(429, { error: { code: "rateLimited", message: "" } }, { "retry-after": "90" });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "locked", retryAfterSeconds: 90 });
  });

  it("tells an expired or missing code from a wrong one", async () => {
    answer(409, { error: { code: "rejected", message: "", reason: "expired" } });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "expired" });
    answer(409, { error: { code: "rejected", message: "", reason: "noCode" } });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "expired" });
    answer(409, { error: { code: "rejected", message: "", reason: "exhausted" } });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "exhausted" });
    answer(400, { error: { code: "invalid", message: "", reason: "wrong" } });
    expect(await transport().pair("K4M9TR2X", "iPhone")).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("the launch question", () => {
  it("takes a 429 from /api/me as a lockout, not as a Mac it cannot reach", async () => {
    answer(429, { error: { code: "rateLimited", message: "", retryAfterSeconds: 600 } }, { "retry-after": "600" });
    expect(await askMe(transport())).toEqual({ kind: "locked", retryAfterSeconds: 600 });
  });

  it("still takes a failed request as unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("network down");
    }));
    expect(await askMe(transport())).toEqual({ kind: "unreachable" });
    answer(503, {});
    expect(await askMe(transport())).toEqual({ kind: "unreachable" });
  });
});

describe("requests that touch the device cookie", () => {
  it("waits for a launch check to finish before pairing, so its cookie clearing cannot land after the new cookie", async () => {
    const order: string[] = [];
    let finishMe: (() => void) | undefined;
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      order.push(`start ${path}`);
      if (path === "/api/me") await new Promise<void>((resolve) => (finishMe = resolve));
      order.push(`end ${path}`);
      return new Response(JSON.stringify(path === "/api/me" ? { paired: false, insecure: false } : { paired: true }), { status: 200 });
    }));
    const gateway = transport();
    const checking = gateway.me();
    const pairing = gateway.pair("K4M9TR2X", "iPhone");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual(["start /api/me"]);
    finishMe?.();
    await Promise.all([checking, pairing]);
    expect(order).toEqual(["start /api/me", "end /api/me", "start /api/pair", "end /api/pair"]);
  });

  it("still pairs after a launch check that failed", async () => {
    let call = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      call += 1;
      if (call === 1) throw new TypeError("network down");
      return new Response("{}", { status: 200 });
    }));
    const gateway = transport();
    await expect(gateway.me()).rejects.toThrow();
    expect(await gateway.pair("K4M9TR2X", "iPhone")).toEqual({ ok: true });
  });
});
