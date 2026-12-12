/**
 * The gateway learns the entrance from the user's own setting, so a switch in the app reaches a running gateway, and a
 * missing or damaged settings file never makes it guess.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INGRESS_REFRESH_MS, IngressReader } from "./ingress.js";
import { readRemoteEntrance } from "../host/remote-access/settings.js";

let supportDir: string;
let clock: number;

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-ingress-"));
  await mkdir(join(supportDir, "Settings"), { recursive: true });
  clock = 1_000_000;
});

afterEach(async () => {
  await rm(supportDir, { recursive: true, force: true });
});

const settings = (text: string) => writeFile(join(supportDir, "Settings", "settings.json"), text);
const reader = () => new IngressReader(() => readRemoteEntrance(supportDir), () => clock);

describe("the entrance the gateway reads", () => {
  it("is unknown without a settings file or an entrance in it", async () => {
    expect(reader().current()).toBeUndefined();
    await settings(JSON.stringify({ remoteAccess: { enabled: true } }));
    expect(reader().current()).toBeUndefined();
  });

  it("follows a switch in the app within the refresh interval", async () => {
    await settings(JSON.stringify({ remoteAccess: { enabled: true, entrance: "tailscale" } }));
    const ingress = reader();
    expect(ingress.current()).toBe("tailscale");
    await settings(JSON.stringify({ remoteAccess: { enabled: true, entrance: "cloudflare" } }));
    clock += INGRESS_REFRESH_MS;
    expect(ingress.current()).toBe("cloudflare");
  });

  it("keeps the last entrance while the file cannot be parsed", async () => {
    await settings(JSON.stringify({ remoteAccess: { entrance: "tailscale" } }));
    const ingress = reader();
    expect(ingress.current()).toBe("tailscale");
    await settings("{ half-written");
    clock += INGRESS_REFRESH_MS;
    expect(ingress.current()).toBe("tailscale");
  });
});
