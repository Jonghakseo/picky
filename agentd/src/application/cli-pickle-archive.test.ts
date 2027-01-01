import { describe, expect, it, vi } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { ControlFailure } from "./async-control-coordinator.js";
import { ARCHIVE_MODE_REQUIRED_MESSAGE, ARCHIVE_UNSUPPORTED_MESSAGE, archivePickleForCli, type CliArchiveOwner } from "./cli-pickle-archive.js";

const session = (extra: Partial<PickyAgentSession> = {}): PickyAgentSession => ({
  id: "s1", title: "S", status: "running", createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:00.000Z",
  logs: [], tools: [], artifacts: [], changedFiles: [], ...extra,
});

type Context = Partial<ReturnType<CliArchiveOwner["asyncControls"]["context"]>>;

function owner(options: { session?: PickyAgentSession; context?: Context; setSessionArchived?: CliArchiveOwner["setSessionArchived"] } = {}): CliArchiveOwner & { archive: ReturnType<typeof vi.fn> } {
  const archive = vi.fn(options.setSessionArchived ?? (async (id: string, archived: boolean) => session({ id, archived })));
  const context = { requiresArchiveChoice: false, noRuntimeOwner: false, tracking: "ready", expectedProviders: ["p"], readyProviders: ["p"], ...options.context } as ReturnType<CliArchiveOwner["asyncControls"]["context"]>;
  return {
    get: () => options.session,
    runsInChild: () => false,
    asyncControls: { attachSettledOwner: async () => undefined, context: () => context },
    setSessionArchived: archive as unknown as CliArchiveOwner["setSessionArchived"],
    archive,
  };
}

const tracked = (extra: Partial<PickyAgentSession> = {}) => session({ asyncWorkSummary: { workRevision: 1 } as PickyAgentSession["asyncWorkSummary"], ...extra });

describe("pickle-archive as the daemon that holds the Pickle answers it", () => {
  it("asks for the continue-or-stop choice of a tracked Pickle that needs one, and archives it once the choice is made", async () => {
    const needsChoice = owner({ session: tracked(), context: { requiresArchiveChoice: true } });

    await expect(archivePickleForCli(needsChoice, "s1", true, undefined, "r1")).rejects.toThrow(ARCHIVE_MODE_REQUIRED_MESSAGE);
    expect(needsChoice.archive).not.toHaveBeenCalled();
    await expect(archivePickleForCli(needsChoice, "s1", true, "continue", "r2")).resolves.toMatchObject({ archived: true });
  });

  it("refuses to stop work its owner does not cover, but still archives it with the choice to continue", async () => {
    const uncovered = owner({ session: tracked(), context: { tracking: "unsupported", readyProviders: [] } });

    await expect(archivePickleForCli(uncovered, "s1", true, "stopThenArchive", "r1")).rejects.toThrow(ARCHIVE_UNSUPPORTED_MESSAGE);
    await expect(archivePickleForCli(uncovered, "s1", true, undefined, "r2")).rejects.toThrow(ARCHIVE_UNSUPPORTED_MESSAGE);
    expect(uncovered.archive).not.toHaveBeenCalled();
    await expect(archivePickleForCli(uncovered, "s1", true, "continue", "r3")).resolves.toMatchObject({ archived: true });
  });

  it("needs no choice for a Pickle with no runtime owner, an untracked one, or a restore", async () => {
    const noOwner = owner({ session: tracked(), context: { noRuntimeOwner: true, requiresArchiveChoice: true, tracking: "unsupported" } });
    const plain = owner({ session: session() });
    const restore = owner({ session: tracked({ archived: true }), context: { requiresArchiveChoice: true } });

    await expect(archivePickleForCli(noOwner, "s1", true, undefined, "r1")).resolves.toMatchObject({ archived: true });
    await expect(archivePickleForCli(plain, "s1", true, undefined, "r2")).resolves.toMatchObject({ archived: true });
    await expect(archivePickleForCli(restore, "s1", false, undefined, "r3")).resolves.toMatchObject({ archived: false });
  });

  it("leaves a Pickle that is already in the state asked for alone: no choice, no write, and the archive time does not move", async () => {
    const archivedAlready = owner({ session: tracked({ archived: true, archivedAt: "2026-05-03T00:00:00.000Z" }), context: { requiresArchiveChoice: true } });
    const visibleAlready = owner({ session: tracked({ archived: false }) });

    await expect(archivePickleForCli(archivedAlready, "s1", true, undefined, "r1")).resolves.toMatchObject({ archived: true, archivedAt: "2026-05-03T00:00:00.000Z" });
    await expect(archivePickleForCli(visibleAlready, "s1", false, undefined, "r2")).resolves.toMatchObject({ archived: false });
    expect(archivedAlready.archive).not.toHaveBeenCalled();
    expect(visibleAlready.archive).not.toHaveBeenCalled();
  });

  it("writes down a restore of a Pickle that has no archive record, so an archive only the app remembers ends", async () => {
    const unrecorded = owner({ session: session() });

    await expect(archivePickleForCli(unrecorded, "s1", false, undefined, "r1")).resolves.toMatchObject({ archived: false });
    expect(unrecorded.archive).toHaveBeenCalledWith("s1", false, undefined, "r1");
  });

  it("tries a stale archive again with the same choice under a new request id, three attempts in all, and never without a choice", async () => {
    let calls = 0;
    const flaky = owner({ session: tracked(), setSessionArchived: async (id, archived) => {
      calls += 1;
      if (calls < 3) throw new ControlFailure("stale", "Async work changed before operation commit");
      return session({ id, archived });
    } });

    await expect(archivePickleForCli(flaky, "s1", true, "stopThenArchive", "r1")).resolves.toMatchObject({ archived: true });
    expect(flaky.archive.mock.calls.map((call) => call[3])).toEqual(["r1", "r1:retry2", "r1:retry3"]);

    const alwaysStale = owner({ session: tracked(), setSessionArchived: async () => { throw new ControlFailure("stale", "Async work changed during archive confirmation"); } });
    await expect(archivePickleForCli(alwaysStale, "s1", true, "continue", "r2")).rejects.toThrow("Async work changed during archive confirmation");
    expect(alwaysStale.archive).toHaveBeenCalledTimes(3);

    const noChoice = owner({ session: session(), setSessionArchived: async () => { throw new ControlFailure("stale", "Async work changed"); } });
    await expect(archivePickleForCli(noChoice, "s1", true, undefined, "r3")).rejects.toThrow("Async work changed");
    expect(noChoice.archive).toHaveBeenCalledTimes(1);
  });

  it("prints the owner's own refusal that a choice appeared meanwhile as the choice message", async () => {
    const racing = owner({ session: session(), setSessionArchived: async () => { throw new ControlFailure("rejected", "Archive choice required: async work is no longer quiescent"); } });

    await expect(archivePickleForCli(racing, "s1", true, undefined, "r1")).rejects.toThrow(ARCHIVE_MODE_REQUIRED_MESSAGE);
  });
});
