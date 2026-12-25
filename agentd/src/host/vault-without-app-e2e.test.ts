/**
 * The Vault on a real Host (mock runtime) without the Mac app, which keeps the values through DPAPI itself. Windows only: on macOS a
 * Host keeps none, which the second test holds it to.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { Frame, Peer } from "./__tests__/real-host.js";
import { open, runCleanups, startHost, supportFolder } from "./__tests__/background-host.js";

afterEach(runCleanups);

const SECRET = "made-up-for-this-test";

async function client(supportDir: string, capabilities: string[]): Promise<Peer> {
  const host = await startHost(supportDir);
  const peer = await open(host, supportDir);
  await peer.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", ...capabilities], profile: "desktop" }, 60_000);
  return peer;
}

const token = { id: "api", name: "API", kind: "token", target: { hosts: [] } };

it.runIf(process.platform === "win32")("imports a file, takes items, and shows a value, with nothing readable left on the disk or in the log", async () => {
  const supportDir = await supportFolder();
  const peer = await client(supportDir, ["vault", "vaultImport", "vaultHostValues", "vaultReveal"]);
  const file = join(supportDir, "Passwords.csv");
  const importOnce = async (): Promise<Frame> => {
    const from = peer.frames.length;
    await peer.request({ type: "readVaultImportFile", path: file });
    const review = await peer.waitFor((frame) => frame.type === "vaultImportUpdated" && ["review", "unreadable"].includes((frame.state as Frame & { kind: string }).kind), from, 60_000);
    return review.state as Frame;
  };
  const rows = Array.from({ length: 60 }, (_, index) => `https://s${index}.example/,me,${SECRET}-${index}`);
  writeFileSync(file, `url,username,password\n${rows.join("\n")}\n`);
  expect(await importOnce()).toMatchObject({ review: { added: 60 } });
  await peer.request({ type: "startVaultImport", trashesFile: false });
  const done = await peer.waitFor((frame) => frame.type === "vaultImportUpdated" && (frame.state as { kind: string }).kind === "done", 0, 120_000);
  expect(done.state).toMatchObject({ outcome: { created: 60, updated: 0, failed: 0 } });
  // What was kept is what the file holds.
  expect(await importOnce()).toMatchObject({ review: { added: 0, unchanged: 60, updates: { count: 0 } } });

  expect(await peer.request({ type: "createVaultItemWithValue", item: token, value: SECRET })).toMatchObject({ item: { id: "api", enabled: true } });
  await peer.request({ type: "replaceVaultItemValue", itemId: "api", value: `${SECRET}-replaced` });
  expect(await peer.request({ type: "getVaultValuePresence" })).toMatchObject({ withoutValue: [], withoutOtp: [] });
  expect(await peer.request({ type: "revealVaultItemValue", itemId: "api", purpose: "show", isUserVerified: true })).toMatchObject({ type: "vaultItemValue", value: `${SECRET}-replaced` });

  writeFileSync(file, "");
  const readable = readdirSync(supportDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).filter((entry) => {
    try { return readFileSync(join(entry.parentPath, entry.name)).includes(SECRET); } catch { return false; }
  }).map(({ name }) => name);
  expect(readable).toEqual([]);
}, 300_000);

it.runIf(process.platform === "darwin")("keeps none on a Mac, where the app does", async () => {
  const supportDir = await supportFolder();
  const peer = await client(supportDir, ["vault", "vaultHostValues"]);
  expect(await peer.requestRaw({ type: "createVaultItemWithValue", item: token, value: SECRET })).toMatchObject({ type: "error", code: "vaultAppUnavailable" });
  expect(await peer.requestRaw({ type: "getVaultValuePresence" })).toMatchObject({ type: "error", code: "vaultHostValuesNotRegistered" });
  expect(peer.frames.filter(({ type }) => type === "vaultSnapshot").at(-1)).not.toHaveProperty("withoutValue");
}, 300_000);
