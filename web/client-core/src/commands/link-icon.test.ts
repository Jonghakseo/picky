import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { iconAddress, LinkIcons } from "./link-icon";

const PNG = Buffer.from("89504e470d0a1a0a00", "hex");
const servers: Server[] = [];
async function site(answer: RequestListener): Promise<string> {
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise((done) => { server.closeAllConnections(); server.close(done); }))); });

describe("the icon of a linked site", () => {
  // parity: P03-035
  it("is asked of the link's own origin, without its credentials, query or fragment, and only on the web", async () => {
    expect(iconAddress("https://me:secret@example.com:8443/a/b?c=d#e")?.href).toBe("https://example.com:8443/favicon.ico");
    expect([iconAddress("file:///etc/passwd"), iconAddress("picky://hub"), iconAddress("nonsense")]).toEqual([undefined, undefined, undefined]);
    const asked: unknown[] = [];
    const origin = await site((request, response) => { asked.push([request.url, request.headers.authorization, request.headers.cookie]); response.setHeader("set-cookie", "a=b"); response.end(PNG); });
    expect(await new LinkIcons().read(`${origin.replace("//", "//me:secret@")}/page?q=1`)).toBe(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(asked).toEqual([["/favicon.ico", undefined, undefined]]);
  });

  // parity: P03-036
  it("follows a redirect inside its origin only, and takes neither a page nor more than a megabyte; four are asked at once", async () => {
    let strayed = 0;
    const elsewhere = await site((_request, response) => { strayed += 1; response.end(PNG); });
    const answers: Record<string, RequestListener> = {
      inside: (request, response) => (request.url === "/icon.png" ? response.end(PNG) : response.writeHead(302, { location: "/icon.png" }).end()),
      outside: (_request, response) => response.writeHead(302, { location: `${elsewhere}/favicon.ico` }).end(),
      page: (_request, response) => response.end("<html>"),
      large: (_request, response) => { response.write(PNG); response.end(Buffer.alloc(1_100_000)); },
      missing: (_request, response) => response.writeHead(404).end(),
    };
    const icons = new LinkIcons();
    const found: Record<string, boolean> = {};
    for (const [name, answer] of Object.entries(answers)) found[name] = (await icons.read(await site(answer))) !== null;
    expect([found, strayed]).toEqual([{ inside: true, outside: false, page: false, large: false, missing: false }, 0]);
    let [now, most] = [0, 0];
    const slow = await Promise.all(Array.from({ length: 7 }, () => site((_request, response) => { now += 1; most = Math.max(most, now); setTimeout(() => { now -= 1; response.end(PNG); }, 30); })));
    await Promise.all(slow.map((origin) => icons.read(origin)));
    expect(most).toBe(4);
  });

  // parity: P03-037
  it("is asked once in a run, also when there is none", async () => {
    let asked = 0;
    const origin = await site((_request, response) => { asked += 1; response.writeHead(500).end(); });
    const icons = new LinkIcons();
    expect(await Promise.all([icons.read(`${origin}/a`), icons.read(`${origin}/b`)])).toEqual([null, null]);
    expect(await icons.read(origin)).toBeNull();
    expect(asked).toBe(1);
  });
});
