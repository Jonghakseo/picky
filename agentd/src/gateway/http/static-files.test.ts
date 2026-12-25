/**
 * The PWA over a real socket: the compressed copy the browser accepts, the same bytes once decoded, and a 304 for a
 * shell file that did not change, so a phone on a tunnel downloads less on every open.
 */
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseGatewayConfig } from "../config.js";
import { GatewayServer } from "../server.js";
import { chooseContentCoding, StaticSite } from "./static-files.js";

const INDEX = `<!doctype html><meta name="picky-build" content="abc12345"><title>Picky</title>${"<!-- shell -->".repeat(80)}`;
const SCRIPT = `console.log(${JSON.stringify("x".repeat(4_000))});`;

let gateway: GatewayServer;
let supportDir: string;
let webRoot: string;
let port = 0;

/** Writes a file and its `.br`/`.gz` copies the way web/phone/build.mjs does. */
async function writeWithCopies(path: string, body: string): Promise<void> {
  await writeFile(path, body);
  await writeFile(`${path}.br`, brotliCompressSync(Buffer.from(body)));
  await writeFile(`${path}.gz`, gzipSync(Buffer.from(body)));
}

beforeAll(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-static-"));
  webRoot = join(supportDir, "web");
  await mkdir(join(webRoot, "assets"), { recursive: true });
  await writeWithCopies(join(webRoot, "index.html"), INDEX);
  await writeWithCopies(join(webRoot, "sw.js"), `self.addEventListener("fetch", () => {});${" ".repeat(600)}`);
  await writeWithCopies(join(webRoot, "assets", "app-0123456789.js"), SCRIPT);
  gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: { PICKY_GATEWAY_PORT: "0", PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir, PICKY_GATEWAY_WEB_ROOT: webRoot },
      entryDir: join(supportDir, "dist", "gateway"),
    }),
  });
  port = await gateway.start();
});

afterAll(async () => {
  await gateway?.stop();
  await rm(supportDir, { recursive: true, force: true });
});

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** `fetch` would decode the body itself; this keeps what went over the wire. */
function get(path: string, headers: Record<string, string> = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const outgoing = request({ host: "127.0.0.1", port, path, headers }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => resolve({ status: incoming.statusCode ?? 0, headers: incoming.headers, body: Buffer.concat(chunks) }));
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

function decoded(response: RawResponse): string {
  const coding = response.headers["content-encoding"];
  if (coding === "br") return brotliDecompressSync(response.body).toString("utf8");
  if (coding === "gzip") return gunzipSync(response.body).toString("utf8");
  return response.body.toString("utf8");
}

describe("compressed copies", () => {
  it("sends Brotli, gzip or the plain file as the browser accepts, with the same content", async () => {
    const brotli = await get("/assets/app-0123456789.js", { "accept-encoding": "gzip, deflate, br" });
    const gzip = await get("/assets/app-0123456789.js", { "accept-encoding": "gzip" });
    const plain = await get("/assets/app-0123456789.js");

    expect(brotli.headers["content-encoding"]).toBe("br");
    expect(gzip.headers["content-encoding"]).toBe("gzip");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    for (const response of [brotli, gzip, plain]) {
      expect(response.status).toBe(200);
      expect(response.headers.vary).toBe("Accept-Encoding");
      expect(Number(response.headers["content-length"])).toBe(response.body.byteLength);
      expect(decoded(response)).toBe(SCRIPT);
    }
    expect(brotli.body.byteLength).toBeLessThan(plain.body.byteLength / 10);
  });

  it("serves the shell compressed on a client route too, with its security policy", async () => {
    const response = await get("/room/session-1", { "accept-encoding": "br" });
    expect(response.headers["content-encoding"]).toBe("br");
    expect(decoded(response)).toBe(INDEX);
    expect(response.headers["content-security-policy"]).toContain("default-src 'self'");
  });

  it("never serves a copy by its own name", async () => {
    const response = await get("/index.html.br");
    expect(response.headers["content-encoding"]).toBeUndefined();
    expect(decoded(response)).toBe(INDEX);
  });
});

describe("shell revalidation", () => {
  it("answers 304 while the file is unchanged, per representation, and 200 once it changes", async () => {
    const first = await get("/sw.js", { "accept-encoding": "br" });
    const etag = String(first.headers.etag);
    expect(first.headers["cache-control"]).toBe("no-cache");
    expect(first.headers["service-worker-allowed"]).toBe("/");

    const again = await get("/sw.js", { "accept-encoding": "br", "if-none-match": etag });
    expect(again.status).toBe(304);
    expect(again.body.byteLength).toBe(0);
    // The plain file is another representation: its validator differs, so a client without Brotli gets the bytes.
    expect((await get("/sw.js", { "if-none-match": etag })).status).toBe(200);

    const next = `self.addEventListener("fetch", () => { /* new build */ });${" ".repeat(600)}`;
    await writeWithCopies(join(webRoot, "sw.js"), next);
    const later = new Date(Date.now() + 5_000);
    for (const name of ["sw.js", "sw.js.br", "sw.js.gz"]) await utimes(join(webRoot, name), later, later);
    const changed = await get("/sw.js", { "accept-encoding": "br", "if-none-match": etag });
    expect(changed.status).toBe(200);
    expect(decoded(changed)).toBe(next);
  });

  it("ignores a copy that does not decode to the file, which another build left", async () => {
    const fresh = `<!doctype html><title>rebuilt without copies</title>${" ".repeat(600)}`;
    await writeFile(join(webRoot, "index.html"), fresh);
    const later = new Date(Date.now() + 10_000);
    await utimes(join(webRoot, "index.html"), later, later);
    const response = await get("/", { "accept-encoding": "br, gzip" });
    expect(response.headers["content-encoding"]).toBeUndefined();
    expect(decoded(response)).toBe(fresh);
  });
});

describe("copies written after the file was read", () => {
  it("are picked up within seconds, not only once the file changes", async () => {
    const name = "assets/late-0badc0ffee.js";
    const body = `console.log(${JSON.stringify("z".repeat(3_000))});`;
    await writeFile(join(webRoot, name), body);
    expect((await get(`/${name}`, { "accept-encoding": "br" })).headers["content-encoding"]).toBeUndefined();

    // The build writes the copies a moment later; the file itself is unchanged.
    await writeFile(join(webRoot, `${name}.br`), brotliCompressSync(Buffer.from(body)));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 6_000);
      const later = await get(`/${name}`, { "accept-encoding": "br" });
      expect(later.headers["content-encoding"]).toBe("br");
      expect(decoded(later)).toBe(body);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("requests at once", () => {
  it("all get the file's bytes when they arrive together before it is cached", async () => {
    const name = "assets/app-feedfacecafe.js";
    const body = `console.log(${JSON.stringify("y".repeat(3_000))});`;
    await writeWithCopies(join(webRoot, name), body);
    const responses = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      get(`/${name}`, index % 2 === 0 ? { "accept-encoding": "br" } : {})));
    for (const response of responses) expect(decoded(response)).toBe(body);
  });
});

describe("chooseContentCoding", () => {
  const both = new Set(["br", "gzip"] as const);
  it("follows q=0 and the wildcard", () => {
    expect(chooseContentCoding("br;q=0, gzip", both)).toBe("gzip");
    expect(chooseContentCoding("*", both)).toBe("br");
    expect(chooseContentCoding("*, br;q=0", both)).toBe("gzip");
    expect(chooseContentCoding("identity", both)).toBeUndefined();
    expect(chooseContentCoding("br", new Set(["gzip"] as const))).toBeUndefined();
  });
});

// parity: P24-045
describe("the page of the app", () => {
  const PAGE = `<!doctype html>\n<html lang="ko">\n${"<!-- shell -->".repeat(80)}</html>`;
  async function served(computer: "Mac" | "PC", encoding?: string): Promise<{ text: string; etag: string; files: string }> {
    const root = await mkdtemp(join(tmpdir(), "picky-static-page-"));
    try {
      await writeWithCopies(join(root, "index.html"), PAGE);
      await writeWithCopies(join(root, "app.js"), "'<html >'");
      const site = new StaticSite(root, computer);
      const server = createServer((incoming, response) => void site.serve(response, incoming.url!, "x", "GET", incoming.headers));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port: at } = server.address() as AddressInfo;
      const headers = { "accept-encoding": encoding ?? "identity" };
      const [answer, script] = [await fetch(`http://127.0.0.1:${at}/room/x`, { headers }), await fetch(`http://127.0.0.1:${at}/app.js`, { headers })];
      const read = { text: await answer.text(), etag: answer.headers.get("etag")!, files: await script.text() };
      server.close();
      return read;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  it("says that it comes from a PC, in every coding, and goes out as it was built from a Mac", async () => {
    const marked = PAGE.replace("<html ", '<html data-computer="pc" ');
    for (const encoding of [undefined, "gzip", "br"]) {
      const [mac, pc] = [await served("Mac", encoding), await served("PC", encoding)];
      expect([mac.text, pc.text, mac.files, pc.files]).toEqual([PAGE, marked, "'<html >'", "'<html >'"]);
      expect(mac.etag).not.toBe(pc.etag);
    }
  });
});
