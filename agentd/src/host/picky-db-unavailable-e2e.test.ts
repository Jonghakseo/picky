/**
 * A `picky.db` the Host cannot open must not take the Host down (docs/inbox-plan.md): sessions are the product, the mailbox and the
 * alarms are not. A real Host (mock runtime) is started over a file that is not a database; it listens, accepts a client that asks
 * for the mailbox, creates a Pickle, and leaves the file as it found it.
 */
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contextPacket, startRealHost, type RealHost } from "./__tests__/real-host.js";
import { pickyDatabasePath } from "./picky-db.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

describe("a Host whose picky.db cannot be opened", () => {
  it("still serves sessions, answers mailbox, alarm, and meeting commands with their own unavailable error, and does not touch the file", async () => {
    const garbage = Buffer.from("this is not a SQLite database, only text that is long enough to look like a file ".repeat(8));
    host = await startRealHost({ seed: async (dir) => {
      await mkdir(join(dir, "Host"), { recursive: true });
      await writeFile(pickyDatabasePath(dir), garbage);
    } });
    expect(host.output()).toContain("picky.db unavailable");

    const client = await host.open();
    // `inbox` is the Host's own capability: it is taken off the registration even when the Host cannot serve it.
    expect((await client.request({ type: "registerAppCapabilities", capabilities: ["inbox", "sessionProjectionV2"], profile: "core" }, 60_000)).type).toBe("ack");
    expect(client.frames.some((frame) => frame.type === "inboxSnapshot")).toBe(false);

    // The Host owns both command families, so it says what is wrong itself instead of a daemon answering with a schema error.
    expect(await client.requestRaw({ type: "listInboxItems" })).toMatchObject({ type: "error", code: "inboxUnavailable" });
    expect(await client.requestRaw({ type: "listAlarms" })).toMatchObject({ type: "error", code: "alarmsUnavailable" });
    expect(await client.requestRaw({ type: "listMeetings" })).toMatchObject({ type: "error", code: "meetingsUnavailable" });
    expect(await client.requestRaw({ type: "getLocalCalendarEvent", eventId: "picky:1" })).toMatchObject({ type: "error", code: "localCalendarUnavailable" });

    const sessionId = "session-without-picky-db";
    expect((await client.request({ type: "createEmptyPickleSession", sessionId, context: contextPacket("context-1", host.supportDir) }, 120_000)).type).toBe("ack");
    expect(client.frames.some((frame) => frame.type === "sessionProjectionSnapshot" && frame.sessionId === sessionId)).toBe(true);

    expect(await readFile(pickyDatabasePath(host.supportDir))).toEqual(garbage);
  }, 300_000);
});
