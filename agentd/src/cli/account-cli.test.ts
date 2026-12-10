import { describe, expect, it } from "vitest";
import { formatUsage, registerAccountCommands } from "./account-cli.js";
import { runFakeCli, type FakeHandler } from "./__tests__/fake-cli-deps.js";

const NOW = new Date(2026, 10, 20, 9, 0, 0, 0);
const local = (hours: number, minutes: number) => new Date(2026, 10, 20, hours, minutes).toISOString();

describe("formatUsage", () => {
  it("shows percent left with reset times, per-model windows, and the other accounts", () => {
    const lines = formatUsage({
      checkedAt: local(8, 59),
      providers: [{
        provider: "anthropic", plan: "Max", checkedAt: local(8, 59), errorMessage: null,
        session: { usedPercent: 30, resetsAt: local(11, 0) }, weekly: { usedPercent: 82.4, resetsAt: null }, resets: null,
        models: [{ model: "opus", usedPercent: 50, resetsAt: null }],
      }],
      accounts: [
        { provider: "anthropic", accountId: "a-1", label: "me@work", name: null, active: true, plan: "Max", checkedAt: null, errorMessage: null, needsLogin: false, session: null, weekly: null },
        { provider: "anthropic", accountId: "a-2", label: "me@home", name: "Home", active: false, plan: "Pro", checkedAt: null, errorMessage: null, needsLogin: true, session: null, weekly: null },
      ],
    }, NOW);
    expect(lines).toEqual([
      "anthropic\tMax",
      "  session 70% left (resets 11:00)  weekly 18% left",
      "  opus weekly 50% left",
      "  other account a-2\tHome\tPro\tsign-in expired",
    ]);
  });

  it("says so when no provider is subscribed", () => {
    expect(formatUsage({ checkedAt: local(9, 0), providers: [] }, NOW)[0]).toMatch(/^No subscribed provider/);
  });
});

describe("picky account-switch", () => {
  const status = (active: string): FakeHandler => (frame) => ({
    type: "piOAuthStatus",
    providerId: frame.providerId,
    configured: true,
    accounts: [
      { id: "acct-1", label: "me@work", active: active === "acct-1" },
      { id: "acct-2", label: "me@home", name: "Home", active: active === "acct-2" },
    ],
  });

  it("finds the account by name or label and switches the provider an alias names", async () => {
    const result = await runFakeCli(registerAccountCommands, ["account-switch", "claude", "home"], { getPiOAuthStatus: status("acct-1"), switchPiOAuthAccount: status("acct-2") });
    expect(result.frames.at(-1)).toEqual({ type: "switchPiOAuthAccount", providerId: "anthropic", accountId: "acct-2" });
    expect(result.out).toBe("anthropic now uses Home (acct-2)\n");
  });

  it("sends nothing for the account already in use, and lists the accounts for one it cannot find", async () => {
    const same = await runFakeCli(registerAccountCommands, ["account-switch", "anthropic", "acct-1", "--json"], { getPiOAuthStatus: status("acct-1") });
    expect(JSON.parse(same.out)).toEqual({ schemaVersion: 1, provider: "anthropic", accountId: "acct-1", changed: false });
    expect(same.frames.map((frame) => frame.type)).toEqual(["getPiOAuthStatus"]);

    const missing = await runFakeCli(registerAccountCommands, ["account-switch", "codex", "other"], { getPiOAuthStatus: status("acct-1") });
    expect(missing.failure?.code).toBe(1);
    expect(missing.failure?.message).toContain("openai-codex\tacct-2\tHome");
    expect((await runFakeCli(registerAccountCommands, ["account-switch", "grok", "x"], {})).failure?.code).toBe(64);
  });

  it("switches the Google AI Ultra plan's accounts through its aliases", async () => {
    const result = await runFakeCli(registerAccountCommands, ["account-switch", "gemini", "me@home"], { getPiOAuthStatus: status("acct-1"), switchPiOAuthAccount: status("acct-2") });
    expect(result.frames.at(-1)).toEqual({ type: "switchPiOAuthAccount", providerId: "google-ai-ultra", accountId: "acct-2" });
  });
});
