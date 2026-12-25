/**
 * The Statistics and Vault pages' commands on the real Host in mock runtime, in a temporary support folder. On Windows the Host keeps the
 * values itself; elsewhere a second desktop client does, as the Mac app would.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startDevHost, type DevHost } from "@src/gateway/dev/host-process";
import { connectInProcess, type InProcessPage } from "./bridge/in-process";
import { ClientCore } from "./client-core";
import { HostClient } from "./host/host-client";
import { run } from "./testing/core-page";
import { until } from "./testing/fake-host";

const WAIT = 60_000;
let supportDir: string;
let host: DevHost;
let core: ClientCore;
let page: InProcessPage;

beforeAll(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-hub-records-e2e-"));
  host = await startDevHost({ packageRoot: fileURLToPath(new URL("../../../agentd/", import.meta.url)), token: randomBytes(24).toString("base64url"), supportDir, hostPort: 0 });
  core = new ClientCore({ supportDir, seedHostStores: true, presenter: { onUnacknowledged: () => {} } });
  page = connectInProcess(core);
  for (const topic of ["connection", "vaultItems", "vaultImport"] as const) page.client.subscribe(topic, () => {});
  core.start();
  await until("the Host is ready", () => page.client.state("connection")?.sessions === "complete" && page.client.state("vaultItems")?.loaded === true, WAIT);
}, 150_000);

afterAll(async () => {
  await core?.stop();
  await host?.stop();
  await rm(supportDir, { recursive: true, force: true });
}, 30_000);

const items = () => page.client.state("vaultItems")!.items;
const imported = () => page.client.state("vaultImport")!;

/** Whether the Host keeps none: it does on Windows alone. */
const NEEDS_HOLDER = process.platform !== "win32";

/** Keeps values in memory. */
async function holdValues() {
  const values = new Map<string, string>();
  let isRegistered = false;
  const holder = new HostClient({
    supportDir,
    registration: () => ({ profile: "desktop", capabilities: ["sessionProjectionV2", "vaultValues"] }),
    handlers: {
      onStatus: (status) => { isRegistered = status === "connected"; },
      onRegistering: () => {},
      onFrame: ({ type, requestId, itemId, field, value }) => {
        const key = `${String(itemId)}.${String(field)}`;
        if (type === "vaultValueStoreRequested") {
          values.set(key, String(value));
          void holder.send({ type: "completeVaultValueStore", requestId });
        }
        if (type === "vaultValueRequested") {
          const kept = values.get(key);
          void holder.send({ type: "completeVaultValueRequest", requestId, ...(kept === undefined ? { errorCode: "vaultValueMissing" } : { value: kept }) });
        }
      },
    },
  });
  holder.start();
  await until("the values have a holder", () => isRegistered, WAIT);
  return { values, stop: () => holder.stop() };
}

// parity: P23-199, P11-304
it("reads the statistics, and keeps the consent on the Host", async () => {
  expect(await run(page, "statistics.read", {})).toMatchObject({ records: [], classificationEnabled: false });
  expect(await run(page, "statistics.configure", { classificationEnabled: true })).toMatchObject({ classificationEnabled: true });
  expect(await run(page, "statistics.reset", {})).toMatchObject({ pendingClassificationCount: 0 });
  expect(await run(page, "statistics.read", {})).toMatchObject({ classificationEnabled: true });
  // The mock runtime signs in nowhere.
  expect(await run(page, "main.models", {})).toEqual({ models: [] });
  expect(await page.client.command("usage.limits", {})).toMatchObject({ ok: false, error: { code: "limitsFailed" } });
}, 120_000);

// parity: P25-001, P25-032
it("changes the Vault, and imports logins, with whoever keeps the values", async () => {
  const token = { kind: "token" as const, name: "Deploy", target: { hosts: ["api.example.com"], header: "Authorization", prefix: "Bearer " } };
  if (NEEDS_HOLDER) {
    expect(await page.client.command("vaultItems.create", { item: token, value: "t0ken" })).toMatchObject({ ok: false, error: { code: "vaultAppUnavailable" } });
    expect(items()).toEqual([]);
  }
  const holder = NEEDS_HOLDER ? await holdValues() : undefined;
  try {
    const { id } = await run(page, "vaultItems.create", { item: token, value: " t0ken\n" });
    expect(items()).toMatchObject([{ id, name: "Deploy", enabled: true }]);
    if (holder) expect(holder.values).toEqual(new Map([[`${id}.token`, "t0ken"]]));
    expect(await page.client.command("vaultItems.create", { item: token, value: "other" })).toMatchObject({ ok: false, error: { code: "vaultNameTaken" } });
    if (!holder) {
      await run(page, "vaultItems.replaceValue", { itemId: id, value: "t0ken-2" });
      await run(page, "vaultItems.checkValues", {});
      expect(page.client.state("vaultItems")).toMatchObject({ withoutValue: [], withoutOtp: [] });
    }
    await run(page, "vaultItems.update", { itemId: id, patch: { approval: "direct", note: "for releases" } });
    expect(items()).toMatchObject([{ approval: "direct", note: "for releases" }]);
    expect(await run(page, "vaultItems.uses", { itemId: id })).toEqual({ uses: [] });

    const file = join(supportDir, "logins.csv");
    await writeFile(file, "name,url,username,password\nShop,https://shop.example.com,me,secret-1\nMail,https://mail.example.com,me,secret-2\n");
    await run(page, "vaultImport.read", { path: file });
    await until("the file was read", () => imported().kind === "review", WAIT);
    expect(imported()).toMatchObject({ review: { fileName: "logins.csv", read: 2, added: 2 } });
    await run(page, "vaultImport.start", { settings: { subject: "main", approval: "ask" }, trashesFile: false });
    await until("the logins are in", () => imported().kind === "done", WAIT);
    expect(imported()).toMatchObject({ outcome: { created: 2, updated: 0, failed: 0 } });
    const logins = items().filter(({ kind }) => kind === "login");
    expect(logins).toMatchObject([{ enabled: false, subject: "main", approval: "ask", source: { kind: "file" } }, { enabled: false }]);
    expect(await run(page, "vaultItems.updateMany", { itemIds: [logins[0]!.id, "gone"], patch: { enabled: true } })).toEqual({ done: 1, failed: 0 });
    expect(await run(page, "vaultItems.removeDisabled", { source: { kind: "file" } })).toEqual({ done: 1, failed: 0 });
    await run(page, "vaultItems.remove", { itemId: id });
    expect(items().map((item) => item.id)).toEqual([logins[0]!.id]);
    expect(page.received.join("")).not.toMatch(/t0ken|secret-[12]/);
  } finally {
    holder?.stop();
  }
}, 120_000);
