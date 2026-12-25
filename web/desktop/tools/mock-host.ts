/** The mock Host of the gateway's tests on a free port and a temporary support folder. Its turns end by themselves, with an answer. */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startDevHost } from "@src/gateway/dev/host-process";
import { connectInProcess } from "../../client-core/src/bridge/in-process";
import { ClientCore } from "../../client-core/src/client-core";
import type { CommandArgs, CommandName, CommandValue } from "../../client-core/src/page/protocol";

export interface MockHost {
  supportDir: string;
  stop: () => Promise<void>;
  /** Ends the Host and leaves its folder; `resume` starts another one there. */
  pause: () => Promise<void>;
  resume: () => Promise<void>;
}

/** `ownsSettings`: it keeps `settings.json` itself, as on a system without the Mac app. `isNewUser`: first-run setup is still to come. */
export async function startMockHost({ ownsSettings = false, isNewUser = false } = {}): Promise<MockHost> {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-desktop-host-"));
  if (ownsSettings && !isNewUser) {
    await mkdir(join(supportDir, "Settings"));
    await writeFile(join(supportDir, "Settings", "settings.json"), JSON.stringify({ mainAgentNameSetupCompleted: false, onboardingProgress: { practiceStarted: false, completion: "skipped" } }));
  }
  const start = () => startDevHost({
    packageRoot: fileURLToPath(new URL("../../../agentd/", import.meta.url)),
    token: randomBytes(24).toString("base64url"),
    supportDir,
    hostPort: 0,
    env: { PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1", PICKY_AGENTD_MOCK_PI_SESSION_FILES: "1", ...(ownsSettings ? { PICKY_HOST_APP_SETTINGS: "host" } : {}) },
  });
  let host = await start();
  return {
    supportDir, pause: () => host.stop(), resume: async () => { host = await start(); },
    stop: async () => { await host.stop(); await rm(supportDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); },
  };
}

/** Commands from this process, over the same page protocol. */
export async function coreClient(core: ClientCore) {
  const page = connectInProcess(core);
  await new Promise<void>((resolve) => page.client.subscribe("connection", ({ sessions }) => { if (sessions === "complete") resolve(); }));
  return {
    page,
    async run<N extends CommandName>(name: N, args: CommandArgs<N>): Promise<CommandValue<N>> {
      const outcome = await page.client.command(name, args);
      if (!outcome.ok) throw new Error(`${name}: ${outcome.error.code} ${outcome.error.message}`);
      return outcome.value;
    },
  };
}
