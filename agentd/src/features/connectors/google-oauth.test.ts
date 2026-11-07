import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GoogleInvalidClientError,
  GoogleInvalidGrantError,
  GoogleOAuthBroker,
  GoogleOAuthCancelledError,
  GoogleOAuthDeniedError,
  GoogleOAuthTimeoutError,
  type GoogleOAuthEndpoints,
} from "./google-oauth.js";

/** A stand-in for Google's token, revoke, and userinfo endpoints on a local port. */
class FakeGoogle {
  readonly tokenRequests: URLSearchParams[] = [];
  readonly revoked: string[] = [];
  tokenResponse: { status: number; body: Record<string, unknown> } = { status: 200, body: {} };
  /** How long the token endpoint takes to answer. */
  tokenDelayMs = 0;
  private server!: Server;
  endpoints!: GoogleOAuthEndpoints;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += String(chunk); });
      req.on("end", () => {
        const form = new URLSearchParams(raw);
        if (req.url === "/token") {
          this.tokenRequests.push(form);
          setTimeout(() => res.writeHead(this.tokenResponse.status, { "content-type": "application/json" }).end(JSON.stringify(this.tokenResponse.body)), this.tokenDelayMs);
        } else if (req.url === "/revoke") {
          this.revoked.push(form.get("token") ?? "");
          res.writeHead(200).end("{}");
        } else if (req.url === "/userinfo") {
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ email: "info@example.com" }));
        } else res.writeHead(404).end();
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    this.endpoints = { authorize: `${base}/authorize`, token: `${base}/token`, revoke: `${base}/revoke`, userInfo: `${base}/userinfo` };
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

function idToken(email: string): string {
  return `h.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.s`;
}

const client = { clientId: "client-1", clientSecret: "secret-1" };
const GOOD_TOKENS = {
  access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, id_token: idToken("user@example.com"),
  scope: "openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly",
};

describe("GoogleOAuthBroker", () => {
  let google: FakeGoogle;
  beforeEach(async () => { google = new FakeGoogle(); await google.start(); google.tokenResponse = { status: 200, body: GOOD_TOKENS }; });
  afterEach(async () => { await google.stop(); });

  const broker = (extra: { signInTimeoutMs?: number } = {}) => new GoogleOAuthBroker({ endpoints: google.endpoints, now: () => 1_000_000, ...extra });

  it("signs in with PKCE, offline access, and the requested scopes, and returns the account email", async () => {
    let authUrl!: URL;
    const result = await broker().signIn({
      client, services: ["calendar"],
      onAuthUrl: (url) => {
        authUrl = new URL(url);
        const redirect = new URL(authUrl.searchParams.get("redirect_uri")!);
        // The browser follows Google's redirect back to the loopback server.
        void fetch(`${redirect.origin}/callback?code=auth-code&state=${authUrl.searchParams.get("state")}`);
      },
    });

    expect(authUrl.origin + authUrl.pathname).toBe(google.endpoints.authorize);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("access_type")).toBe("offline");
    expect(authUrl.searchParams.get("prompt")).toBe("consent");
    // Earlier grants must not be folded into the answer, or "Change items" could never narrow a connection.
    expect(authUrl.searchParams.has("include_granted_scopes")).toBe(false);
    expect(authUrl.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(authUrl.searchParams.get("scope")!.split(" ")).toEqual(expect.arrayContaining([
      "openid", "email", "https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    ]));

    expect(google.tokenRequests).toHaveLength(1);
    const exchange = google.tokenRequests[0]!;
    expect(exchange.get("code")).toBe("auth-code");
    expect(exchange.get("client_secret")).toBe("secret-1");
    expect(exchange.get("redirect_uri")).toBe(authUrl.searchParams.get("redirect_uri"));
    // The verifier sent to the token endpoint must hash to the challenge the browser was given.
    expect(createHash("sha256").update(exchange.get("code_verifier")!).digest("base64url")).toBe(authUrl.searchParams.get("code_challenge"));

    expect(result).toMatchObject({ accessToken: "access-1", refreshToken: "refresh-1", email: "user@example.com", expiresAt: 1_000_000 + 3_600_000 });
  });

  it("refuses a callback whose state is wrong, keeps waiting, and finishes with the right one", async () => {
    const statuses: number[] = [];
    let browser: Promise<void> = Promise.resolve();
    const result = await broker().signIn({
      client, services: ["calendar"],
      onAuthUrl: (url) => {
        const authUrl = new URL(url);
        const redirect = new URL(authUrl.searchParams.get("redirect_uri")!);
        browser = (async () => {
          statuses.push((await fetch(`${redirect.origin}/callback?code=stolen&state=wrong`)).status);
          statuses.push((await fetch(`${redirect.origin}/callback?code=auth-code&state=${authUrl.searchParams.get("state")}`)).status);
        })();
      },
    });
    await browser;
    expect(statuses).toEqual([400, 200]);
    expect(google.tokenRequests.map((request) => request.get("code"))).toEqual(["auth-code"]);
    expect(result.refreshToken).toBe("refresh-1");
  });

  it("rejects when the user declines on the consent page", async () => {
    await expect(broker().signIn({
      client, services: ["calendar"],
      onAuthUrl: (url) => {
        const authUrl = new URL(url);
        const redirect = new URL(authUrl.searchParams.get("redirect_uri")!);
        void fetch(`${redirect.origin}/callback?error=access_denied&state=${authUrl.searchParams.get("state")}`);
      },
    })).rejects.toBeInstanceOf(GoogleOAuthDeniedError);
    expect(google.tokenRequests).toHaveLength(0);
  });

  it("shows the finished page in the browser's language only", async () => {
    const pages: Record<string, string> = {};
    let browser: Promise<void> = Promise.resolve();
    await broker().signIn({
      client, services: ["calendar"],
      onAuthUrl: (url) => {
        const authUrl = new URL(url);
        const redirect = new URL(authUrl.searchParams.get("redirect_uri")!);
        browser = (async () => {
          pages.en = await (await fetch(`${redirect.origin}/callback?code=x&state=wrong`, { headers: { "accept-language": "en-US,en;q=0.9,ko;q=0.8" } })).text();
          pages.ko = await (await fetch(`${redirect.origin}/callback?code=auth-code&state=${authUrl.searchParams.get("state")}`, { headers: { "accept-language": "ko-KR,ko;q=0.9,en-US;q=0.8" } })).text();
        })();
      },
    });
    await browser;
    expect(pages.en).toContain("This link is not valid.");
    expect(pages.en).not.toContain("유효하지 않은 링크예요.");
    expect(pages.ko).toContain("Picky에 연결됐어요.");
    expect(pages.ko).not.toContain("Picky is connected.");
    expect(pages.ko).toContain('aria-label="Picky"');
  });

  it("stops listening when cancelled", async () => {
    const controller = new AbortController();
    let redirectOrigin = "";
    const pending = broker().signIn({
      client, services: ["calendar"], signal: controller.signal,
      onAuthUrl: (url) => {
        redirectOrigin = new URL(new URL(url).searchParams.get("redirect_uri")!).origin;
        queueMicrotask(() => controller.abort());
      },
    });
    await expect(pending).rejects.toBeInstanceOf(GoogleOAuthCancelledError);
    await expect(fetch(`${redirectOrigin}/callback?code=x&state=y`)).rejects.toThrow();
  });

  it("gives up after the sign-in time limit", async () => {
    await expect(broker({ signInTimeoutMs: 30 }).signIn({ client, services: ["calendar"], onAuthUrl: () => {} })).rejects.toBeInstanceOf(GoogleOAuthTimeoutError);
  });

  it("revokes the grant of a code exchange that finishes after the sign-in already timed out", async () => {
    google.tokenDelayMs = 150;
    await expect(broker({ signInTimeoutMs: 40 }).signIn({
      client, services: ["calendar"],
      onAuthUrl: (url) => {
        const authUrl = new URL(url);
        void fetch(`${new URL(authUrl.searchParams.get("redirect_uri")!).origin}/callback?code=late&state=${authUrl.searchParams.get("state")}`).catch(() => undefined);
      },
    })).rejects.toBeInstanceOf(GoogleOAuthTimeoutError);
    await vi.waitFor(() => expect(google.revoked).toEqual(["refresh-1"]));
  });

  it("fails when Google returns no refresh token, instead of saving a sign-in that cannot last", async () => {
    google.tokenResponse = { status: 200, body: { ...GOOD_TOKENS, refresh_token: undefined } };
    await expect(broker().signIn({
      client, services: ["calendar"],
      onAuthUrl: (url) => {
        const authUrl = new URL(url);
        void fetch(`${new URL(authUrl.searchParams.get("redirect_uri")!).origin}/callback?code=c&state=${authUrl.searchParams.get("state")}`);
      },
    })).rejects.toThrow(/refresh token/);
  });

  it("refreshes an access token", async () => {
    google.tokenResponse = { status: 200, body: { access_token: "access-2", expires_in: 1800, scope: "openid email" } };
    const refreshed = await broker().refresh(client, "refresh-1");
    expect(refreshed).toEqual({ accessToken: "access-2", expiresAt: 1_000_000 + 1_800_000, scope: "openid email" });
    expect(google.tokenRequests[0]!.get("grant_type")).toBe("refresh_token");
    expect(google.tokenRequests[0]!.get("refresh_token")).toBe("refresh-1");
  });

  it("reports a rejected refresh token as invalid_grant, and any other failure as transient", async () => {
    google.tokenResponse = { status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } };
    await expect(broker().refresh(client, "refresh-1")).rejects.toBeInstanceOf(GoogleInvalidGrantError);
    google.tokenResponse = { status: 503, body: {} };
    const error = await broker().refresh(client, "refresh-1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(GoogleInvalidGrantError);
  });

  it("reports a client Google no longer knows as an invalid client, not as an invalid grant", async () => {
    for (const code of ["invalid_client", "deleted_client", "unauthorized_client"]) {
      google.tokenResponse = { status: 401, body: { error: code } };
      const error = await broker().refresh(client, "refresh-1").catch((e: unknown) => e);
      expect(error, code).toBeInstanceOf(GoogleInvalidClientError);
      expect(error, code).not.toBeInstanceOf(GoogleInvalidGrantError);
    }
    google.tokenResponse = { status: 400, body: { error: "invalid_grant" } };
    const grant = await broker().refresh(client, "refresh-1").catch((e: unknown) => e);
    expect(grant).toBeInstanceOf(GoogleInvalidGrantError);
    expect(grant).not.toBeInstanceOf(GoogleInvalidClientError);
  });

  it("revokes a token", async () => {
    await broker().revoke("refresh-1");
    expect(google.revoked).toEqual(["refresh-1"]);
  });
});
