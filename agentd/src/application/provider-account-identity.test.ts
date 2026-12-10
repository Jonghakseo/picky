import { describe, expect, it } from "vitest";
import { createAccountIdentifier, GOOGLE_USERINFO_URL } from "./provider-account-identity.js";

describe("createAccountIdentifier for the Google AI Ultra plan", () => {
  it("names a sign-in by Google's account id and address, so signing in again refreshes the same account", async () => {
    const asked: Array<{ url: string; authorization: string | undefined }> = [];
    const identify = createAccountIdentifier({
      fetch: async (url, init) => {
        asked.push({ url, authorization: init.headers.Authorization });
        return { status: 200, json: async () => ({ sub: "1234567890", email: "me@example.com", email_verified: true }) };
      },
    });

    const identity = await identify("google-ai-ultra", { type: "oauth", access: "ya29.token" });

    expect(identity).toEqual({ identity: "1234567890", label: "me@example.com" });
    expect(asked).toEqual([{ url: GOOGLE_USERINFO_URL, authorization: "Bearer ya29.token" }]);
  });

  it("keeps the sign-in as its own account when Google does not answer", async () => {
    const identify = createAccountIdentifier({ fetch: async () => ({ status: 401, json: async () => ({}) }) });

    expect(await identify("google-ai-ultra", { type: "oauth", access: "ya29.token" })).toBeUndefined();
  });
});
