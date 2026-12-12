/**
 * Mac files and uploads over a real socket: the phone's browser may keep them and ask again with `If-None-Match`, the
 * gateway answers 304 only for the same file and only after the usual cookie and reference checks, and a device that is
 * no longer paired is told to drop what it cached.
 */
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { GatewayServer } from "./server.js";
import { MAIN_ROOM_ID } from "../remote/constants.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

let gateway: GatewayServer;
let supportDir: string;
let filesDir: string;
let origin = "";
let cookie = "";

beforeAll(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-cache-headers-"));
  filesDir = await mkdtemp(join(tmpdir(), "picky-cache-files-"));
  gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: "hub-token",
        PICKY_APP_SUPPORT_DIR: supportDir,
        PICKY_GATEWAY_WEB_ROOT: join(supportDir, "web"),
      },
      entryDir: join(supportDir, "dist", "gateway"),
    }),
  });
  origin = `http://127.0.0.1:${await gateway.start()}`;
  const { token } = await gateway.core.devices.add("test phone");
  cookie = `picky_remote=${token}`;
});

afterAll(async () => {
  await gateway?.stop();
  await rm(supportDir, { recursive: true, force: true });
  await rm(filesDir, { recursive: true, force: true });
});

function mention(...names: string[]): void {
  gateway.core.main.replaceMessages(names.map((name) => ({
    role: "assistant",
    text: `[file](${join(filesDir, name)})`,
    createdAt: new Date().toISOString(),
  })) as never);
}

function raw(name: string, headers: Record<string, string> = {}): Promise<Response> {
  const path = encodeURIComponent(join(filesDir, name));
  return fetch(`${origin}/api/files/raw?sessionId=${MAIN_ROOM_ID}&path=${path}`, { headers: { cookie, ...headers } });
}

describe("Mac files the phone already has", () => {
  it("answers 304 for the same file and 200 with the new bytes once it changes", async () => {
    await writeFile(join(filesDir, "shot.png"), PNG);
    mention("shot.png");

    const first = await raw("shot.png");
    expect(first.status).toBe(200);
    // Asked again every time, so a file the agent rewrote shows at once; an unchanged one costs a 304.
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    const etag = first.headers.get("etag") ?? "";
    expect(etag).not.toBe("");
    await first.arrayBuffer();

    const again = await raw("shot.png", { "if-none-match": etag });
    expect(again.status).toBe(304);
    expect(again.headers.get("etag")).toBe(etag);
    expect((await again.arrayBuffer()).byteLength).toBe(0);

    const changed = Buffer.concat([PNG, Buffer.from([1, 2, 3])]);
    await writeFile(join(filesDir, "shot.png"), changed);
    await utimes(join(filesDir, "shot.png"), new Date(), new Date(Date.now() + 5_000));
    const after = await raw("shot.png", { "if-none-match": etag });
    expect(after.status).toBe(200);
    expect(after.headers.get("etag")).not.toBe(etag);
    expect(Buffer.from(await after.arrayBuffer())).toEqual(changed);
  });

  it("keeps the preview's sandbox policy on a 304", async () => {
    await writeFile(join(filesDir, "page.html"), "<h1>hi</h1>");
    mention("page.html");
    const first = await raw("page.html");
    await first.arrayBuffer();
    const again = await raw("page.html", { "if-none-match": first.headers.get("etag") ?? "" });
    expect(again.status).toBe(304);
    expect(again.headers.get("content-security-policy")).toMatch(/^sandbox;/);
  });

  it("checks the cookie and the conversation before a 304: a file the room stopped mentioning is refused", async () => {
    await writeFile(join(filesDir, "gone.png"), PNG);
    mention("gone.png");
    const first = await raw("gone.png");
    const etag = first.headers.get("etag") ?? "";
    await first.arrayBuffer();

    const stranger = await fetch(`${origin}/api/files/raw?sessionId=${MAIN_ROOM_ID}&path=${encodeURIComponent(join(filesDir, "gone.png"))}`, {
      headers: { "if-none-match": etag },
    });
    expect(stranger.status).toBe(401);

    mention("something-else.png");
    const refused = await raw("gone.png", { "if-none-match": etag });
    expect(refused.status).toBe(404);
  });
});

describe("uploads", () => {
  it("are cached by id and answer 304 to the same validator", async () => {
    const upload = await gateway.core.uploads.save(PNG, "photo.png", "image/png");
    const first = await fetch(`${origin}/api/uploads/${upload.uploadId}`, { headers: { cookie } });
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toContain("private");
    expect(Buffer.from(await first.arrayBuffer())).toEqual(PNG);
    const again = await fetch(`${origin}/api/uploads/${upload.uploadId}`, { headers: { cookie, "if-none-match": first.headers.get("etag") ?? "" } });
    expect(again.status).toBe(304);
  });
});

describe("a device that is no longer paired", () => {
  it("is told to clear its cache when a revoked cookie is refused", async () => {
    const { device, token } = await gateway.core.devices.add("revoked phone");
    await gateway.core.revokeDevice(device.id, "hub");
    const response = await fetch(`${origin}/api/files/raw?sessionId=${MAIN_ROOM_ID}&path=x`, { headers: { cookie: `picky_remote=${token}` } });
    expect(response.status).toBe(401);
    expect(response.headers.get("clear-site-data")).toBe('"cache"');

    const me = await fetch(`${origin}/api/me`, { headers: { cookie: `picky_remote=${token}` } });
    expect(me.headers.get("clear-site-data")).toBe('"cache"');
  });

  it("is told to clear its cache when it disconnects itself", async () => {
    const { token } = await gateway.core.devices.add("leaving phone");
    const response = await fetch(`${origin}/api/unpair`, { method: "POST", headers: { cookie: `picky_remote=${token}`, origin } });
    expect(response.status).toBe(200);
    expect(response.headers.get("clear-site-data")).toBe('"cache"');
  });

  it("is not told anything without a cookie", async () => {
    const response = await fetch(`${origin}/api/files/raw?sessionId=${MAIN_ROOM_ID}&path=x`);
    expect(response.status).toBe(401);
    expect(response.headers.get("clear-site-data")).toBeNull();
  });
});
