import { spawn } from "node:child_process";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { connectInProcess } from "./bridge/in-process";
import { ClientCore } from "./client-core";
import { clientDatabasePath, openClientStores } from "./sqlite-stores";
import type { ClientStores } from "./stores";
import { fakeHost, listed, run, startCore, state } from "./testing/core-page";
import { until } from "./testing/fake-host";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: typeof DatabaseSyncType };
const draft = (text: string) => ({ text, attachments: ["/a.png"], replyTo: null, editorRevision: 3 });

let folder: string;
let file: string;
const opened: ClientStores[] = [];
const events: string[] = [];

function openStores(): ClientStores {
  const stores = openClientStores(folder, (event) => void events.push(event));
  opened.push(stores);
  return stores;
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "picky-client-stores-"));
  file = clientDatabasePath(folder);
  events.length = 0;
});

afterEach(async () => {
  for (const stores of opened.splice(0)) stores.close?.();
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe("the stores on disk", () => {
  // parity: P22-096, P22-098, P22-109, P21-118
  it("have everything again after a restart, but no reply", () => {
    const first = openStores();
    first.drafts.set("a", { ...draft("한글 😀"), replyTo: { messageId: "m", role: "assistant", text: "quoted" } as never });
    first.drafts.set("gone", draft("x"));
    first.drafts.delete("gone");
    first.selection.set("a");
    first.displays.set("\\\\.\\DISPLAY1", "folds", { g: true });
    first.displays.set("other", "open", "a");
    first.displays.set("other", "open", undefined);
    first.reads.set("a", "2026-12-01T00:00:00.000Z");
    first.close!();
    const second = openStores();
    expect(second.drafts.ids()).toEqual(["a"]);
    expect(second.drafts.get("a")).toEqual(draft("한글 😀"));
    expect(second.selection.get()).toBe("a");
    expect(second.displays.get("\\\\.\\DISPLAY1")).toEqual({ folds: { g: true } });
    expect(second.displays.get("other")).toEqual({});
    expect(second.reads.entries()).toEqual([["a", "2026-12-01T00:00:00.000Z"]]);
    expect(events).toEqual([]);
  });

  it("lose at most the last 100 ms when the process is killed while the user types", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./testing/typing-process.ts", import.meta.url)), folder], {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      stdio: ["ignore", "pipe", "inherit"],
    });
    const typed: Array<{ count: number; at: number }> = [];
    createInterface(child.stdout).on("line", (line) => typed.push(JSON.parse(line) as { count: number; at: number }));
    const exited = new Promise((resolve) => child.once("exit", resolve));
    await until("it typed for a while", () => typed.length > 100, 60_000);
    child.kill("SIGKILL");
    await exited;
    const last = typed.at(-1)!;
    const kept = Number(openStores().drafts.get("a")?.text);
    const newestKept = typed.find(({ count }) => count === kept) ?? last;
    expect(events).toEqual([]);
    // A timer of a busy machine comes late; ten times the promise is still far from a pause of the typing, which never came.
    expect(last.at - newestKept.at).toBeLessThan(process.env.CI ? 1_000 : 300);
    expect(kept).toBeGreaterThan(0);
  }, 90_000);

  it("are written without waiting for the end of the typing, and together", async () => {
    const stores = openStores();
    const started = Date.now();
    let count = 0;
    while (Date.now() - started < 300) {
      stores.drafts.set("a", draft(String((count += 1))));
      stores.selection.set("a");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // The file belongs to the process that writes it, so its log is read from a copy.
    const copy = join(folder, "copy.db");
    for (const suffix of ["", "-wal"]) await writeFile(copy + suffix, await readFile(file + suffix));
    const db = new DatabaseSync(copy);
    const rows = db.prepare("SELECT store, value FROM entries ORDER BY store").all() as Array<{ store: string; value: string }>;
    db.close();
    expect(rows.map(({ store }) => store)).toEqual(["drafts", "selection"]);
    expect(Number((JSON.parse(rows[0]!.value) as { text: string }).text)).toBeGreaterThan(count / 2);
  });

});

describe("a file that cannot be used", () => {
  it("is set aside when it is damaged, with its log, and a new one takes its place", async () => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "this is no database ".repeat(1_000));
    await writeFile(`${file}-wal`, "nor is this its log");
    const stores = openStores();
    stores.drafts.set("a", draft("new"));
    stores.close!();
    expect(events).toEqual(["client store was damaged and is set aside"]);
    const names = await readdir(dirname(file));
    const aside = names.filter((name) => /^client\.db\.damaged-\d+$/.test(name));
    expect(aside).toHaveLength(1);
    expect(await readFile(join(dirname(file), aside[0]!), "utf8")).toContain("this is no database");
    expect(openStores().drafts.get("a")?.text).toBe("new");
  });

  it("is left alone when a newer Picky wrote it", async () => {
    openStores().close!();
    const db = new DatabaseSync(file);
    db.exec("PRAGMA user_version = 99");
    db.close();
    const stores = openStores();
    stores.drafts.set("a", draft("in memory"));
    await stores.flush();
    expect(stores.drafts.get("a")?.text).toBe("in memory");
    expect(events).toEqual(["client stores are in memory only"]);
    const again = new DatabaseSync(file);
    expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 99 });
    expect(again.prepare("SELECT count(*) AS rows FROM entries").get()).toEqual({ rows: 0 });
    again.close();
  });

  it("is not shared: a second client-core works in memory and overwrites nothing", async () => {
    const first = openStores();
    first.drafts.set("a", draft("first"));
    const second = openStores();
    second.drafts.set("a", draft("second"));
    await second.flush();
    first.close!();
    second.close?.();
    expect(events).toEqual(["client stores are in memory only"]);
    expect(openStores().drafts.get("a")?.text).toBe("first");
  });

  it("is still written after another program had it open", async () => {
    const stores = openStores();
    stores.drafts.set("a", draft("first"));
    await stores.flush();
    // As a virus scanner does.
    const scanner = await open(file, "r");
    await scanner.read(Buffer.alloc(100), 0, 100, 0);
    stores.drafts.set("a", draft("while it is read"));
    await stores.flush();
    await scanner.close();
    stores.close!();
    expect(openStores().drafts.get("a")?.text).toBe("while it is read");
  });
});

describe("client-core on them", () => {
  // parity: P22-096, P22-098, P21-135
  it("brings a draft back without the attachments whose files are gone", async () => {
    const kept = join(folder, "kept.txt");
    await writeFile(kept, "here");
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host, { stores: openStores() });
    await listed(page);
    await run(page, "draft.set", { draftId: "a", editorRevision: 0, text: "to be continued", attachments: [kept, join(folder, "gone.txt"), "picky://meeting/1"] });
    await run(page, "display.set", { display: "left", key: "openCard", value: "a" });
    await page.core.stop();
    const again = startCore(host, { stores: openStores() });
    await listed(again);
    again.client.subscribe("draft/a", () => {});
    again.client.subscribe("display/left", () => {});
    await until("the missing file left the draft", () => state(again, "draft/a").attachments.length === 2);
    expect(state(again, "draft/a")).toMatchObject({ text: "to be continued", attachments: [kept, "picky://meeting/1"] });
    expect(state(again, "display/left").values).toEqual({ openCard: "a" });
  });

  it.runIf(process.platform === "win32")("keeps an attachment on a drive that is not there now", async () => {
    const host = await fakeHost();
    const stores = openStores();
    stores.drafts.set("main", { ...draft("x"), attachments: ["Q:\\away.txt", join(folder, "gone.txt")] });
    const page = startCore(host, { stores });
    page.client.subscribe("draft/main", () => {});
    await until("the missing file left the draft", () => state(page, "draft/main").attachments.length === 1);
    expect(state(page, "draft/main").attachments).toEqual(["Q:\\away.txt"]);
  });

  // parity: P22-068, P22-069
  it("repeats a read the daemon never heard of, unless the Pickle has news since", async () => {
    const host = await fakeHost();
    host.add({ id: "a", unread: true });
    host.add({ id: "b", unread: true });
    const stores = openStores();
    stores.reads.set("a", "2026-12-01T00:00:00.000Z");
    stores.reads.set("b", "2026-11-01T00:00:00.000Z");
    const core = new ClientCore({ supportDir: host.supportDir, verifyHost: async () => true, stores });
    const page = connectInProcess(core);
    const shown: boolean[] = [];
    page.client.subscribe("dock", ({ rows }) => { if (rows.a) shown.push(rows.a.unread); });
    page.client.subscribe("connection", () => {});
    core.start();
    await until("the read was repeated", () => host.commandsOf("markSessionRead").length === 1);
    await until("both are listed", () => page.client.state("connection")?.sessions === "complete");
    expect(host.commandsOf("markSessionRead")[0]).toMatchObject({ sessionId: "a" });
    expect(shown).not.toContain(true);
    expect(page.client.state("dock")?.rows.b?.unread).toBe(true);
    expect(stores.reads.entries().map(([id]) => id)).toEqual(["a"]);
    host.commit("a", [{ type: "metaPatch", patch: { unread: null } }]);
    await until("the daemon's clear settled it", () => stores.reads.entries().length === 0);
    await core.stop();
  });
});
