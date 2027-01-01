import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Credential } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failedTurnPresentation } from "../domain/failed-turn-presentation.js";
import { PI_AUTH_PATH_ENV, ProviderAccountStore } from "./provider-account-store.js";
import { describeRuntimeFailure } from "./runtime-failure.js";

const HOUR = 60 * 60 * 1000;
const oauth = (access: string, expires = Date.now() + HOUR): Credential => ({ type: "oauth", access, refresh: `${access}-refresh`, expires });

/** An isolated credential file and a fake token endpoint: nothing here reads the developer's sign-ins or reaches a provider. */
describe("a model request on an expired sign-in", () => {
  let dir: string;
  let authPath: string;
  let store: ProviderAccountStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "picky-expired-"));
    authPath = join(dir, "Auth", "auth.json");
    let ids = 0;
    store = new ProviderAccountStore({ authPath, accountsPath: join(dir, "Auth", "accounts.json"), newId: () => `acct-${++ids}` });
    vi.stubEnv(PI_AUTH_PATH_ENV, authPath);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });

  const newRuntime = () => ModelRuntime.create({ authPath, modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  /** What the supervisor gets when the model's request fails: Pi's assistant message, through the runtime's one exit. */
  async function failedRequest(runtime: ModelRuntime, provider: string) {
    const model = runtime.getModels(provider)[0]!;
    const message = await runtime.streamSimple(model, { messages: [{ role: "user", content: "hi", timestamp: 0 }] }).result();
    expect(message.stopReason).toBe("error");
    return describeRuntimeFailure({ type: "status", status: "failed", summary: message.errorMessage, failedProvider: message.provider }, "s1");
  }
  const presented = (event: Awaited<ReturnType<typeof failedRequest>>) => event.type === "status"
    ? failedTurnPresentation(event.summary, { provider: event.failedProvider, account: event.failedAccount })
    : undefined;

  it.each([
    ["anthropic", 400, '{"error_code": null, "error": "invalid_grant", "error_description": "Refresh token expired"}'],
    ["openai-codex", 401, '{"error":{"code":"refresh_token_expired","message":"Your refresh token has expired."}}'],
  ] as const)("names the %s account in use, and its next request works once that account signed in again", async (provider, status, body) => {
    await store.add(provider, oauth("waiting"), { identity: { identity: "b", label: "b@example.com" } });
    await store.add(provider, oauth("expired", Date.now() - HOUR), { identity: { identity: "a", label: "a@example.com" } });
    await store.activate(provider, "acct-2");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));
    // Two sessions meet it at the same time, as a Pickle and the main agent do.
    const runtimes = [await newRuntime(), await newRuntime()];

    const failures = await Promise.all(runtimes.map((runtime) => failedRequest(runtime, provider)));

    for (const failure of failures) {
      expect(presented(failure)).toEqual({
        code: "providerSignInRequired",
        params: { provider, cause: "expired", accountId: "acct-2", accountLabel: "a@example.com" },
      });
    }

    await store.add(provider, oauth("renewed"), { identity: { identity: "a", label: "a@example.com" }, replaceAccountId: "acct-2" });
    for (const runtime of runtimes) expect((await runtime.getAuth(provider))?.auth.apiKey).toBe("renewed");
    expect((await store.list(provider)).map((account) => [account.id, account.active])).toEqual([["acct-1", false], ["acct-2", true]]);
  });

  it("does not ask to sign in when the token endpoint could not be reached, and keeps the stored sign-in", async () => {
    await store.add("anthropic", oauth("expired", Date.now() - HOUR), { identity: { identity: "a" } });
    const before = await readFile(authPath, "utf8");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));

    const failure = await failedRequest(await newRuntime(), "anthropic");

    expect(presented(failure)).toEqual({ code: "requestFailed", params: { reason: "offline" } });
    expect(await readFile(authPath, "utf8")).toBe(before);
  });

  it("takes tokens out of the text before anything keeps it", async () => {
    await store.add("openai-codex", oauth("expired", Date.now() - HOUR), { identity: { identity: "a" } });
    // Pi quotes the whole token response when a field is missing.
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ access_token: "secret-access", refresh_token: "secret-refresh" })));

    const failure = await failedRequest(await newRuntime(), "openai-codex");

    expect(JSON.stringify(failure)).toContain("response missing fields");
    expect(JSON.stringify(failure)).not.toMatch(/secret-access|secret-refresh/);
  });
});
