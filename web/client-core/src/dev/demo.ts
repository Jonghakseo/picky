/**
 * `pnpm --dir web/client-core run demo`: a mock Host on a free port with a temporary support folder, two Pickles, and
 * client-core on it. It never touches the user's Picky.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startDevHost } from "@src/gateway/dev/host-process";
import { connectInProcess } from "../bridge/in-process";
import { ClientCore } from "../client-core";
import { print, serve, stopOnSignal } from "./serve";

const supportDir = await mkdtemp(join(tmpdir(), "picky-client-core-demo-"));
const host = await startDevHost({
  packageRoot: fileURLToPath(new URL("../../../../agentd/", import.meta.url)),
  token: randomBytes(24).toString("base64url"),
  supportDir,
  hostPort: 0,
});

const seeder = new ClientCore({ supportDir, seedHostStores: true });
const page = connectInProcess(seeder);
const connected = new Promise<void>((resolve) => page.client.subscribe("connection", ({ sessions }) => { if (sessions === "complete") resolve(); }));
seeder.start();
await connected;
for (const text of ["Show me the first demo Pickle", "Second demo Pickle: check the dock order"]) {
  const created = await page.client.command("pickle.create", { cwd: supportDir, text });
  // The mock runtime never ends a turn by itself. A compaction does, and leaves a line in the conversation.
  if (created.ok) await page.client.command("session.send", { sessionId: created.value.sessionId, kind: "followUp", text: "/compact" });
  print(created.ok ? `created ${created.value.sessionId}` : `could not create a demo Pickle: ${created.error.message}`);
}
page.close();
await seeder.stop();

const stop = await serve({
  supportDir,
  seedHostStores: true,
  // Its own Host has no other client that could show a notice.
  presenter: { onUnacknowledged: ({ title }) => print(`finished, and no page took the notice: ${title}`) },
});
stopOnSignal(async () => {
  await stop();
  await host.stop();
  await rm(supportDir, { recursive: true, force: true });
});
