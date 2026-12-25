/** An agent's question about a Vault item (`PickyVaultPresentationTests`). */
import { beforeAll, describe, expect, it } from "vitest";
import type { PickyExtensionUiRequest } from "@src/protocol";
import { hubStrings } from "../../tools/hub-harness/strings.mjs";
import { setLocale } from "../i18n";
import { answeredApproval, approvalOf, deadlineText, secondsUntil } from "./approval";

beforeAll(() => {
  (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = hubStrings();
  setLocale("en");
});

type Params = Extract<NonNullable<PickyExtensionUiRequest["presentation"]>, { code: "vaultUseApproval" }>["params"];
const AT = "2026-12-25T00:00:00.000Z";
const request = (params: Partial<Params> = {}): PickyExtensionUiRequest => ({
  id: "q", sessionId: "s", method: "askUserQuestion", title: "raw title", description: "raw text", createdAt: AT,
  presentation: { code: "vaultUseApproval", params: { item: "Sentry API", requesterKind: "pickle", requesterLabel: "Release", target: "GET sentry.io/api/", scopes: ["once", "session", "always"], ...params } },
  questions: [{ id: "scope", type: "radio", prompt: "raw", options: [{ value: "once", label: "raw" }] }],
});
const of = (params: Partial<Params> = {}) => approvalOf(request(params))!;

describe("the question", () => {
  // parity: P24-163
  it("names the item, who asks, and what for", () => {
    expect([of().title, of().detail]).toEqual(["Use the \u201cSentry API\u201d token?", "The \u201cRelease\u201d Pickle wants to use it for a GET sentry.io/api/ request. Picky attaches the value to the request, so the Pickle never sees it."]);
    expect(of({ requesterLabel: " " }).detail).toMatch(/^A Pickle wants/);
    expect(of({ requesterKind: "main", requesterLabel: "Momo" }).detail).toMatch(/^The main agent wants to use it for a GET/);
    expect(of({ requesterKind: "main", requesterTask: "Prices" }).detail).toContain("in its \u201cPrices\u201d Task");
    const page = of({ route: "browser", target: "github.com/login", secrets: ["password", "otp"] });
    expect([page.title, page.detail]).toEqual(["Use the \u201cSentry API\u201d login?", expect.stringContaining("wants to enter the password and OTP code on a page at github.com/login.")]);
    expect(of({ route: "browser", secrets: [] }).detail).toContain("the username");
    const command = of({ route: "command", target: "KEY=\u2026 curl -s x", requesterKind: "main", requesterTask: "Prices" });
    expect([command.title, command.detail]).toEqual(["Use the \u201cSentry API\u201d token in a command?", expect.stringMatching(/in its \u201cPrices\u201d Task[\s\S]*\n\nKEY=\u2026 curl -s x$/)]);
  });

  // parity: P24-164
  it("offers only what the daemon offered, the shortest first, and no row for one choice alone", () => {
    expect(of({ scopes: ["always", "once", "session"] }).scopes.map(({ scope, label }) => [scope, label])).toEqual([["once", "Just this time"], ["session", "Keep allowing this Pickle"], ["always", "Always allow (stop asking for this item)"]]);
    expect([of({ scopes: ["once"] }), of({ scopes: [] }), of({ scopes: ["always"] })].map(({ scopes, showsScopes }) => [scopes.map(({ scope }) => scope), showsScopes])).toEqual([[["once"], false], [["once"], false], [["always"], true]]);
    const always = (params: Partial<Params>) => of(params).scopes.at(-1)!.description;
    expect(new Set([always({}), always({ route: "browser", secrets: ["password"] }), always({ route: "browser", secrets: ["otp"] }), always({ route: "browser", secrets: ["password", "otp"] })]).size).toBe(4);
  });

  // parity: P24-165
  it("registers an OTP with a word of its own and a warning", () => {
    const enroll = of({ route: "otpEnroll", target: "github.com/security", scopes: ["once"] });
    expect([enroll.title, enroll.allow, of().allow]).toEqual(["Register an OTP for \u201cSentry API\u201d?", "Register", "Allow"]);
    expect(enroll.detail).toMatch(/github\.com\/security[\s\S]*\n\nIf you already use an authenticator app/);
  });

  // parity: P24-166
  it("denies by itself once its time from the asking is over", () => {
    expect(of().deadline).toBeUndefined();
    const { deadline } = of({ timeoutSeconds: 30 });
    expect([0, 100, 29_001, 30_000, 99_000].map((ms) => secondsUntil(deadline!, Date.parse(AT) + ms))).toEqual([30, 30, 1, 0, 0]);
    expect([deadlineText(1), deadlineText(24)]).toEqual(["Denies in 1 second without an answer", "Denies in 24 seconds without an answer"]);
  });

  // parity: P24-167
  it("shows names as they were typed, and leaves a use it does not know to the daemon's text", () => {
    const { title, detail } = of({ item: "my_token*", requesterLabel: "[x](y)", target: "GET a.example/_b_" });
    expect([title, detail]).toEqual([expect.stringContaining("my\\_token\\*"), expect.stringMatching(/\\\[x\\\]\\\(y\\\).*\\_b\\_/)]);
    const newer = request({ route: "ssh" as never });
    expect([approvalOf(newer), answeredApproval(newer)]).toEqual([undefined, newer]);
    expect(approvalOf({ ...request(), presentation: undefined })).toBeUndefined();
  });

  it("keeps its words when it was answered", () => {
    const shown = answeredApproval(request({ route: "command" }));
    expect([shown.title, shown.questions![0]!.options!.map(({ label }) => label)]).toEqual(["Use the \u201cSentry API\u201d token in a command?", ["Just this time", "Keep allowing this Pickle", "Always allow (stop asking for this item)"]]);
  });
});
