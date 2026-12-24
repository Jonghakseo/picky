import { describe, expect, it } from "vitest";
import { parseLoginPrompt, parseScopes, readAuthStatus } from "./gh-auth-policy.js";

const status = (hosts: unknown, extra: { exitCode?: number | null; stderr?: string } = {}) =>
  readAuthStatus({ exitCode: extra.exitCode ?? 0, stdout: JSON.stringify({ hosts }), stderr: extra.stderr ?? "" });

const account = (fields: Record<string, unknown>) => ({ state: "success", active: true, host: "github.com", login: "octocat", tokenSource: "keyring", scopes: "gist, read:org, repo", gitProtocol: "https", ...fields });

describe("the login status of gh", () => {
  it("is connected for an active account whose token has the repo scope", () => {
    expect(status({ "github.com": [account({})] })).toEqual({ kind: "connected", login: "octocat", scopes: ["gist", "read:org", "repo"] });
  });

  it("asks for permissions when the token has no repo scope, and when it lists none", () => {
    expect(status({ "github.com": [account({ scopes: "gist, read:org" })] })).toMatchObject({ kind: "missingScopes", login: "octocat" });
    expect(status({ "github.com": [account({ scopes: "" })] })).toMatchObject({ kind: "missingScopes" });
  });

  it("uses the active account when several are signed in", () => {
    const reading = status({ "github.com": [account({ active: false, login: "old", scopes: "repo" }), account({ login: "work", scopes: "repo" })] });
    expect(reading).toMatchObject({ kind: "connected", login: "work" });
  });

  it("is signed out with no account, for another host only, or for a token GitHub rejected", () => {
    expect(status({})).toEqual({ kind: "signedOut" });
    expect(status({ "ghe.example.com": [account({ host: "ghe.example.com" })] })).toEqual({ kind: "signedOut" });
    expect(status({ "github.com": [account({ state: "error", login: undefined })] })).toEqual({ kind: "signedOut" });
  });

  it("does not claim the account is signed out when GitHub could not be reached", () => {
    expect(status({ "github.com": [account({ state: "timeout" })] })).toMatchObject({ kind: "failed", code: "statusFailed" });
    expect(readAuthStatus({ exitCode: null, stdout: "", stderr: "", spawnError: "spawn gh ENOENT" })).toMatchObject({ kind: "failed", code: "statusFailed" });
    expect(readAuthStatus({ exitCode: 1, stdout: "", stderr: "something broke\n" })).toMatchObject({ kind: "failed", code: "statusFailed", message: "something broke" });
  });

  it("recognizes a gh that is too old for --json", () => {
    expect(readAuthStatus({ exitCode: 1, stdout: "", stderr: "unknown flag: --json\n\nUsage: gh auth status" })).toMatchObject({ kind: "failed", code: "toolTooOld" });
  });

  it("reads scopes written as a string, a quoted string, or a list", () => {
    expect(parseScopes("gist, read:org, repo")).toEqual(["gist", "read:org", "repo"]);
    expect(parseScopes("'gist', 'repo'")).toEqual(["gist", "repo"]);
    expect(parseScopes(["repo", " workflow "])).toEqual(["repo", "workflow"]);
    expect(parseScopes(undefined)).toEqual([]);
  });
});

describe("the device login prompt", () => {
  it("reads the code and the URL gh prints without a terminal", () => {
    const text = "! First copy your one-time code: 1A2B-3C4D\nOpen this URL to continue in your web browser: https://github.com/login/device\n";
    expect(parseLoginPrompt(text)).toEqual({ code: "1A2B-3C4D", url: "https://github.com/login/device" });
  });

  it("reads the code gh put on the clipboard, as it prints it on Windows", () => {
    const text = "\n! One-time code (1A2B-3C4D) copied to clipboard\nOpen this URL to continue in your web browser: https://github.com/login/device\n";
    expect(parseLoginPrompt(text)).toEqual({ code: "1A2B-3C4D", url: "https://github.com/login/device" });
  });

  it("waits for the whole code: a half-written line gives nothing", () => {
    expect(parseLoginPrompt("! First copy your one-time code: 1A2B")).toEqual({});
  });

  it("falls back to the device page when only the code was printed, and never takes a URL outside github.com", () => {
    expect(parseLoginPrompt("! First copy your one-time code: ABCD-1234\n")).toEqual({ code: "ABCD-1234", url: "https://github.com/login/device" });
    expect(parseLoginPrompt("! First copy your one-time code: ABCD-1234\nOpen https://evil.example.com/login/device\n")).toEqual({ code: "ABCD-1234", url: "https://github.com/login/device" });
  });
});
