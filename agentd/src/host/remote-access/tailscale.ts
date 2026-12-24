/**
 * Tailscale for the Host: what its command line says, and the one Serve entry Picky may turn off by itself. A port of the parser, the
 * service, and the ownership receipt in `Picky/Remote/PickyRemoteTailscale.swift`; `scripts/remote-access-fixture` records the Swift
 * parser's answers.
 *
 * `tailscale serve` runs only when the user presses a button. Picky undoes a Serve by itself only when the receipt says Picky made it out
 * of an empty configuration and the configuration is still exactly that.
 */
import { mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeFileAtomicSync } from "../../platform/atomic-file.js";
import { execFile } from "../../platform/spawn.js";
import { locateTailscale, tailscaleAppCommand, tailscaleEnvironment } from "../../platform/tailscale.js";

export interface ServeReceipt {
  hostname: string;
  port: number;
}

export interface TailscaleStatus {
  /** The MagicDNS name without its trailing dot. */
  magicDnsName?: string;
  /** Signed in and connected; every other state means the user has to open Tailscale first. */
  isConnected: boolean;
  isServing: boolean;
  /** The Serve configuration was really read: only then does a missing `gatewayProxy` say that it changed. */
  canVerifyServe: boolean;
  /** The configuration is exactly the one Picky's own command writes. */
  gatewayProxy?: ServeReceipt;
}

/** `noOutput`: it failed without a word. The client puts words to a code; `message` is the program's own. */
export type TailscaleFailure = { code: "notInstalled" | "noOutput" } | { code: "commandFailed"; message: string };

export class TailscaleError extends Error {
  constructor(readonly failure: TailscaleFailure) {
    super(failure.code === "commandFailed" ? failure.message : failure.code);
  }
}

type Json = Record<string, unknown>;

function jsonObject(text: string): Json | undefined {
  const value = jsonValue(text);
  return isObject(value) ? value : undefined;
}
function jsonValue(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a status was printed at all: the macOS app's executable exits 0 with plain text when it falls back to its window. */
export const isStatusJson = (text: string): boolean => typeof jsonObject(text)?.BackendState === "string";
export const isConnectedStatus = (text: string): boolean => jsonObject(text)?.BackendState === "Running";

export function magicDnsNameIn(text: string): string | undefined {
  const self = jsonObject(text)?.Self;
  if (!isObject(self) || typeof self.DNSName !== "string") return undefined;
  return self.DNSName.trim().replace(/\.+$/, "") || undefined;
}

/** Whether anything is served, and the port of the first proxy. */
export function serveStateIn(text: string): { isServing: boolean; port?: number } {
  const web = jsonObject(text)?.Web;
  for (const host of isObject(web) ? Object.values(web) : []) {
    const handlers = isObject(host) ? host.Handlers : undefined;
    for (const handler of isObject(handlers) ? Object.values(handlers) : []) {
      if (!isObject(handler) || typeof handler.Proxy !== "string") continue;
      const port = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(?:\[[^\]]*\]|[^:/?#]*):(\d+)(?:[/?#]|$)/i.exec(handler.Proxy)?.[1];
      return { isServing: true, ...(port === undefined ? {} : { port: Number(port) }) };
    }
  }
  return { isServing: false };
}

/** The whole configuration is compared: another handler, an unknown key, or an equivalent address is not what Picky's command wrote. */
export function matchingReceipt(text: string, hostname: string | undefined, port: number | undefined): ServeReceipt | undefined {
  if (hostname === undefined || port === undefined || port < 1 || port > 65_535) return undefined;
  const expected = {
    TCP: { 443: { HTTPS: true } },
    Web: { [`${hostname}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } },
  };
  return isDeepStrictEqual(jsonValue(text), expected) ? { hostname, port } : undefined;
}

/** The first lines plus every line with a link: the link that turns certificates on is what the user has to act on. */
export function readableFailure(stdout: string, stderr: string): TailscaleFailure {
  const lines = `${stderr}\n${stdout}`.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length === 0) return { code: "noOutput" };
  const kept = lines.slice(0, 6);
  for (const line of lines) if (line.includes("https://") && !kept.includes(line)) kept.push(line);
  return { code: "commandFailed", message: kept.join("\n") };
}

export interface TailscaleRunner {
  isInstalled(): boolean;
  canOpenApp(): boolean;
  openApp(): void;
  /** Resolves with what the program printed; rejects with a `TailscaleError`. */
  run(args: string[]): Promise<{ stdout: string; stderr: string }>;
}

/**
 * The longest one command may take. The Mac app waits forever; here `serve`, which waits for the user to turn certificates on in a browser,
 * ends with the link it printed instead of leaving the button busy.
 */
const COMMAND_TIMEOUT_MS = 60_000;

export function systemTailscale(env: NodeJS.ProcessEnv = process.env): TailscaleRunner {
  return {
    isInstalled: () => locateTailscale({ env }) !== undefined,
    canOpenApp: () => tailscaleAppCommand({ env }) !== undefined,
    openApp: () => {
      const app = tailscaleAppCommand({ env });
      if (app) execFile(app.command, app.args, { env: tailscaleEnvironment(env) }, () => undefined);
    },
    run: (args) => new Promise((resolve, reject) => {
      const program = locateTailscale({ env });
      if (program === undefined) return reject(new TailscaleError({ code: "notInstalled" }));
      execFile(program, args, { env: tailscaleEnvironment(env), encoding: "utf8", timeout: COMMAND_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, stderr });
        reject(new TailscaleError(typeof error.code === "string" ? { code: "notInstalled" } : readableFailure(stdout, stderr)));
      });
    }),
  };
}

export async function tailscaleStatus(runner: TailscaleRunner): Promise<TailscaleStatus> {
  const { stdout, stderr } = await runner.run(["status", "--json"]);
  // What the program printed, instead of calling Tailscale off.
  if (!isStatusJson(stdout)) throw new TailscaleError(readableFailure(stdout, stderr));
  const magicDnsName = magicDnsNameIn(stdout);
  const isConnected = isConnectedStatus(stdout);
  const serve = await runner.run(["serve", "status", "--json"]).then((output) => output.stdout, () => undefined);
  const { isServing, port } = serve === undefined ? { isServing: false } : serveStateIn(serve);
  const configuration = serve === undefined ? undefined : jsonValue(serve);
  const gatewayProxy = serve === undefined ? undefined : matchingReceipt(serve, magicDnsName, port);
  return {
    isConnected,
    isServing,
    canVerifyServe: isConnected && magicDnsName !== undefined && (configuration === null || isObject(configuration)),
    ...(magicDnsName === undefined ? {} : { magicDnsName }),
    ...(gatewayProxy ? { gatewayProxy } : {}),
  };
}

export async function serveIsEmpty(runner: TailscaleRunner): Promise<boolean> {
  const value = jsonValue((await runner.run(["serve", "status", "--json"])).stdout);
  return value === null || (isObject(value) && Object.keys(value).length === 0);
}
export const startServe = (runner: TailscaleRunner, port: number): Promise<unknown> => runner.run(["serve", "--bg", "--https=443", `http://127.0.0.1:${port}`]);
export const stopServe = (runner: TailscaleRunner): Promise<unknown> => runner.run(["serve", "--https=443", "off"]);

/** `Remote/tailscale-serve-owner.json`, the file the Mac app writes too. */
export class ServeOwnership {
  private readonly file: string;

  constructor(private readonly directory: string) {
    this.file = join(directory, "tailscale-serve-owner.json");
  }

  get receipt(): ServeReceipt | undefined {
    try {
      const value = JSON.parse(readFileSync(this.file, "utf8")) as Partial<ServeReceipt> | null;
      return typeof value?.hostname === "string" && Number.isInteger(value.port) ? { hostname: value.hostname, port: value.port as number } : undefined;
    } catch {
      return undefined;
    }
  }

  record(receipt: ServeReceipt): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeFileAtomicSync(this.file, JSON.stringify(receipt), { temporaryPath: `${this.file}.tmp`, mode: 0o600 });
  }

  /** False when there was no receipt to take, or it could not be taken: then nothing may be turned off on its word. */
  forget(): boolean {
    try {
      unlinkSync(this.file);
      return true;
    } catch {
      return false;
    }
  }
}
