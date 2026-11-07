import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GmailCliInputError, gmailConnectProblem, gmailFailureMessage, matchGmailOperation, readGmailClientFile } from "./gmail-cli.js";

describe("picky gmail-connect", () => {
  it("reports the sign-in URL while it keeps waiting, and ends on its own command's result", () => {
    const urls: string[] = [];
    const match = matchGmailOperation("connect", (url) => urls.push(url));

    expect(match({ type: "connectorAuthUrlRequested", requestId: "c1", url: "https://accounts.google.com/x" }, "c1")).toBeNull();
    expect(urls).toEqual(["https://accounts.google.com/x"]);
    // Another command's events, and the wrong operation, do not end the wait.
    expect(match({ type: "connectorOperationCompleted", requestId: "other", operation: "connect", ok: true }, "c1")).toBeNull();
    expect(match({ type: "connectorOperationCompleted", requestId: "c1", operation: "setClient", ok: true }, "c1")).toBeNull();
    expect(match({ type: "connectorOperationCompleted", requestId: "c1", operation: "connect", ok: true, connector: { account: "me@gmail.example" } }, "c1"))
      .toMatchObject({ ok: true, connector: { account: "me@gmail.example" } });
  });

  it("tells the agent what to do next when the file is the wrong kind", () => {
    expect(gmailFailureMessage({ ok: false, errorCode: "wrongClientType" })).toMatch(/Desktop app/);
    expect(gmailFailureMessage({ ok: false, errorCode: "clientNotConfigured" })).toMatch(/picky gmail-client/);
  });
});

describe("picky gmail-connect outcome", () => {
  it("is a failure when only one of the two Gmail items was allowed, so the agent asks again", () => {
    const problem = gmailConnectProblem({ ok: true, connector: { state: "partial", account: "me@gmail.example" } });
    expect(problem).toMatch(/both Gmail items/);
    expect(problem).toMatch(/picky gmail-connect/);
  });

  it("passes a fully connected Gmail and reports a failed one", () => {
    expect(gmailConnectProblem({ ok: true, connector: { state: "connected", account: "me@gmail.example" } })).toBeUndefined();
    expect(gmailConnectProblem({ ok: false, errorCode: "denied" })).toMatch(/declined/);
  });

  it("tells the agent to look at the browser tab when nobody finished the sign-in", () => {
    expect(gmailFailureMessage({ ok: false, errorCode: "timeout" })).toMatch(/blocked/);
  });
});

describe("picky gmail-client", () => {
  it("reads the client file relative to the caller's folder and refuses an empty one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-gmail-cli-"));
    try {
      await writeFile(join(dir, "client.json"), '{"installed":{}}');
      await writeFile(join(dir, "empty.json"), "  ");
      expect(await readGmailClientFile("client.json", dir)).toBe('{"installed":{}}');
      await expect(readGmailClientFile("empty.json", dir)).rejects.toBeInstanceOf(GmailCliInputError);
      await expect(readGmailClientFile("missing.json", dir)).rejects.toBeInstanceOf(GmailCliInputError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
