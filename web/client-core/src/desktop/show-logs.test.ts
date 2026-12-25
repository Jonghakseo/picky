import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fakeHost, run, startCore } from "../testing/core-page";
import { FakeShell } from "../testing/fake-shell";

// parity: P19-020, P19-021
it("shows the service's error log in the file manager, the folder while there is none, and opens the report's dialog, also without a Host", async () => {
  const host = await fakeHost();
  await host.unpublish();
  const shell = new FakeShell();
  const page = startCore(host, { shell });
  const logs = join(host.supportDir, "Logs");
  await run(page, "host.showLogs", {});
  await mkdir(logs, { recursive: true });
  await writeFile(join(logs, "agentd.stderr.log"), "boom");
  await run(page, "host.showLogs", {});
  await run(page, "shell.openWindow", { window: { kind: "hub", dialog: "feedback" } });
  expect(shell.calls).toEqual([["openFile", logs], ["revealFile", join(logs, "agentd.stderr.log")], ["openWindow", { kind: "hub", dialog: "feedback" }]]);
  expect(await startCore(host).client.command("host.showLogs", {})).toMatchObject({ ok: false, error: { code: "noShell" } });
});
