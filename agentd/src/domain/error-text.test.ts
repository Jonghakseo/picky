import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { errorExplanation, presentableErrorText, redactSecrets } from "./error-text.js";
import { failedTurnPresentation } from "./failed-turn-presentation.js";

/** Made-up credentials, joined here so secret scanners do not read them as leaked ones. */
const BEARER = ["sk-ant", "oat01", "abcdefghijklmnop"].join("-");
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0In0", "c2lnbmF0dXJl"].join(".");

describe("redactSecrets", () => {
  it.each([
    ['token response {"access_token":"at-1234567890","refresh_token":"rt-1234567890","expires_in":3600}', ["at-1234567890", "rt-1234567890"]],
    ['stored {"type":"oauth","access":"plain-access","refresh":"plain-refresh"}', ["plain-access", "plain-refresh"]],
    ['nested "{\\"refresh_token\\":\\"rt-escaped-1\\"}"', ["rt-escaped-1"]],
    [`Authorization: Bearer ${BEARER}`, [BEARER]],
    ["POST https://x.test/token?code=auth-code-1&state=s-1&grant_type=refresh_token", ["auth-code-1", "s-1"]],
    ["key sk-proj-abcdefghijklmnop and ghp_abcdefghijklmnopqrst and ya29.abcdefghijklmnop", ["sk-proj-abcdefghijklmnop", "ghp_abcdefghijklmnopqrst", "ya29.abcdefghijklmnop"]],
    [`id ${JWT}`, JWT.split(".").slice(1)],
    ["refresh_token: rt-plain-1 and ANTHROPIC_API_KEY=plainvalue1 device_code=dc-1", ["rt-plain-1", "plainvalue1", "dc-1"]],
    ["x-api-key: plainheader\nCookie: a=1; session=abc", ["plainheader", "session=abc"]],
    ["Authorization: opaque value", ["opaque value"]],
    ["redirect code=abcdef1234567 at https://user:hunter2@host.test/", ["abcdef1234567", "hunter2"]],
    [String.raw`{"client_secret":"ab\"cd-rest"}`, ["cd-rest"]],
    [`refresh_token="rt-quoted" and { refresh_token: 'rt-single' } and {'access_token': 'at-single'}`, ["rt-quoted", "rt-single", "at-single"]],
  ])("takes credentials out of %s", (text, secrets) => {
    const redacted = redactSecrets(text);
    for (const secret of secrets) expect(redacted).not.toContain(secret);
  });

  it.each(["Basic authentication is not supported", "The basic functionality is missing", "Password: required", "api_key: missing", "TypeError: fetch failed; code=ENOTFOUND; errno=-3008"])("leaves ordinary words alone: %s", (text) => {
    expect(redactSecrets(text)).toBe(text);
  });

  it("keeps the words error matching reads", () => {
    const text = 'OAuth refresh failed for anthropic: status=400; body={"error":"invalid_grant","error_description":"Refresh token expired"}';
    expect(redactSecrets(text)).toBe(text);
  });
});

describe("errorExplanation", () => {
  it.each([
    ['429 {"type":"error","error":{"type":"rate_limit_error","message":"Usage credits are required for fast mode."},"request_id":"req_1"}', "Usage credits are required for fast mode."],
    ["503 Service Unavailable", "Service Unavailable"],
    ["Model refused the request\n    at run (file:///a/b.js:1:2)", "Model refused the request"],
  ])("keeps the readable line of %s", (raw, line) => {
    expect(errorExplanation(raw)).toBe(line);
  });

  it.each([
    "TypeError: x is not a function at /Users/me/app/index.js:10:5",
    "request to https://api.example.com/v1/messages failed",
    'unexpected body {"a":1',
    "ENOENT: no such file or directory, open '/var/folders/ab/c.json'",
    "    at run (file:///a/b.js:1:2)",
  ])("has nothing to show for %s", (raw) => {
    expect(errorExplanation(raw)).toBeUndefined();
  });
});

describe("long provider pages", () => {
  // Anthropic's refresh error quotes the whole response body. Quadratic matching took seconds here.
  it.each(["\n", " ", "<a", "eyJabcdef-", "{", "at "])("reads 200,000 characters of %j without holding the event loop", (unit) => {
    const text = `OAuth refresh failed for anthropic: body=${unit.repeat(200_000 / unit.length)}`;
    const started = performance.now();
    failedTurnPresentation(text, { provider: "anthropic" });
    presentableErrorText(text);
    redactSecrets(text);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("presentableErrorText", () => {
  const cases = JSON.parse(readFileSync(new URL("../../../contracts/errors/presentable-error-text.json", import.meta.url), "utf8")) as { shown: string[]; shortened: Record<string, string>; hidden: string[] };

  it("agrees with the contract the app follows", () => {
    for (const text of cases.shown) expect(presentableErrorText(text), text).toBe(text);
    for (const [text, short] of Object.entries(cases.shortened)) expect(presentableErrorText(text), text).toBe(short);
    for (const text of cases.hidden) expect(presentableErrorText(text), text).toBeUndefined();
  });
});
