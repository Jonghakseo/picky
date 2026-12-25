import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { InMemorySecretStore } from "../../platform/keychain.js";
import { WindowsSecretStore, type SecretScriptRunner } from "../../platform/windows-secret-store.js";
import { rememberSecrets } from "./remembered-secrets.js";

let directory: string;
let runs: number;
/** What Windows waits for before it answers. */
let gate: Promise<void> | undefined;
const run: SecretScriptRunner = async (_script, input) => { runs += 1; await gate; return input; };
const fileOf = (account: string): WindowsSecretStore => new WindowsSecretStore({ service: "test", account }, { directory, run });

beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), "picky-remembered-")); runs = 0; gate = undefined; });
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it("asks Windows for a key once, and again only after it was written, deleted, or changed by somebody else", async () => {
  const open = rememberSecrets(fileOf);
  await fileOf("KEY").write("one");
  const read = async (): Promise<[string | undefined, number]> => { runs = 0; const secret = await open("KEY").read(); return [secret, runs]; };
  expect(await read()).toEqual(["one", 1]);
  expect(await read()).toEqual(["one", 0]);

  // Another program, or another store of this process, replaced the file.
  await fileOf("KEY").write("two");
  expect(await read()).toEqual(["two", 1]);
  expect(await read()).toEqual(["two", 0]);

  await open("KEY").write("three");
  expect(await read()).toEqual(["three", 1]);
  await open("KEY").delete();
  expect(await read()).toEqual([undefined, 0]);
  expect(await open("OTHER").read()).toBeUndefined();
});

it("does not remember what was read while the key changed", async () => {
  const open = rememberSecrets(fileOf);
  await fileOf("KEY").write("old");
  let answer!: () => void;
  gate = new Promise((resolve) => { answer = resolve; });
  runs = 0;
  const early = open("KEY").read();
  while (runs === 0) await new Promise((resolve) => setImmediate(resolve));
  gate = undefined;
  await fileOf("KEY").write("new");
  answer();
  expect(await early).toBe("old");
  expect(await open("KEY").read()).toBe("new");
});

it("reads a store that cannot tell of changes every time", async () => {
  const store = new InMemorySecretStore("one");
  const open = rememberSecrets(() => store);
  expect(await open("KEY").read()).toBe("one");
  await store.write("two");
  expect(await open("KEY").read()).toBe("two");
});
