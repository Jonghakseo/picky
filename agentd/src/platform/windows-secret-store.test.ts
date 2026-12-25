import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSecretStore } from "./keychain.js";
import { WindowsSecretStore, type SecretScriptRunner } from "./windows-secret-store.js";

const location = { service: "com.jonghakseo.picky.connectors", account: "google" };
const secret = JSON.stringify({ refreshToken: "1//é한글 \"quoted\" 😀".repeat(400) });
let directory: string;
beforeEach(() => { directory = path.join(mkdtempSync(path.join(tmpdir(), "picky-secrets-")), "Secrets"); });
afterEach(() => rmSync(path.dirname(directory), { recursive: true, force: true }));

/** Stands in for DPAPI: "encrypts" by reversing the text, and records what was put where. */
function fakeWindows() {
  const calls: Array<{ script: string; input: string }> = [];
  const run: SecretScriptRunner = async (script, input) => {
    calls.push({ script, input });
    return Buffer.from([...Buffer.from(input, "base64")].reverse()).toString("base64");
  };
  return { calls, run };
}

describe("WindowsSecretStore", () => {
  // parity: P19-229
  it("keeps only the encrypted form on disk, and the secret out of the script", async () => {
    const { calls, run } = fakeWindows();
    const store = new WindowsSecretStore(location, { directory, run });
    expect(await store.read()).toBeUndefined();
    await store.write(secret);
    expect(await store.read()).toBe(secret);

    expect(readdirSync(directory)).toEqual(["com.jonghakseo.picky.connectors.google.dpapi"]);
    const stored = readFileSync(path.join(directory, "com.jonghakseo.picky.connectors.google.dpapi"), "utf8");
    expect(stored).not.toContain(Buffer.from(secret).toString("base64").slice(0, 40));
    for (const { script } of calls) {
      expect(script).not.toContain("refreshToken");
      expect(script).not.toContain(Buffer.from(secret).toString("base64").slice(0, 40));
    }
    // Another start of Picky reads it.
    expect(await new WindowsSecretStore(location, { directory, run }).read()).toBe(secret);
    await store.delete();
    expect(await store.read()).toBeUndefined();
    await expect(store.delete()).resolves.toBeUndefined();
  });

  // parity: P19-232
  it("belongs to the signed-in user and not to the unlocked screen: nothing it asks of Windows shows a window or waits for one", async () => {
    const { calls, run } = fakeWindows();
    const store = new WindowsSecretStore(location, { directory, run });
    await store.write(secret);
    await store.read();
    expect(calls).toHaveLength(2);
    for (const { script } of calls) {
      expect(script).toContain("'CurrentUser'");
      expect(script).not.toMatch(/Prompt|UserConsent|Get-Credential|PasswordVault/i);
    }
  });

  it("keeps the stored secret when a write fails, and does not repeat what Windows printed", async () => {
    const { run } = fakeWindows();
    await new WindowsSecretStore(location, { directory, run }).write("kept");
    const failing = new WindowsSecretStore(location, { directory, run: async () => "Error near c2VjcmV0: line 1" });
    const failure = await failing.write("replaced").then(() => undefined, (error: Error) => error.message);
    expect(failure).toMatch(/write failed/);
    expect(failure).not.toContain("c2VjcmV0");
    expect(await new WindowsSecretStore(location, { directory, run }).read()).toBe("kept");
  });

  it("refuses a name that could change the script or the path", () => {
    for (const account of ["a b", "x'; exit", "..\\up", ""]) expect(() => new WindowsSecretStore({ service: "svc", account }, { directory })).toThrow(/plain words/);
  });

  it.runIf(process.platform === "win32")("round-trips through DPAPI, and refuses a file moved to another name", async () => {
    const store = new WindowsSecretStore(location, { directory });
    await store.write(secret);
    expect(await store.read()).toBe(secret);
    await store.write("");
    expect(await store.read()).toBe("");
    await store.write("replaced");
    expect(await store.read()).toBe("replaced");

    const [file] = readdirSync(directory);
    writeFileSync(path.join(directory, "com.jonghakseo.picky.connectors.gmail.dpapi"), readFileSync(path.join(directory, file!)));
    await expect(new WindowsSecretStore({ ...location, account: "gmail" }, { directory }).read()).rejects.toThrow(/could not encrypt or decrypt/);
  }, 60_000);
});

describe("createSecretStore on Windows", () => {
  it("has a store, so connectors do not report themselves unavailable", () => {
    expect(createSecretStore(location, "win32")).toBeInstanceOf(WindowsSecretStore);
  });
});
