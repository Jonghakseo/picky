import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LOCAL_OPEN_TTL_MS } from "@src/gateway/local-open";
import { ClientCore } from "../client-core";
import { PageClient } from "../page/client";
import { FAKE_TOKEN, FakeHost, until } from "../testing/fake-host";
import { PageServer } from "./page-server";

let host: FakeHost;
let core: ClientCore;
let server: PageServer;
let origin: string;
let folder: string;
let now = 0;

beforeEach(async () => {
  host = await FakeHost.start();
  host.add({ id: "a", title: "Hello page" });
  core = new ClientCore({ supportDir: host.supportDir });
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

async function signIn(): Promise<string> {
  const response = await get(server.issueLink());
  expect(response.status).toBe(200);
  return String((response.headers["set-cookie"] as string[])[0]).split(";")[0]!;
}

function openSocket(headers: Record<string, string>, path = "/pages"): Promise<WebSocket | number> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`${origin.replace("http", "ws")}${path}`, { headers });
    socket.on("open", () => resolve(socket));
    socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
    socket.on("error", () => {});
  });
}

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

  it("carries topics and commands to a signed-in page, without the Host's token", async () => {
    const socket = await openSocket({ cookie: await signIn(), origin });
    if (typeof socket === "number") throw new Error(`refused with ${socket}`);
    const client = new PageClient();
    let received = "";
    socket.on("message", (data) => {
      received += String(data);
      client.receive(String(data));
    });
    socket.on("close", () => client.closed());
    client.opened((text) => socket.send(text));
    client.subscribe("dock", () => {});
    client.subscribe("connection", () => {});
    await until("the dock shows the Pickle", () => client.state("dock")?.rows.a?.title === "Hello page" && client.state("connection")?.status === "connected");
    expect(await client.command("session.rename", { sessionId: "a", title: "New" })).toEqual({ ok: true, value: null });
    expect(host.commandsOf("renameSession")).toHaveLength(1);
    expect(received).not.toContain(FAKE_TOKEN);
    const pending = client.command("ui.select", { sessionId: "a" });
    await pending;
    await server.stop();
    await until("the page heard that its connection ended", () => socket.readyState === WebSocket.CLOSED);
    server = new PageServer(core, folder);
    await server.start();
  });
});
