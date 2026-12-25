import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { LOCAL_OPEN_TTL_MS } from "@src/gateway/local-open";
import { ClientCore } from "../client-core";
import { PageClient } from "../page/client";
import { FAKE_TOKEN, FakeHost, until } from "../testing/fake-host";
import { PageServer, SESSION_IDLE_MS } from "./page-server";

let host: FakeHost;
let core: ClientCore;
let server: PageServer;
let origin: string;
let folder: string;
let now = 0;

beforeEach(async () => {
  host = await FakeHost.start();
  host.add({ id: "a", title: "Hello page" });
  core = new ClientCore({ supportDir: host.supportDir, verifyHost: async () => true });
  core.start();
  folder = await mkdtemp(join(tmpdir(), "picky-page-server-"));
  await mkdir(join(folder, "site"));
  await writeFile(join(folder, "site", "index.html"), "<title>debug</title>");
  await writeFile(join(folder, "secret.txt"), "outside the site");
  now = 1_000_000;
  server = new PageServer(core, join(folder, "site"), () => now);
  origin = await server.start();
});

afterEach(async () => {
  await server.stop();
  await core.stop();
  await host.stop();
  await rm(folder, { recursive: true, force: true });
});

function get(url: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    // `path` as given: `fetch` and `URL` would resolve `..` before it reaches the server.
    const sent = httpRequest({ host: target.hostname, port: target.port, path: url.slice(target.origin.length) || "/", headers }, (response) => {
      let body = "";
      response.on("data", (chunk) => { body += String(chunk); });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    sent.on("error", reject);
    sent.end();
  });
}

async function signInWithKey(): Promise<{ cookie: string; key: string }> {
  const response = await get(server.issueLink());
  expect(response.status).toBe(200);
  return { cookie: String((response.headers["set-cookie"] as string[])[0]).split(";")[0]!, key: /setItem\("picky-page-key", "([^"]+)"\)/.exec(response.body)![1]! };
}

const signIn = async (): Promise<string> => (await signInWithKey()).cookie;

function openSocket(headers: Record<string, string>, path = "/pages"): Promise<WebSocket | number> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`${origin.replace("http", "ws")}${path}`, { headers });
    socket.on("open", () => resolve(socket));
    socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
    socket.on("error", () => {});
  });
}

it("opens the page the link names, and never an address of somebody else's choice", async () => {
  const goesTo = async (link: string) => /location\.replace\((.*?)\);<\/script>/.exec((await get(link)).body)?.[1];
  expect(await goesTo(server.issueLink())).toBe('"/"');
  expect(await goesTo(server.issueLink("hub.html"))).toBe('"/hub.html"');
  const about = `review.html?${new URLSearchParams({ sessionId: "a/b c", path: "보고서 \"1\".md" }).toString()}`;
  expect(await goesTo(server.issueLink(about))).toBe(JSON.stringify(`/${about}`));
  for (const page of ["//evil.example/x.html", "https://evil.example/x.html", "../x.html", 'hub.html?"</script>', "hub.html#x", ""]) {
    expect(() => server.issueLink(page), page).toThrow("not the address of a page");
    expect(await goesTo(`${server.issueLink()}&page=${encodeURIComponent(page)}`), page).toBe('"/"');
  }
});

describe("the page server", () => {
  it("serves nothing without the one-time link, and the link works once and for a minute", async () => {
    expect((await get(`${origin}/`)).status).toBe(403);
    const link = server.issueLink();
    const opened = await get(link);
    const cookie = String((opened.headers["set-cookie"] as string[])[0]);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect((await get(link)).status).toBe(403);
    expect(await get(`${origin}/`, { cookie: cookie.split(";")[0]! })).toMatchObject({ status: 200, body: "<title>debug</title>" });
    expect((await get(`${origin}/`, { cookie: `${cookie.split("=")[0]}=guess` })).status).toBe(403);
    const late = server.issueLink();
    now += LOCAL_OPEN_TTL_MS;
    expect((await get(late)).status).toBe(403);
  });

  it("refuses a foreign name for this address and never leaves the page folder", async () => {
    const cookie = await signIn();
    expect((await get(`${origin}/`, { cookie, host: "evil.example" })).status).toBe(421);
    for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt"]) expect((await get(`${origin}${path}`, { cookie })).body).not.toContain("outside");
  });

  it("opens a page socket only for its own origin and a signed-in browser", async () => {
    const cookie = await signIn();
    expect(await openSocket({ cookie, origin: "https://evil.example" })).toBe(403);
    expect(await openSocket({ cookie, origin: origin.replace("127.0.0.1", "localhost") })).toBe(403);
    expect(await openSocket({ cookie })).toBe(403);
    expect(await openSocket({ origin })).toBe(403);
    expect(await openSocket({ cookie, origin, host: "evil.example" })).toBe(403);
    expect(await openSocket({ cookie, origin }, "/other")).toBe(403);
  });

  it("survives requests nobody signed in for, and goes on serving", async () => {
    const cookie = await signIn();
    expect((await get(`${origin}//`)).status).toBe(400);
    expect((await get(`${origin}/`, { cookie: "theme=100%" })).status).toBe(403);
    expect(await openSocket({ cookie: "theme=100%", origin })).toBe(403);
    expect(await openSocket({ cookie, origin }, "//")).toBe(400);
    // Another local server's cookie does not lock the user out either.
    expect((await get(`${origin}/`, { cookie: `theme=100%; ${cookie}` })).status).toBe(200);
  });

  it("needs the tab's own key on the socket, because the cookie reaches every server on this address", async () => {
    const { cookie, key } = await signInWithKey();
    const other = await signInWithKey();
    const closeCodeAfter = async (first: string): Promise<number> => {
      const socket = await openSocket({ cookie, origin });
      if (typeof socket === "number") throw new Error(`refused with ${socket}`);
      const received: string[] = [];
      socket.on("message", (data) => void received.push(String(data)));
      const closed = new Promise<number>((resolve) => socket.on("close", resolve));
      socket.send(first);
      socket.send(JSON.stringify({ type: "subscribe", topic: "dock" }));
      const code = await Promise.race([closed, until("the dock came", () => received.length > 0).then(() => 0)]);
      socket.terminate();
      return code;
    };
    for (const first of [JSON.stringify({ type: "subscribe", topic: "dock" }), JSON.stringify({ type: "signIn", key: other.key }), "null", "{"]) expect(await closeCodeAfter(first)).toBe(4401);
    expect(await closeCodeAfter(JSON.stringify({ type: "signIn", key }))).toBe(0);
  });

  it("forgets a browser that did not come back for twelve hours", async () => {
    const cookie = await signIn();
    now += SESSION_IDLE_MS - 1;
    expect((await get(`${origin}/`, { cookie })).status).toBe(200);
    now += SESSION_IDLE_MS - 1;
    expect((await get(`${origin}/`, { cookie })).status).toBe(200);
    now += SESSION_IDLE_MS;
    expect((await get(`${origin}/`, { cookie })).status).toBe(403);
    expect(await openSocket({ cookie, origin })).toBe(403);
  });

  it("carries topics and commands to a signed-in page, without the Host's token", async () => {
    const { cookie, key } = await signInWithKey();
    const socket = await openSocket({ cookie, origin });
    if (typeof socket === "number") throw new Error(`refused with ${socket}`);
    const client = new PageClient();
    let received = "";
    socket.on("message", (data) => {
      received += String(data);
      client.receive(String(data));
    });
    socket.on("close", () => client.closed());
    client.opened((text) => socket.send(text), key);
    client.subscribe("dock", () => {});
    client.subscribe("connection", () => {});
    await until("the dock shows the Pickle", () => client.state("dock")?.rows.a?.title === "Hello page" && client.state("connection")?.status === "connected");
    expect(await client.command("session.rename", { sessionId: "a", title: "New" })).toEqual({ ok: true, value: null });
    expect(host.commandsOf("renameSession")).toHaveLength(1);
    expect(received).not.toContain(FAKE_TOKEN);
    now += 2 * SESSION_IDLE_MS;
    expect((await get(`${origin}/`, { cookie })).status, "an open page keeps its session").toBe(200);
    socket.terminate();
  });

  // parity: P23-051
  it("serves a file only by the id a page was given, and never as a page of its own", async () => {
    const page = join(folder, "report.html");
    await writeFile(page, "<script>alert(1)</script>");
    await writeFile(join(folder, "tool.bin"), Buffer.from([1, 0, 2]));
    // A change sent before client-core registered is lost: the list it then gets does not have it.
    await until("client-core registered", () => host.commandsOf("registerAppCapabilities").length === 1);
    host.commit("a", [{ type: "artifactsSet", artifacts: ["report.html", "tool.bin"].map((name) => ({ id: name, kind: "report", title: name, path: join(folder, name), updatedAt: "2026-12-01T00:00:00.000Z" })) }]);
    const idOf = async (path: string) => {
      let fileId = "";
      await vi.waitFor(async () => { ({ fileId } = await core.files.describe("a", path)); });
      return fileId;
    };
    const cookie = await signIn();
    const fileId = await idOf(page);
    expect((await get(`${origin}/files/${fileId}`)).status).toBe(403);
    expect((await get(`${origin}/files/${encodeURIComponent(page)}`, { cookie })).status).toBe(404);
    const served = await get(`${origin}/files/${fileId}`, { cookie });
    expect(served).toMatchObject({ status: 200, body: "<script>alert(1)</script>", headers: { "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" } });
    expect(served.headers["content-security-policy"]).toContain("sandbox; default-src 'none'");
    expect((await get(`${origin}/files/${await idOf(join(folder, "tool.bin"))}`, { cookie })).headers["content-disposition"]).toMatch(/^attachment/);
    await writeFile(page, "written since");
    expect((await get(`${origin}/files/${fileId}`, { cookie })).status).toBe(404);
  });
});
