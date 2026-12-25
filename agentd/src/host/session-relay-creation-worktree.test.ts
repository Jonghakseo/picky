/**
 * A creation that asks for a new worktree (the dock's "start in a new worktree"): the Host makes the worktree before the Pickle's
 * child is asked, the child is given the worktree as its folder, and a creation that fails takes the worktree away again.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { PickleWorktree } from "../application/pickle-worktree.js";
import { FakeClient, FakeNetwork, FakeTopology, type FakeDaemon } from "./__tests__/session-testkit.js";
import type { CreationWorktreeGit } from "./creation-worktrees.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const PROTOCOL = "2026-08-25";

class FakeGit implements CreationWorktreeGit {
  readonly created: string[] = [];
  readonly removed: string[] = [];
  failure: Error | undefined;

  async create(repo: string): Promise<PickleWorktree> {
    if (this.failure) throw this.failure;
    this.created.push(repo);
    return { repoRoot: repo, path: `/worktrees/brave-otter-${this.created.length}`, branch: `brave-otter-${this.created.length}`, baseRef: "origin/main", warnings: [] };
  }

  async remove(worktree: PickleWorktree): Promise<void> {
    this.removed.push(worktree.path);
  }
}

let topology: FakeTopology;
let network: FakeNetwork;
let git: FakeGit;
let endpoint: SessionEndpoint;
let kid: FakeDaemon;
let client: FakeClient;
let send: (frame: object) => void;

beforeEach(async () => {
  topology = new FakeTopology();
  network = new FakeNetwork();
  network.addDaemon(1000);
  topology.setPrimary(1000);
  git = new FakeGit();
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), creationWorktrees: git, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
  client = new FakeClient();
  const connection = endpoint.connect(client);
  send = (frame) => connection.receive(JSON.stringify(frame));
  send({ id: "X", protocolVersion: PROTOCOL, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "desktop" });
  await network.quiesce();
  kid = network.addDaemon(2000);
});

const creation = (id: string, sessionId: string | undefined, fields: object = {}) => ({
  id, protocolVersion: PROTOCOL, type: "createEmptyPickleSession", ...(sessionId ? { sessionId } : {}), newWorktree: true,
  context: { id: `context-${id}`, source: "system", capturedAt: "2026-11-14T00:00:00.000Z", cwd: "/repos/product", screenshots: [], warnings: ["manualPickle=true"] },
  ...fields,
});
const received = () => kid.connections.flatMap((connection) => connection.frames).filter((frame) => frame.type === "createEmptyPickleSession");

async function expectLater(check: () => void): Promise<void> {
  const deadline = Date.now() + 2_000;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

function readyChild(sessionId: string): void {
  topology.readyChild(sessionId, 1, kid.port);
  endpoint.topologyChanged();
}

describe("a Pickle created in a new worktree", () => {
  // parity: P23-176
  it("gives the child the worktree as its folder, without the flag, and keeps the worktree once the child created the session", async () => {
    readyChild("new");
    kid.onReceive = (connection, frame) => {
      if (frame.type === "createEmptyPickleSession") connection.emit({ type: "ack", commandId: frame.id });
    };

    send(creation("c1", "new"));
    await expectLater(() => expect(client.framesOfType("ack").some((frame) => frame.commandId === "c1")).toBe(true));

    expect(git.created).toEqual(["/repos/product"]);
    expect(received()).toHaveLength(1);
    expect(received()[0]).toMatchObject({ id: "c1", sessionId: "new", context: { cwd: "/worktrees/brave-otter-1", warnings: ["manualPickle=true"] } });
    expect(received()[0]).not.toHaveProperty("newWorktree");
    expect(git.removed).toEqual([]);
  });

  it("removes the worktree when the child refuses the creation", async () => {
    readyChild("new");
    kid.onReceive = (connection, frame) => {
      if (frame.type === "createEmptyPickleSession") connection.emit({ type: "error", code: "bad_message", message: "no", commandId: frame.id });
    };

    send(creation("c1", "new"));
    await expectLater(() => expect(client.framesOfType("error").some((frame) => frame.commandId === "c1")).toBe(true));

    await expectLater(() => expect(git.removed).toEqual(["/worktrees/brave-otter-1"]));
  });

  it("removes the worktree when the connection closes while the child is still starting", async () => {
    topology.startChild("new", 1, kid.port);

    send(creation("c1", "new"));
    await expectLater(() => expect(git.created).toHaveLength(1));
    await network.quiesce();
    expect(received()).toEqual([]);
    endpoint.stop();

    await expectLater(() => expect(git.removed).toEqual(["/worktrees/brave-otter-1"]));
  });

  it("answers with git's reason and asks no daemon when the worktree cannot be made", async () => {
    readyChild("new");
    git.failure = new Error("Not a git repository: /repos/product");

    send(creation("c1", "new"));
    await expectLater(() => expect(client.framesOfType("error")).toHaveLength(1));

    expect(client.framesOfType("error")[0]).toMatchObject({ commandId: "c1", code: "pickleWorktreeFailed", message: "Not a git repository: /repos/product" });
    expect(received()).toEqual([]);
  });

  it("refuses a creation that names no session, and makes no worktree for it", async () => {
    send(creation("c1", undefined));
    await expectLater(() => expect(client.framesOfType("error")).toHaveLength(1));

    expect(client.framesOfType("error")[0]).toMatchObject({ commandId: "c1", code: "pickleWorktreeFailed" });
    expect(git.created).toEqual([]);
  });
});
