import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSecretFolder } from "./keychain.js";
import { WindowsSecretFolder } from "./windows-secret-folder.js";
import type { SecretScriptRunner } from "./windows-secret-store.js";

const SERVICE = "com.jonghakseo.picky.test";
const SECRET = "p\u00e4ss \u{1F952} \"quoted\" ";
let directory: string;
beforeEach(() => { directory = path.join(mkdtempSync(path.join(tmpdir(), "picky-secret-folder-")), "Secrets"); });
afterEach(() => rmSync(path.dirname(directory), { recursive: true, force: true }));

/** Stands in for DPAPI: a sealed secret is its entropy and its text, reversed, and opens with the same entropy only. */
function fakeWindows() {
  const runs: Array<{ script: string; input: string }> = [];
  const run: SecretScriptRunner = async (script, input) => {
    runs.push({ script, input });
    const isRead = script.includes("catch");
    return input.trim().split("\n").map((line) => {
      const [entropy, data] = line.split(" ") as [string, string];
      const flipped = (text: string): string => Buffer.from([...Buffer.from(text, "utf8")].reverse()).toString("base64");
      if (!isRead) return flipped(`${entropy} ${data}`);
      const [sealedWith, secret] = Buffer.from([...Buffer.from(data, "base64")].reverse()).toString("utf8").split(" ") as [string, string];
      return sealedWith === entropy ? secret : "-";
    }).join("\r\n") + "\r\n";
  };
  return { runs, run };
}

describe("WindowsSecretFolder", () => {
  // parity: P24-101
  it("keeps many secrets with one run of the script, none of them readable on disk or in the script", async () => {
    const { runs, run } = fakeWindows();
    const folder = new WindowsSecretFolder(SERVICE, { directory, run });
    const secrets = new Map([["a.password", SECRET], ["A.password", "other case"], ["../../up .token", "x".repeat(16_384)]]);
    await folder.write(secrets);
    expect(runs).toHaveLength(1);
    expect(new Map(await folder.read([...secrets.keys(), "none.token"]))).toEqual(secrets);
    expect(runs).toHaveLength(2);

    const files = readdirSync(directory);
    expect(files).toHaveLength(3);
    for (const file of files) {
      expect(file).toMatch(/^com\.jonghakseo\.picky\.test\.[0-9a-f]{40}\.dpapi$/);
      for (const secret of secrets.values()) expect(readFileSync(path.join(directory, file), "utf8")).not.toContain(Buffer.from(secret).toString("base64").slice(0, 12));
    }
    for (const { script } of runs) for (const secret of secrets.values()) expect(script).not.toContain(Buffer.from(secret).toString("base64").slice(0, 12));
  });

  // parity: P24-103
  it("tells which are there without a run, and removes every other one of its own service", async () => {
    const { runs, run } = fakeWindows();
    const folder = new WindowsSecretFolder(SERVICE, { directory, run });
    expect(await folder.held(["a"])).toEqual(new Set());
    expect(await folder.keepOnly([])).toBe(0);
    await folder.write(new Map([["a", "1"], ["b", "2"]]));
    writeFileSync(path.join(directory, "com.jonghakseo.picky.secrets.GROQ_STT_API_KEY.dpapi"), "another service");
    writeFileSync(path.join(directory, `${SERVICE}.0000.dpapi.1.ab.tmp`), "left by an interrupted write");
    expect(await folder.held(["a", "b", "c"])).toEqual(new Set(["a", "b"]));
    expect(await folder.keepOnly(["b", "c"])).toBe(2);
    expect(readdirSync(directory)).toHaveLength(2);
    expect(await folder.held(["a", "b"])).toEqual(new Set(["b"]));
    expect(runs).toHaveLength(1);
  });

  it("gives the others when one cannot be decrypted, and says which", async () => {
    const { run } = fakeWindows();
    const folder = new WindowsSecretFolder(SERVICE, { directory, run });
    await folder.write(new Map([["a", "1"]]));
    const [fileOfA] = readdirSync(directory);
    await folder.write(new Map([["b", "2"], ["c", "3"]]));
    const [first, second] = readdirSync(directory).filter((file) => file !== fileOfA);
    writeFileSync(path.join(directory, first!), "not base64 at all");
    renameSync(path.join(directory, fileOfA!), path.join(directory, second!));
    expect(new Map(await folder.read(["a", "b", "c"]))).toEqual(new Map([["b", undefined], ["c", undefined]]));
  });

  it("keeps the old secret when a write fails, and never repeats what Windows printed", async () => {
    const { run } = fakeWindows();
    await new WindowsSecretFolder(SERVICE, { directory, run }).write(new Map([["a", "kept"]]));
    for (const answer of ["Error near c2VjcmV0", "-", "", "YQ==\nYg=="]) {
      const failure = await new WindowsSecretFolder(SERVICE, { directory, run: async () => answer }).write(new Map([["a", "new"]])).then(() => "", (error: Error) => error.message);
      expect(failure, answer).toMatch(/write failed/);
      expect(failure).not.toContain("c2VjcmV0");
    }
    expect((await new WindowsSecretFolder(SERVICE, { directory, run }).read(["a"])).get("a")).toBe("kept");
  });

  it.runIf(process.platform === "win32")("round-trips through DPAPI, and refuses a file put in another's place", async () => {
    const folder = new WindowsSecretFolder(SERVICE, { directory });
    const secrets = new Map([["a", SECRET], ["b", "x".repeat(16_384)], ...Array.from({ length: 48 }, (_, index) => [`n${index}`, `secret ${index}`] as const)]);
    await folder.write(secrets);
    expect(new Map(await folder.read([...secrets.keys(), "none"]))).toEqual(secrets);
    await folder.keepOnly(["a", "b"]);
    const [one, other] = readdirSync(directory);
    writeFileSync(path.join(directory, one!), readFileSync(path.join(directory, other!)));
    const read = await folder.read(["a", "b"]);
    expect([...read.values()].filter((value) => value === undefined)).toHaveLength(1);
    expect(read.size).toBe(2);
  }, 60_000);
});

describe("openSecretFolder", () => {
  it("is there on Windows only: on macOS the app keeps the Vault's values", () => {
    expect(openSecretFolder(SERVICE, directory, "win32")).toBeInstanceOf(WindowsSecretFolder);
    expect(openSecretFolder(SERVICE, directory, "darwin")).toBeUndefined();
    expect(openSecretFolder(SERVICE, directory, "linux")).toBeUndefined();
  });
});
