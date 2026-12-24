/**
 * client-core on the real Host in mock runtime (`agentd/src/gateway/dev/host-process.ts`): a random port, a temporary support
 * folder, and real child daemons. What only a real Host can prove: the registration it accepts, Pickles it creates, its
 * layout, and a restart that changes port, token, and run.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startDevHost, type DevHost } from "@src/gateway/dev/host-process";
import { connectInProcess, type InProcessPage } from "./bridge/in-process";
import { ClientCore } from "./client-core";
import type { CommandArgs, CommandName, CommandValue, SessionView } from "./page/protocol";
import { until } from "./testing/fake-host";

const WAIT = 60_000;
let supportDir: string;
let host: DevHost;
let core: ClientCore;
let page: InProcessPage;

const startHost = () => startDevHost({
  packageRoot: fileURLToPath(new URL("../../../agentd/", import.meta.url)),
  token: randomBytes(24).toString("base64url"),
  supportDir,
  hostPort: 0,
});

beforeAll(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-client-core-e2e-"));
  host = await startHost();
  core = new ClientCore({ supportDir, seedHostStores: true, presenter: { onUnacknowledged: () => {} } });
  page = connectInProcess(core);
  for (const topic of ["connection", "dock", "main", "settings", "ui"] as const) page.client.subscribe(topic, () => {});
  core.start();
}, 150_000);

afterAll(async () => {
  await core?.stop();
  await host?.stop();
  await rm(supportDir, { recursive: true, force: true });
}, 30_000);

const dock = () => page.client.state("dock")!;
const ready = () => page.client.state("connection")?.status === "connected" && page.client.state("connection")?.sessions === "complete";

async function run<N extends CommandName>(name: N, args: CommandArgs<N>): Promise<CommandValue<N>> {
  const outcome = await page.client.command(name, args);
  if (!outcome.ok) throw new Error(`${name}: ${outcome.error.code} ${outcome.error.message}`);
  return outcome.value;
}

function view(sessionId: string): SessionView | undefined {
  const state = page.client.state(`session/${sessionId}`);
  return state?.availability === "ready" ? state.session : undefined;
}

// parity: P22-012, P22-017, P22-031, P22-045, P23-001
it("creates, talks to, arranges, archives, and deletes Pickles, and keeps them through a Host restart", async () => {
  await until("the Host is ready", ready, WAIT);
  await until("the Host took the empty layout and folder list", () => dock().canEdit && dock().canEditFolders, WAIT);
  await until("settings and the main transcript arrived", () => page.client.state("settings")?.core !== null && page.client.state("main")?.loaded === true, WAIT);

  const first = await run("pickle.create", { cwd: supportDir, text: "Hello from a page" });
  expect(first.firstMessage).toBe("sent");
  const second = await run("pickle.create", { cwd: supportDir });
  expect(second.firstMessage).toBe("none");
  await until("both are in the dock", () => dock().rows[first.sessionId] !== undefined && dock().rows[second.sessionId] !== undefined, WAIT);
  await until("the folder is listed", () => dock().folders.recent.length === 1, WAIT);

  page.client.subscribe(`session/${first.sessionId}`, () => {});
  // The mock runtime answers nothing: it holds the message, and a compaction ends its turn and writes the conversation.
  await until("the message is held", () => view(first.sessionId)?.queue?.followUps.items[0]?.displayText === "Hello from a page", WAIT);
  await run("session.send", { sessionId: first.sessionId, kind: "followUp", text: "/compact" });
  await until("the turn ended with news", () => dock().rows[first.sessionId]?.status === "completed" && dock().rows[first.sessionId]?.unread === true, WAIT);
  const conversation = view(first.sessionId)!.messages!.items;
  expect(conversation.length).toBeGreaterThan(0);
  await run("session.markRead", { sessionId: first.sessionId });
  await until("the daemon cleared the mark", () => view(first.sessionId)?.unread === false, WAIT);

  await run("dock.createGroup", { groupId: "group-1", name: "Work", memberIds: [first.sessionId] });
  await run("dock.moveSession", { sessionId: second.sessionId, placement: { kind: "before", anchorId: "group-1" } });
  expect(dock().entries).toEqual([
    { kind: "session", id: second.sessionId },
    { kind: "group", group: expect.objectContaining({ id: "group-1", name: "Work", memberIds: [first.sessionId] }) as never },
  ]);

  const status = await core.hostControl.status();
  expect(status.runId).toBe(page.client.state("connection")?.host?.runId);
  await expect(core.hostControl.stop("another-run")).rejects.toMatchObject({ code: "hostRunMismatch" });

  await host.stop();
  await until("the loss is reported", () => !ready(), WAIT);
  expect(Object.keys(dock().rows).sort()).toEqual([first.sessionId, second.sessionId].sort());
  host = await startHost();
  core.reconnectHost();
  await until("the new Host is ready", ready, WAIT);
  expect(page.client.state("connection")?.host?.runId).not.toBe(status.runId);
  expect(dock().entries.map((entry) => entry.kind)).toEqual(["session", "group"]);
  expect(view(first.sessionId)?.messages?.items.map(({ id }) => id)).toEqual(expect.arrayContaining(conversation.map(({ id }) => id)));
  expect(dock().rows[first.sessionId]?.unread).toBe(false);

  await run("session.archive", { sessionId: second.sessionId });
  await until("it left the dock", () => dock().rows[second.sessionId] === undefined && dock().archived.count === 1, WAIT);
  expect((await run("archive.list", {})).rows).toMatchObject([{ id: second.sessionId }]);
  await run("session.delete", { sessionId: second.sessionId });
  expect(dock().archived.count).toBe(0);
}, 240_000);
