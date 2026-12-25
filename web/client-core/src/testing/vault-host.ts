/**
 * The Host's own session endpoint, Vault and value holder in this process, on a port and with a connection file, so that client-core
 * meets on any system what it meets on Windows. Stood in for: the system's secret store (memory), the daemon (it takes everything), the
 * network and the browser an agent uses.
 */
import { randomBytes } from "node:crypto";
import { copyFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeConnectionInfo } from "@src/connection-info-store";
import { HostServer } from "@src/host/server";
import { PickyDatabase } from "@src/host/picky-db";
import { SessionDirectory } from "@src/host/session-directory";
import { SessionEndpoint } from "@src/host/session-endpoint";
import { FakeNetwork, FakeTopology } from "@src/host/__tests__/session-testkit";
import type { VaultBrowserPort } from "@src/host/vault-browser";
import { VaultHostValues } from "@src/host/vault-host-values";
import { VaultService } from "@src/host/vault-service";
import { VaultStore } from "@src/host/vault-store";
import type { SecretFolder } from "@src/platform/windows-secret-folder";
import { PROTOCOL_VERSION } from "@src/protocol-base";

class MemoryFolder implements SecretFolder {
  readonly kept = new Map<string, string>();
  isBroken = false;
  private async answer<T>(work: () => T): Promise<T> {
    await Promise.resolve();
    if (this.isBroken) throw new Error("the store is broken");
    return work();
  }
  read(names: readonly string[]) { return this.answer(() => new Map(names.flatMap((name) => { const value = this.kept.get(name); return value === undefined ? [] : [[name, value] as const]; }))); }
  write(secrets: ReadonlyMap<string, string>) { return this.answer(() => { for (const [name, secret] of secrets) this.kept.set(name, secret); }); }
  held(names: readonly string[]) { return this.answer(() => new Set(names.filter((name) => this.kept.has(name)))); }
  keepOnly(names: readonly string[]) { return this.answer(() => [...this.kept.keys()].filter((name) => !names.includes(name) && this.kept.delete(name)).length); }
}

export interface VaultHost {
  supportDir: string;
  vault: VaultService;
  folder: MemoryFolder;
  /** What agents sent, by its `Authorization`, and what was typed into pages. */
  sent: string[];
  typed: string[];
  /** The commands that reached the daemon. */
  received: Array<{ type: string; [key: string]: unknown }>;
  logged: string[];
  stop(): Promise<void>;
}

export async function startVaultHost(): Promise<VaultHost> {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-vault-host-"));
  const [sent, typed, logged]: string[][] = [[], [], []];
  const received: VaultHost["received"] = [];
  const log = (event: string, fields?: object): void => void logged!.push(JSON.stringify({ event, fields }));
  const browser: VaultBrowserPort = {
    pageUrl: async () => "https://github.com/settings",
    fill: async (_page, _uid, value) => { typed!.push(value); },
    screenshot: async (_page, _uid, file) => copyFileSync(fileURLToPath(new URL("../../../../agentd/src/host/__tests__/otp-qr/setup.png", import.meta.url)), file),
    click: async () => undefined,
    pressEnter: async () => undefined,
  };
  const database = new PickyDatabase(":memory:");
  const vault = new VaultService({
    store: new VaultStore(database), log, browser, tmpDir: join(supportDir, "tmp"),
    fetch: async (_url, init) => { sent!.push(new Headers(init?.headers).get("authorization") ?? ""); return new Response("{}"); },
  });
  const folder = new MemoryFolder();
  vault.attachHostHolder(new VaultHostValues({ vault, folder, log }));
  const topology = new FakeTopology();
  const network = new FakeNetwork();
  const primary = network.addDaemon(1);
  topology.setPrimary(1);
  primary.onReceive = (connection, frame) => {
    received.push(frame as VaultHost["received"][number]);
    if (frame.type === "registerAppCapabilities") connection.emit({ type: "sessionProjectionBootstrapComplete", id: "e", protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), epoch: "daemon", bootstrapId: frame.id, sessionIds: [] });
    connection.emit({ type: "ack", id: "e", protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), commandId: frame.id });
  };
  const sessions = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("vault-host"), vault, log });
  const refused = async (): Promise<never> => { throw new Error("no daemons here"); };
  const token = randomBytes(24).toString("base64url");
  const server = new HostServer({ port: 0, token, sessions, supervisor: { spawnPickleDaemon: refused, releasePickleDaemon: refused, releaseAllPickleDaemons: refused, list: () => [] } as never });
  const port = await server.start();
  await writeConnectionInfo(supportDir, { protocolVersion: PROTOCOL_VERSION, url: `ws://127.0.0.1:${port}`, token, port, pid: process.pid, appSupportDir: supportDir, defaultCwd: supportDir, startedAt: new Date().toISOString() });
  return {
    supportDir, vault, folder, sent: sent!, typed: typed!, received, logged: logged!,
    async stop() {
      await server.stop();
      vault.stop();
      database.close();
      await rm(supportDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
