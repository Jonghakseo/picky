/**
 * `pnpm --dir agentd run dev:remote` from a shell inside a Pickle, or any shell under a background Host: that shell carries the
 * running Picky's variables (`PICKY_HOST_LIFETIME=background`, its support folder, token, and CLI caller context). The dev Host
 * must still come up on its own throwaway folder, and leave the user's Picky folder alone.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startDevHost, type DevHost } from "./dev/host-process.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const runningPicky = ["PICKY_HOST_LIFETIME", "PICKY_BACKGROUND_HOST", "PICKY_APP_SUPPORT_DIR", "PICKY_AGENTD_TOKEN", "PICKY_AGENTD_PORT", "PICKY_CLI_CONTEXT"] as const;

let host: DevHost | undefined;
const folders: string[] = [];

afterEach(async () => {
  await host?.stop();
  host = undefined;
  for (const name of runningPicky) Reflect.deleteProperty(process.env, name);
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

describe("the dev Host", () => {
  it("starts from a shell that carries a background Host's variables, without touching that Picky's folder", async () => {
    const usersPicky = await mkdtemp(join(tmpdir(), "picky-dev-host-users-"));
    const supportDir = await mkdtemp(join(tmpdir(), "picky-dev-host-support-"));
    folders.push(usersPicky, supportDir);
    Object.assign(process.env, {
      PICKY_HOST_LIFETIME: "background",
      PICKY_BACKGROUND_HOST: "1",
      PICKY_APP_SUPPORT_DIR: usersPicky,
      PICKY_AGENTD_TOKEN: "the-running-picky-token",
      PICKY_AGENTD_PORT: "17631",
      PICKY_CLI_CONTEXT: JSON.stringify({ bindingId: "b", sessionId: "s", piSessionId: "p", generation: 1 }),
    });

    host = await startDevHost({ packageRoot, token: randomBytes(24).toString("base64url"), supportDir, hostPort: 0, cwd: supportDir });

    expect(host.hostPort).not.toBe(17631);
    expect(host.primaryPort).toBeGreaterThan(0);
    expect(await readdir(usersPicky)).toEqual([]);
  }, 150_000);
});
