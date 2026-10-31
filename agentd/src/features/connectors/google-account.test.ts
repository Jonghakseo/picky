import { describe, expect, it, vi } from "vitest";
import { InMemorySecretStore } from "../../platform/keychain.js";
import { GOOGLE_REFRESH_MARGIN_MS, GoogleAccessError, GoogleAccount } from "./google-account.js";
import { resolveGoogleOAuthClient } from "./google-client-config.js";
import { GoogleInvalidGrantError, type GoogleSignInResult } from "./google-oauth.js";

const CAL = ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"];
const DOCS = ["https://www.googleapis.com/auth/documents", "https://www.googleapis.com/auth/spreadsheets"];
const client = { clientId: "client-1", clientSecret: "s" };

function signIn(scopes: string[], overrides: Partial<GoogleSignInResult> = {}): GoogleSignInResult {
  return { accessToken: "access-1", refreshToken: "refresh-1", expiresAt: 10_000_000, scope: ["openid", "email", ...scopes].join(" "), email: "user@example.com", ...overrides };
}

function setup(options: { now?: number; refresh?: ReturnType<typeof vi.fn>; client?: typeof client | undefined } = {}) {
  const secrets = new InMemorySecretStore();
  const refresh = options.refresh ?? vi.fn(async () => ({ accessToken: "access-2", expiresAt: 20_000_000, scope: "" }));
  const revoke = vi.fn(async () => undefined);
  const onChange = vi.fn();
  const now = { value: options.now ?? 1_000_000 };
  const account = new GoogleAccount({
    secrets: () => secrets, broker: { refresh, revoke }, client: () => ("client" in options ? options.client : client), now: () => now.value, onChange,
  });
  return { account, secrets, refresh, revoke, onChange, now };
}

describe("GoogleAccount status", () => {
  it("is unavailable without an OAuth client, and disconnected before the first sign-in", async () => {
    expect(await setup({ client: undefined }).account.status()).toEqual({ id: "google", state: "unavailable", unavailableReason: "clientNotConfigured" });
    expect(await setup().account.status()).toEqual({ id: "google", state: "disconnected" });
  });

  it("is connected when every requested service was granted", async () => {
    const { account } = setup();
    await account.saveSignIn(signIn([...CAL, ...DOCS]), "client-1", ["calendar", "docs"]);
    expect(await account.status()).toEqual({
      id: "google", state: "connected", account: "user@example.com", grantedServices: ["calendar", "docs"], requestedServices: ["calendar", "docs"],
    });
  });

  it("is partial when the user unchecked a scope, and a half-granted service does not count as granted", async () => {
    const { account } = setup();
    // Calendar fully granted; Docs only half (no spreadsheets); Gmail missing.
    await account.saveSignIn(signIn([...CAL, DOCS[0]!]), "client-1", ["calendar", "docs", "gmail"]);
    const status = await account.status();
    expect(status.state).toBe("partial");
    expect(status.grantedServices).toEqual(["calendar"]);
    expect(status.requestedServices).toEqual(["calendar", "docs", "gmail"]);
  });
});

describe("GoogleAccount sign-in scope", () => {
  it("counts only the services asked for in this sign-in, even if Google also reports an older grant", async () => {
    const { account } = setup();
    await account.saveSignIn(signIn([...CAL, "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"]), "client-1", ["calendar"]);
    expect(await account.status()).toMatchObject({ state: "connected", grantedServices: ["calendar"] });
  });

  it("revokes the old grant before a narrower choice and asks for a new sign-in", async () => {
    const { account, revoke, onChange } = setup();
    const GMAIL = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"];
    await account.saveSignIn(signIn([...CAL, ...GMAIL]), "client-1", ["calendar", "gmail"]);
    await account.releaseNarrowedGrant(["calendar"]);
    expect(revoke).toHaveBeenCalledWith("refresh-1");
    expect((await account.status()).state).toBe("needsReauth");
    expect(onChange).toHaveBeenCalled();
  });

  it("leaves the grant alone when the new choice keeps or adds services", async () => {
    const { account, revoke } = setup();
    await account.saveSignIn(signIn(CAL), "client-1", ["calendar"]);
    await account.releaseNarrowedGrant(["calendar", "docs"]);
    await account.releaseNarrowedGrant(["calendar"]);
    expect(revoke).not.toHaveBeenCalled();
    expect((await account.status()).state).toBe("connected");
  });
});

describe("GoogleAccount forced refresh", () => {
  const rotating = () => {
    let n = 1;
    return vi.fn(async () => ({ accessToken: `fresh-${++n}`, expiresAt: 20_000_000, scope: "" }));
  };

  it("refreshes a token that is still fresh when the caller says Google rejected it", async () => {
    const refresh = rotating();
    const { account } = setup({ refresh });
    await account.saveSignIn(signIn(CAL), "client-1", ["calendar"]);
    expect((await account.getAccess({ forceRefresh: true, rejectedToken: "access-1" })).accessToken).toBe("fresh-2");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("hands a caller that lost the race the newer token instead of refreshing again", async () => {
    const refresh = rotating();
    const { account } = setup({ refresh });
    await account.saveSignIn(signIn(CAL), "client-1", ["calendar"]);
    const [first, second] = await Promise.all([
      account.getAccess({ forceRefresh: true, rejectedToken: "access-1" }),
      account.getAccess({ forceRefresh: true, rejectedToken: "access-1" }),
    ]);
    expect(first.accessToken).toBe(second.accessToken);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect((await account.getAccess({ forceRefresh: true, rejectedToken: "access-1" })).accessToken).toBe("fresh-2");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("ends the sign-in when the token a forced refresh produced is rejected as well", async () => {
    const { account, secrets, onChange } = setup({ refresh: rotating() });
    await account.saveSignIn(signIn(CAL), "client-1", ["calendar"]);
    const fresh = (await account.getAccess({ forceRefresh: true, rejectedToken: "access-1" })).accessToken;
    await expect(account.getAccess({ forceRefresh: true, rejectedToken: fresh })).rejects.toMatchObject({ code: "needsReauth" });
    expect(await secrets.read()).not.toContain("refresh-1");
    expect((await account.status()).state).toBe("needsReauth");
    expect(onChange).toHaveBeenCalled();
  });

  it("reports needsReauth when Google rejects the refresh token during a forced refresh", async () => {
    const refresh = vi.fn(async () => { throw new GoogleInvalidGrantError(); });
    const { account, onChange } = setup({ refresh });
    await account.saveSignIn(signIn(CAL), "client-1", ["calendar"]);
    await expect(account.getAccess({ forceRefresh: true, rejectedToken: "access-1" })).rejects.toMatchObject({ code: "needsReauth" });
    expect((await account.status()).state).toBe("needsReauth");
    expect(onChange).toHaveBeenCalled();
  });
});

describe("GoogleAccount access", () => {
  it("returns the stored token while it is fresh, without calling Google", async () => {
    const { account, refresh } = setup({ now: 1_000_000 });
    await account.saveSignIn(signIn(CAL), "client-1", ["calendar"]);
    expect((await account.getAccess()).accessToken).toBe("access-1");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes inside the 60 second margin, and concurrent callers share one refresh", async () => {
    const { account, refresh, secrets, now } = setup();
    await account.saveSignIn(signIn(CAL, { expiresAt: 5_000_000 }), "client-1", ["calendar"]);
    now.value = 5_000_000 - GOOGLE_REFRESH_MARGIN_MS + 1;
    const tokens = await Promise.all([account.getAccess(), account.getAccess(), account.getAccess()]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(tokens.map((token) => token.accessToken)).toEqual(["access-2", "access-2", "access-2"]);
    expect(JSON.parse((await secrets.read())!)).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-1" });
  });

  it("drops the tokens and reports needsReauth when Google rejects the refresh token", async () => {
    const refresh = vi.fn(async () => { throw new GoogleInvalidGrantError(); });
    const { account, secrets, onChange, now } = setup({ refresh });
    await account.saveSignIn(signIn(CAL, { expiresAt: 5_000_000 }), "client-1", ["calendar"]);
    now.value = 5_000_000;
    await expect(account.getAccess()).rejects.toMatchObject({ code: "needsReauth" });
    const stored = await secrets.read();
    expect(stored).not.toContain("refresh-1");
    expect(stored).not.toContain("access-1");
    expect(await account.status()).toMatchObject({ state: "needsReauth", account: "user@example.com" });
    expect(await account.grantedServices()).toEqual([]);
    expect(onChange).toHaveBeenCalled();
    await expect(account.getAccess()).rejects.toMatchObject({ code: "needsReauth" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the sign-in when a refresh fails for a transient reason", async () => {
    const refresh = vi.fn(async () => { throw new Error("network down"); });
    const { account, now } = setup({ refresh });
    await account.saveSignIn(signIn(CAL, { expiresAt: 5_000_000 }), "client-1", ["calendar"]);
    now.value = 5_000_000;
    await expect(account.getAccess()).rejects.toMatchObject({ code: "refreshFailed" });
    expect((await account.status()).state).toBe("connected");
  });

  it("treats tokens from a different OAuth client as needing a new sign-in", async () => {
    const { account, refresh } = setup();
    await account.saveSignIn(signIn(CAL), "another-client", ["calendar"]);
    await expect(account.getAccess()).rejects.toBeInstanceOf(GoogleAccessError);
    expect(refresh).not.toHaveBeenCalled();
    expect((await account.status()).state).toBe("needsReauth");
  });

  it("refuses when nothing is connected", async () => {
    await expect(setup().account.getAccess()).rejects.toMatchObject({ code: "notConnected" });
  });
});

describe("GoogleAccount disconnect", () => {
  it("revokes at Google and removes the local record", async () => {
    const { account, revoke, secrets } = setup();
    await account.saveSignIn(signIn(CAL), "client-1", ["calendar"]);
    await account.disconnect();
    expect(revoke).toHaveBeenCalledWith("refresh-1");
    expect(await secrets.read()).toBeUndefined();
    expect((await account.status()).state).toBe("disconnected");
  });

  it("removes the local record even when Google cannot be reached", async () => {
    const { account, revoke, secrets } = setup();
    revoke.mockRejectedValueOnce(new Error("offline"));
    await account.saveSignIn(signIn(CAL), "client-1", ["calendar"]);
    await account.disconnect();
    expect(await secrets.read()).toBeUndefined();
  });
});

describe("resolveGoogleOAuthClient", () => {
  const empty = { clientId: "", clientSecret: "" };

  it("is unconfigured when nothing names a client", () => {
    expect(resolveGoogleOAuthClient({}, empty)).toBeUndefined();
  });

  it("prefers the environment, then a development client file, then the bundled client", () => {
    const file = JSON.stringify({ installed: { client_id: "file-id", client_secret: "file-secret" } });
    const readFile = () => file;
    expect(resolveGoogleOAuthClient({ PICKY_GOOGLE_OAUTH_CLIENT_ID: "env-id", PICKY_GOOGLE_OAUTH_CLIENT_SECRET: "env-secret", PICKY_GOOGLE_OAUTH_CLIENT_FILE: "/x" }, { clientId: "b", clientSecret: "b" }, readFile))
      .toEqual({ clientId: "env-id", clientSecret: "env-secret" });
    expect(resolveGoogleOAuthClient({ PICKY_GOOGLE_OAUTH_CLIENT_FILE: "/x" }, { clientId: "b", clientSecret: "b" }, readFile)).toEqual({ clientId: "file-id", clientSecret: "file-secret" });
    expect(resolveGoogleOAuthClient({}, { clientId: "bundled", clientSecret: "" }, readFile)).toEqual({ clientId: "bundled" });
  });

  it("falls back to the bundled client when the development file is unreadable", () => {
    const missing = () => { throw new Error("ENOENT"); };
    expect(resolveGoogleOAuthClient({ PICKY_GOOGLE_OAUTH_CLIENT_FILE: "/nope" }, { clientId: "bundled", clientSecret: "s" }, missing)).toEqual({ clientId: "bundled", clientSecret: "s" });
  });
});
