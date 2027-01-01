import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { failedTurnPresentation } from "./failed-turn-presentation.js";

/** The error of the 2027-01-01 report. */
const { summary: EXPIRED_ANTHROPIC, stack: STACK } = JSON.parse(
  readFileSync(new URL("../../../contracts/errors/expired-sign-in.json", import.meta.url), "utf8"),
) as { summary: string; stack: string };

const account = { id: "acc-1", label: "me@example.com" };

describe("failedTurnPresentation", () => {
  it("names the account whose sign-in expired", () => {
    expect(failedTurnPresentation(EXPIRED_ANTHROPIC, { provider: "anthropic", account })).toEqual({
      code: "providerSignInRequired",
      params: { provider: "anthropic", cause: "expired", accountId: "acc-1", accountLabel: "me@example.com" },
    });
  });

  it.each([
    ["openai-codex", 'OAuth refresh failed for openai-codex: OpenAI Codex token refresh failed (401): {"error":{"code":"refresh_token_reused","message":"Your refresh token was already used."}}', "expired"],
    ["github-copilot", "OAuth refresh failed for github-copilot: 401 Unauthorized: Bad credentials", "expired"],
    ["kimi-coding", "OAuth refresh failed for kimi-coding: Kimi Code token refresh unauthorized (status 403)", "expired"],
    ["anthropic", '401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has been revoked"}}', "expired"],
    ["openai-codex", "Your authentication token has been invalidated. Please try signing in again.", "expired"],
    ["openai-codex", "Provided authentication token is expired. Please try signing in again.", "expired"],
    ["anthropic", "Provider is not configured: anthropic", "signedOut"],
  ])("asks for a new %s sign-in: %s", (provider, summary, cause) => {
    expect(failedTurnPresentation(summary, { provider })).toEqual({ code: "providerSignInRequired", params: { provider, cause } });
  });

  it.each([
    [`OAuth refresh failed for anthropic: Anthropic token refresh request failed. url=https://platform.claude.com/v1/oauth/token; details=TypeError: fetch failed; cause=Error: getaddrinfo ENOTFOUND; stack=${STACK}`, "offline"],
    [`OAuth refresh failed for anthropic: Anthropic token refresh request failed. url=https://x.test; details=Error: HTTP request failed. status=503; url=https://x.test; body=upstream; stack=${STACK}`, "serverUnavailable"],
    ["OAuth refresh failed for openai-codex: OpenAI Codex token refresh failed (429): slow_down", "rateLimited"],
    ["OAuth refresh failed for openai-codex: OpenAI Codex token refresh failed (502): unauthorized gateway", "serverUnavailable"],
    ["OAuth refresh failed for anthropic: Anthropic token refresh request failed. details=Error: HTTP request failed. status=503; body=unauthorized upstream", "serverUnavailable"],
    ["OAuth refresh failed for anthropic: Anthropic token refresh returned invalid JSON. url=https://x.test; body=<html>401 Unauthorized</html>", "unknown"],
    ["OAuth refresh failed for anthropic: Anthropic token refresh request failed. details=Error: HTTP request failed. status=400; body={\"error\":\"temporarily_unavailable\"}", "unknown"],
    ["OAuth refresh failed for google-ai-ultra: Google token refresh failed: 500 internal_failure", "serverUnavailable"],
    [`OAuth refresh failed for anthropic: The operation was aborted due to timeout; stack=${STACK}`, "timedOut"],
  ])("does not ask to sign in when the refresh got no verdict: %s", (summary, reason) => {
    expect(failedTurnPresentation(summary, { provider: "anthropic", account })).toMatchObject({ code: "requestFailed", params: { reason } });
  });

  it.each([
    ["fetch failed", "offline"],
    ["Connection error.", "offline"],
    ["request timed out", "timedOut"],
    ['529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', "serverUnavailable"],
    ["502 Bad Gateway", "serverUnavailable"],
    ['429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of requests exceeded"}}', "rateLimited"],
    ['429 {"error":{"type":"usage_limit_reached","message":"The usage limit has been reached"}}', "usageLimit"],
    ["You exceeded your current quota, please check your plan and billing details.", "usageLimit"],
    ['403 {"type":"error","error":{"type":"permission_error","message":"Your account does not have access to Claude Code."}}', "forbidden"],
    ['401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', "forbidden"],
    ['404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-nope"}}', "modelUnavailable"],
    ["429 Quota exceeded. gemini-4-carbon is not available on the Google AI Ultra plan. Choose another model.", "modelUnavailable"],
    ["prompt is too long: 213462 tokens > 200000 maximum", "contextTooLong"],
    ["Throttling error: Too many tokens, please wait before trying again.", "rateLimited"],
    ["Agent is already processing a prompt. Use steer() or followUp().", "busy"],
  ])("explains %s as %s", (summary, reason) => {
    expect(failedTurnPresentation(summary, { provider: "anthropic" })).toMatchObject({ code: "requestFailed", params: { reason } });
  });

  it("keeps the provider's own line only where it helps", () => {
    expect(failedTurnPresentation('429 {"error":{"message":"Your limit resets at 3pm."},"type":"usage_limit_reached"}')).toEqual({
      code: "requestFailed", params: { reason: "usageLimit", explanation: "Your limit resets at 3pm." },
    });
    expect(failedTurnPresentation("fetch failed")).toEqual({ code: "requestFailed", params: { reason: "offline" } });
    expect(failedTurnPresentation("Model refused the request")).toEqual({ code: "requestFailed", params: { reason: "unknown", explanation: "Model refused the request" } });
  });

  it.each([
    STACK,
    `Cannot read properties of undefined (reading 'x')\n${STACK}`,
    `Unexpected response from https://api.example.com/v1/x: {"detail":{"trace":"abc"}}`,
    "ENOENT: no such file or directory, open '/Users/me/Picky.app/Contents/Resources/agentd/dist/x.js'",
    EXPIRED_ANTHROPIC,
    "403 <html><head><title>Just a moment...</title></head><body>cf-ray</body></html>",
    '403 \n<html\n lang="en"><body>x</body></html>',
    "TypeError: Cannot read properties of undefined (reading 'x')",
    `{"weird":true,"stack":"Error at /Users/me/a.js:1:2"}`,
  ])("never passes a stack, a path, a URL, or a body to the user: %s", (summary) => {
    const shown = JSON.stringify(failedTurnPresentation(summary));
    expect(shown).not.toMatch(/\bat \S+ \(|https?:|file:|\/Users\/|node_modules|stack|trace|\.js|<|TypeError/);
  });

  it("has a code for a failure without any text", () => {
    for (const summary of [undefined, "", "Agent error", "Pi runtime error"]) expect(failedTurnPresentation(summary)).toEqual({ code: "agentFailedWithoutDetail" });
  });
});
