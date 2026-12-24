/** What the scripted Host only plays along with: a real Host lets an archived Pickle's process go, and a restore brings it back. */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { startDevHost } from "@src/gateway/dev/host-process";
import { RegistryStore, registryEntries, registryPath } from "@src/host/registry";
import { isPidAlive } from "@src/platform/process-control";
import { connectInProcess } from "../bridge/in-process";
import { ClientCore } from "../client-core";
import { run, state } from "../testing/core-page";
import { until } from "../testing/fake-host";
import { FakeShell } from "../testing/fake-shell";

const WAIT = 60_000;

// parity: P22-020, P22-022, P22-078, P22-085, P22-092, P21-092, P21-130, P21-174, P21-179, P23-187, P23-188
it.each([{ name: "with background work tracked", tracking: "1" }, { name: "without", tracking: "0" }])("ends the processes of a group archived as a whole, $name", async ({ tracking }) => {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-desktop-e2e-"));
  const host = await startDevHost({
    packageRoot: fileURLToPath(new URL("../../../../agentd/", import.meta.url)),
    token: randomBytes(24).toString("base64url"),
    supportDir,
    hostPort: 0,
    env: { PICKY_AGENTD_MOCK_ASYNC_TRACKING: tracking, PICKY_AGENTD_MOCK_PI_SESSION_FILES: "1", PICKY_AGENTD_MOCK_RESUME: "1", PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1" },
  });
  const log: string[] = [];
  const core = new ClientCore({ supportDir, seedHostStores: true, shell: new FakeShell(), presenter: { onUnacknowledged: () => {} }, timing: { archiveUndoMs: 300 }, log: (event, fields) => void log.push(`${event} ${JSON.stringify(fields ?? {})}`) });
  const page = connectInProcess(core);
  for (const topic of ["connection", "dock"] as const) page.client.subscribe(topic, () => {});
  const childPid = (sessionId: string) => registryEntries(new RegistryStore(registryPath(supportDir)).read()!).flatMap((entry) => (entry.role === "child" && entry.sessionId === sessionId ? [entry.pid] : []))[0];
  try {
    core.start();
    await until("the Host is ready", () => page.client.state("dock")?.canEdit === true && page.client.state("connection")?.sessions === "complete", WAIT);
    const ids: string[] = [];
    for (const text of ["one", "two"]) ids.push((await run(page, "pickle.create", { cwd: supportDir, text })).sessionId);
    await until("both have answered", () => ids.every((id) => state(page, "dock").rows[id]?.status === "completed"), WAIT);
    const pids = ids.map((id) => childPid(id)!);
    expect(pids.every(isPidAlive)).toBe(true);
    await run(page, "dock.createGroup", { groupId: "g", memberIds: ids });
    await run(page, "dock.archiveGroup", { groupId: "g" });
    await until("the group is gone", () => state(page, "dock").entries.length === 0 && state(page, "dock").archived.count === 2, WAIT);
    await until("their processes are gone", () => !pids.some(isPidAlive), 20_000).catch((error: unknown) => { throw new Error(`${String(error)}\n${log.join("\n")}`); });
    await run(page, "session.restore", { sessionId: ids[0]! });
    await until("it is back, with a process of its own", () => state(page, "dock").rows[ids[0]!] !== undefined && isPidAlive(childPid(ids[0]!) ?? 2 ** 30), WAIT);
  } finally {
    await core.stop();
    await host.stop();
    await rm(supportDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}, 240_000);
