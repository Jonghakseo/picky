/**
 * The pure parts of remote access against the answers of the Mac app's own code (`contracts/remote-access/swift-answers.json`, recorded by
 * `scripts/remote-access-fixture/run.sh`).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { tailscaleCandidatePaths } from "../../platform/tailscale.js";
import { ActivityReader, parseActivityLine, type ActivityCursor } from "./activity-log.js";
import { quickTunnelUrlIn, registersTunnelConnection, reportsTunnelGone, tunnelErrorMessage } from "./quick-tunnel-log.js";
import { classifyResponse } from "./reachability.js";
import { normalizedPublicUrl } from "./settings.js";
import { isConnectedStatus, isStatusJson, magicDnsNameIn, matchingReceipt, readableFailure, serveStateIn } from "./tailscale.js";
import { isPlausibleBotToken, readConnectionCode, telegramAppUrl } from "./telegram-text.js";

interface PageCase { folder: number; chunkBytes: number; maxScanBytes: number; limit: number; deviceId: string | null }
interface Cases {
  reachability: { status: number; header: number; body: number }[];
  serve: { text: string; hostname: string | null }[];
  failures: { stdout: string; stderr: string }[];
  pages: PageCase[];
  status: string[]; tokens: string[]; codes: string[]; links: string[]; lines: string[]; addresses: string[]; log: string[]; homes: string[];
}
const fixture = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../contracts/remote-access/swift-answers.json");
const { cases, answers } = JSON.parse(readFileSync(fixture, "utf8")) as { cases: Cases & { nonce: string; headers: Record<string, string>[]; bodies: string[]; folders: Record<string, string>[] }; answers: Record<keyof Cases, unknown[]> };

/** Every case that is answered otherwise, so that a failure names them all. */
function differences<Key extends keyof Cases>(key: Key, answer: (input: Cases[Key][number]) => unknown): unknown[] {
  const inputs: Cases[Key][number][] = cases[key];
  expect(inputs.length).toBeGreaterThan(0);
  expect(answers[key]).toHaveLength(inputs.length);
  return inputs.flatMap((input, index) => {
    const [ours, swift] = [answer(input), answers[key][index]];
    return JSON.stringify(ours) === JSON.stringify(sorted(swift, ours)) ? [] : [{ input, ours, swift }];
  });
}
/** Swift's keys in the order of ours. */
const sorted = (value: unknown, like: unknown): unknown => (value && like && typeof value === "object" && typeof like === "object" && !Array.isArray(value) ? Object.fromEntries(Object.keys({ ...like, ...value }).map((key) => [key, (value as Record<string, unknown>)[key]])) : value);

const scratch = mkdtempSync(join(tmpdir(), "picky-remote-swift-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("the Mac app's answers", () => {
  // parity: P24-058
  it("reads what a temporary address answered", () => {
    expect(differences("reachability", ({ status, header, body }) => {
      const result = classifyResponse({ status, headers: cases.headers[header]!, body: cases.bodies[body]! }, cases.nonce);
      return result.kind === "notPicky" ? `notPicky ${result.status}` : result.kind;
    })).toEqual([]);
  });

  it("reads Tailscale's status", () => {
    expect(differences("status", (text) => ({ isStatus: isStatusJson(text), isConnected: isConnectedStatus(text), name: magicDnsNameIn(text) ?? null }))).toEqual([]);
  });

  it("calls a Serve entry Picky's own only when it is exactly the one Picky makes", () => {
    expect(answers.serve.some((answer) => (answer as { isOwn: boolean }).isOwn)).toBe(true);
    expect(differences("serve", ({ text, hostname }) => {
      const { isServing, port } = serveStateIn(text);
      return { isServing, port: port ?? null, isOwn: matchingReceipt(text, hostname ?? undefined, port) !== undefined };
    })).toEqual([]);
  });

  it("keeps the first lines and every link of a failed command", () => {
    expect(differences("failures", ({ stdout, stderr }) => {
      const failure = readableFailure(stdout, stderr);
      return failure.code === "commandFailed" ? failure.message : "settings.remote.tailscale.error.generic";
    })).toEqual([]);
  });

  it("tells a bot token, a connection code, and an owner link", () => {
    expect(differences("tokens", isPlausibleBotToken)).toEqual([]);
    expect(differences("codes", readConnectionCode)).toEqual([]);
    expect(differences("links", (link) => telegramAppUrl(link) ?? null)).toEqual([]);
  });

  it("reads the lines of the audit log", () => {
    expect(differences("lines", (line) => {
      const entry = parseActivityLine(line, "0:0");
      return entry ? { at: entry.at, action: entry.action } : null;
    })).toEqual([]);
  });

  // parity: P24-086, P24-087
  it("turns the same pages of the log, wherever a chunk or the read limit cuts", async () => {
    const wrong: unknown[] = [];
    for (const [index, { folder: files, chunkBytes, maxScanBytes, limit, deviceId }] of cases.pages.entries()) {
      const folder = join(scratch, String(index));
      mkdirSync(folder);
      for (const [name, text] of Object.entries(cases.folders[files]!)) writeFileSync(join(folder, name), text);
      const reader = new ActivityReader(folder, { chunkBytes, maxScanBytes });
      const pages: { ids: string[]; next: string | null }[] = [];
      let cursor: ActivityCursor | undefined;
      do {
        const page = await reader.page(cursor, limit, deviceId ?? undefined);
        cursor = page.next;
        pages.push({ ids: page.entries.map(({ id }) => id), next: cursor ? `${cursor.file}:${cursor.offset}` : null });
      } while (cursor && pages.length < 4);
      if (JSON.stringify(pages) !== JSON.stringify(answers.pages[index])) wrong.push({ index, chunkBytes, maxScanBytes, limit, deviceId, ours: pages, swift: answers.pages[index] });
    }
    expect(wrong).toEqual([]);
  });

  // parity: P19-220
  it("makes an address out of what a user pastes", () => {
    expect(differences("addresses", (text) => normalizedPublicUrl(text) ?? null)).toEqual([]);
  });

  it("reads cloudflared's log", () => {
    expect(differences("log", (line) => ({ url: quickTunnelUrlIn(line) ?? null, registers: registersTunnelConnection(line), gone: reportsTunnelGone(line), error: tunnelErrorMessage(line) ?? null }))).toEqual([]);
  });

  it("looks for Tailscale in the same places on macOS", () => {
    expect(differences("homes", (home) => tailscaleCandidatePaths({ platform: "darwin", home, env: {} }))).toEqual([]);
  });
});
