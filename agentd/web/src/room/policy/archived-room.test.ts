import { describe, expect, it } from "vitest";

import type { RemoteCommand } from "../../../../src/remote/protocol";
import { ArchiveToggle, showsRestoreBar } from "./archived-room";

function deferred(): { promise: Promise<boolean>; resolve: (ok: boolean) => void } {
  let resolve: (ok: boolean) => void = () => {};
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("an archived Pickle's room", () => {
  it("asks for a restore instead of offering the composer, until the room is active again", () => {
    expect(showsRestoreBar({ kind: "pickle", archived: true })).toBe(true);
    expect(showsRestoreBar({ kind: "pickle", archived: false })).toBe(false);
  });

  it("never asks the Picky room for a restore", () => {
    expect(showsRestoreBar({ kind: "main", archived: true })).toBe(false);
  });
});

describe("pressing Restore", () => {
  it("sends one restore, and nothing for a second press while the first waits", async () => {
    const sent: RemoteCommand[] = [];
    const busy: boolean[] = [];
    const reply = deferred();
    const toggle = new ArchiveToggle((command) => {
      sent.push(command);
      return reply.promise;
    }, (value) => busy.push(value));

    const first = toggle.press({ id: "pickle-1", archived: true });
    const second = toggle.press({ id: "pickle-1", archived: true });
    expect(await second).toBe("busy");
    expect(sent).toEqual([{ type: "session.archive", sessionId: "pickle-1", archived: false }]);
    expect(busy).toEqual([true]);

    reply.resolve(true);
    expect(await first).toEqual({ ok: true, archiving: false });
    expect(busy).toEqual([true, false]);
  });

  it("can be pressed again after a failed restore", async () => {
    const sent: RemoteCommand[] = [];
    let answer = false;
    const toggle = new ArchiveToggle(async (command) => {
      sent.push(command);
      return answer;
    });

    expect(await toggle.press({ id: "pickle-1", archived: true })).toEqual({ ok: false, archiving: false });
    answer = true;
    expect(await toggle.press({ id: "pickle-1", archived: true })).toEqual({ ok: true, archiving: false });
    expect(sent).toHaveLength(2);
  });

  it("archives an active room with the same path", async () => {
    const sent: RemoteCommand[] = [];
    const toggle = new ArchiveToggle(async (command) => {
      sent.push(command);
      return true;
    });
    expect(await toggle.press({ id: "pickle-1", archived: false })).toEqual({ ok: true, archiving: true });
    expect(sent).toEqual([{ type: "session.archive", sessionId: "pickle-1", archived: true }]);
  });
});
