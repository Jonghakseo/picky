import { describe, expect, it } from "vitest";
import { childDaemonId, PRIMARY_DAEMON, SessionDirectory } from "./session-directory.js";

const child1 = childDaemonId("s1", 1);
const child2 = childDaemonId("s1", 2);

function frame(daemon: string, owner: string, epoch: string, revision: number, baseRevision?: number) {
  return { daemon, owner, sessionId: "s1", epoch, revision, ...(baseRevision === undefined ? {} : { baseRevision }) };
}

describe("SessionDirectory revisions", () => {
  it("never moves a client revision backwards across child, primary, and a respawned child", () => {
    const directory = new SessionDirectory("host-test");
    const seen: number[] = [];
    const take = (admitted: { revision: number } | undefined) => {
      expect(admitted).toBeDefined();
      seen.push(admitted?.revision ?? -1);
    };
    // Each daemon numbers from its own store: the child ends at 7, the primary restarts the count at 3.
    take(directory.admit(frame(child1, child1, "c-e1", 5)));
    take(directory.admit(frame(child1, child1, "c-e1", 7)));
    take(directory.admit(frame(PRIMARY_DAEMON, PRIMARY_DAEMON, "p-e1", 3)));
    take(directory.admit(frame(PRIMARY_DAEMON, PRIMARY_DAEMON, "p-e1", 4)));
    // A respawned child reuses the epoch string and starts low again.
    take(directory.admit(frame(child2, child2, "c-e1", 1)));
    take(directory.admit(frame(child2, child2, "c-e1", 2)));
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("rebases an owner that comes back, so its snapshot is newer than the other owner's last frame", () => {
    const directory = new SessionDirectory("host-test");
    const primaryFirst = directory.admit(frame(PRIMARY_DAEMON, PRIMARY_DAEMON, "p-e1", 5));
    // A child takes the session and runs far ahead.
    directory.admit(frame(child1, child1, "c-e1", 1));
    const childLast = directory.admit(frame(child1, child1, "c-e1", 10));
    // The child is released; the primary, which numbered the session only up to 6, owns it again.
    const primaryBack = directory.admit(frame(PRIMARY_DAEMON, PRIMARY_DAEMON, "p-e1", 6));
    const primaryNext = directory.admit(frame(PRIMARY_DAEMON, PRIMARY_DAEMON, "p-e1", 7, 6));
    expect(primaryFirst?.revision).toBeLessThan(childLast?.revision ?? 0);
    // A client drops a snapshot whose revision is below the one it holds (PickySessionRevisionCursor).
    expect(primaryBack?.revision).toBeGreaterThan(childLast?.revision ?? Infinity);
    expect(primaryNext).toEqual({ revision: (primaryBack?.revision ?? 0) + 1, baseRevision: primaryBack?.revision });
  });

  it("maps a transaction's base and revision with its segment's offset", () => {
    const directory = new SessionDirectory("host-test");
    expect(directory.admit(frame(child1, child1, "c-e1", 5))).toEqual({ revision: 6 });
    expect(directory.admit(frame(child1, child1, "c-e1", 6, 5))).toEqual({ revision: 7, baseRevision: 6 });
    // The primary's first frame fixes its offset to the highest revision forwarded so far, plus one.
    expect(directory.admit(frame(PRIMARY_DAEMON, PRIMARY_DAEMON, "p-e1", 1))).toEqual({ revision: 9 });
    // The same frames keep the primary's offset; the child owning the session again is rebased above them.
    expect(directory.admit(frame(PRIMARY_DAEMON, PRIMARY_DAEMON, "p-e1", 2, 1))).toEqual({ revision: 10, baseRevision: 9 });
    expect(directory.admit(frame(child1, child1, "c-e1", 7, 6))).toEqual({ revision: 18, baseRevision: 17 });
  });

  it("starts a new session at offset 1", () => {
    const directory = new SessionDirectory("host-test");
    expect(directory.admit({ daemon: PRIMARY_DAEMON, owner: PRIMARY_DAEMON, sessionId: "new", epoch: "p-e1", revision: 0 })).toEqual({ revision: 1 });
  });

  it("drops a frame from a daemon that is not the owner and does not fix its offset", () => {
    const directory = new SessionDirectory("host-test");
    expect(directory.admit(frame(PRIMARY_DAEMON, child1, "p-e1", 9))).toBeUndefined();
    expect(directory.presentSessionIds()).toEqual([]);
    expect(directory.admit(frame(child1, child1, "c-e1", 1))).toEqual({ revision: 2 });
    expect(directory.presentSessionIds()).toEqual(["s1"]);
  });
});

/** The completion's registration went out after every report so far, and its connection reported nothing since. */
function registeredNow(directory: SessionDirectory) {
  return { registeredAfter: directory.reportSequence(), reportedOnConnection: new Set<string>() };
}

describe("SessionDirectory removal", () => {
  const ownerIs = (owner: string) => () => owner;

  it("counts an omitted session only if its report came before the registration or on the completion's own connection", () => {
    const directory = new SessionDirectory("host-test");
    const registeredAfter = directory.reportSequence();
    // Read after the registration went out: "late" on another connection, "own" on the completing one.
    directory.admit({ daemon: child1, owner: child1, sessionId: "late", epoch: "c-e1", revision: 0 });
    directory.admit({ daemon: child1, owner: child1, sessionId: "own", epoch: "c-e1", revision: 0 });
    const removed = directory.applyCompletion({
      daemon: child1,
      epoch: "c-e1",
      sessionIds: [],
      ownerOf: ownerIs(child1),
      registeredAfter,
      reportedOnConnection: new Set(["own"]),
    });
    expect(removed).toEqual(["own"]);
    expect(directory.presentSessionIds()).toEqual(["late"]);
  });

  it("removes a session the owner reported at the same epoch and then omitted", () => {
    const directory = new SessionDirectory("host-test");
    directory.admit({ daemon: PRIMARY_DAEMON, owner: PRIMARY_DAEMON, sessionId: "a", epoch: "p-e1", revision: 1 });
    directory.admit({ daemon: PRIMARY_DAEMON, owner: PRIMARY_DAEMON, sessionId: "b", epoch: "p-e1", revision: 1 });
    expect(directory.applyCompletion({ daemon: PRIMARY_DAEMON, epoch: "p-e1", sessionIds: ["a"], ownerOf: ownerIs(PRIMARY_DAEMON), ...registeredNow(directory) })).toEqual(["b"]);
    expect(directory.presentSessionIds()).toEqual(["a"]);
  });

  it("never removes a session the daemon did not report at that epoch", () => {
    const directory = new SessionDirectory("host-test");
    directory.admit({ daemon: PRIMARY_DAEMON, owner: PRIMARY_DAEMON, sessionId: "a", epoch: "p-e1", revision: 1 });
    expect(directory.applyCompletion({ daemon: PRIMARY_DAEMON, epoch: "p-e2", sessionIds: [], ownerOf: ownerIs(PRIMARY_DAEMON), ...registeredNow(directory) })).toEqual([]);
    expect(directory.presentSessionIds()).toEqual(["a"]);
  });

  it("never removes a session the completing daemon does not own", () => {
    const directory = new SessionDirectory("host-test");
    directory.admit({ daemon: child1, owner: child1, sessionId: "s1", epoch: "c-e1", revision: 1 });
    directory.admit({ daemon: PRIMARY_DAEMON, owner: child1, sessionId: "s1", epoch: "p-e1", revision: 1 });
    expect(directory.applyCompletion({ daemon: PRIMARY_DAEMON, epoch: "p-e1", sessionIds: [], ownerOf: ownerIs(child1), ...registeredNow(directory) })).toEqual([]);
    expect(directory.presentSessionIds()).toEqual(["s1"]);
  });

  it("lets a dropped report count once the reporter becomes the owner", () => {
    const directory = new SessionDirectory("host-test");
    directory.admit({ daemon: child1, owner: child1, sessionId: "s1", epoch: "c-e1", revision: 1 });
    directory.admit({ daemon: PRIMARY_DAEMON, owner: child1, sessionId: "s1", epoch: "p-e1", revision: 1 });
    // The child exited: the primary owns s1 and its next bootstrap omits it.
    expect(directory.applyCompletion({ daemon: PRIMARY_DAEMON, epoch: "p-e1", sessionIds: [], ownerOf: ownerIs(PRIMARY_DAEMON), ...registeredNow(directory) })).toEqual(["s1"]);
  });

  it("does not let a respawned child's empty completion remove what only its predecessor reported", () => {
    const directory = new SessionDirectory("host-test");
    directory.admit({ daemon: child1, owner: child1, sessionId: "s1", epoch: "c-e1", revision: 1 });
    expect(directory.applyCompletion({ daemon: child2, epoch: "c-e1", sessionIds: [], ownerOf: ownerIs(child2), ...registeredNow(directory) })).toEqual([]);
    expect(directory.presentSessionIds()).toEqual(["s1"]);
  });
});

describe("SessionDirectory pins", () => {
  const completion = (sessionIds: string[]) => ({
    daemon: PRIMARY_DAEMON,
    epoch: "p-e1",
    sessionIds,
    ownerOf: () => PRIMARY_DAEMON,
    registeredAfter: Number.POSITIVE_INFINITY,
    reportedOnConnection: new Set<string>(),
  });

  it("keeps a pinned session through a completion that omits it, and removes it after the pin lifts", () => {
    const directory = new SessionDirectory("host-test");
    directory.admit(frame(PRIMARY_DAEMON, PRIMARY_DAEMON, "p-e1", 1));
    directory.pin("s1");
    expect(directory.applyCompletion(completion([]))).toEqual([]);
    expect(directory.presentSessionIds()).toEqual(["s1"]);

    directory.unpin("s1");
    expect(directory.applyCompletion(completion([]))).toEqual(["s1"]);
    expect(directory.presentSessionIds()).toEqual([]);
  });

  it("still removes a pinned session that was deleted for good", () => {
    const directory = new SessionDirectory("host-test");
    directory.admit(frame(PRIMARY_DAEMON, PRIMARY_DAEMON, "p-e1", 1));
    directory.pin("s1");
    expect(directory.removeSession("s1")).toBe(true);
    expect(directory.presentSessionIds()).toEqual([]);
    expect(directory.isPinned("s1")).toBe(false);
  });
});
