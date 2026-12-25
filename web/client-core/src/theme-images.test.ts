import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { encodePng } from "@src/features/ui-theme/image-header";
import { PageServer } from "./bridge/page-server";
import { connectInProcess } from "./bridge/in-process";
import { ClientCore } from "./client-core";
import { FakeHost, until } from "./testing/fake-host";
import { runtimeSettings } from "./voice/testing/settings";

let host: FakeHost;
let core: ClientCore;
let server: PageServer;
let folder: string;
let origin: string;

beforeEach(async () => {
  host = await FakeHost.start();
  core = new ClientCore({ supportDir: host.supportDir, verifyHost: async () => true });
  core.start();
  folder = await mkdtemp(join(tmpdir(), "picky-theme-images-"));
  await writeFile(join(folder, "index.html"), "");
  server = new PageServer(core, folder);
  origin = await server.start();
});
afterEach(async () => {
  await server.stop();
  await core.stop();
  await host.stop();
  await rm(folder, { recursive: true, force: true });
});

const picture = (side: number): Buffer => encodePng({ width: side, height: side, data: new Uint8Array(side * side * 4).fill(200) });

// parity: P26-043
it("serves a theme's images to its own pages, and leaves out a file that is not one of Picky's copies", async () => {
  const { client, close } = connectInProcess(core);
  client.subscribe("connection", () => {});
  client.subscribe("settings", () => {});
  const images = (): Record<string, string> | undefined => client.state("settings")?.themeImages;
  await until("connected", () => client.state("connection")?.status === "connected");
  const file = async (name: string, data: Buffer | string): Promise<{ file: string; rendering: string }> => {
    await writeFile(join(folder, name), data);
    return { file: join(folder, name), rendering: "template" };
  };
  const theme = (pictures: object) => host.broadcast({ type: "appSettingsSnapshot", revision: 1, file: "saved", settings: runtimeSettings({ uiTheme: { schemaVersion: 1, colors: {}, images: pictures } } as never), secrets: {} });
  theme({
    pickle: await file("own.png", picture(8)), "cursor.normal": await file("large.png", picture(513)), "logo.hub": await file("icon.svg", "<svg/>"),
    "logo.menuBar": { file: join(folder, "gone.png"), rendering: "template" }, "logo.hubSymbol": { symbol: "trash", rendering: "template" },
  });
  await until("the theme is there", () => Object.keys(images() ?? {}).length > 0);
  const shown = images()!;
  expect(Object.keys(shown)).toEqual(["pickle"]);

  const cookie = (await fetch(server.issueLink())).headers.get("set-cookie")!.split(";")[0]!;
  const served = await fetch(origin + shown.pickle!, { headers: { cookie } });
  expect([served.status, served.headers.get("content-type")]).toEqual([200, "image/png"]);
  expect(Buffer.from(await served.arrayBuffer())).toEqual(picture(8));
  expect((await fetch(origin + shown.pickle!)).status).toBe(403);
  expect((await fetch(`${origin}/theme-images/..%2Flarge.png`, { headers: { cookie } })).status).toBe(404);

  // Another theme: what the last one had is not served any more.
  theme({});
  await until("it is gone", () => Object.keys(images()!).length === 0);
  expect((await fetch(origin + shown.pickle!, { headers: { cookie } })).status).toBe(404);
  close();
});
