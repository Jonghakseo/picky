/**
 * The Host holds a sleeping Pickle's cron session lease and hands it to the Pickle's next child. The cron package's delegate module is
 * the external boundary: `FakeCronPackage` keeps one lease record per Pi session the way that module and the extension use it (a live
 * owner blocks a claim, a reservation is adopted by the child's extension or removed), and acts as the daemon delivering to the lease.
 * Child starts and exits are driven by the test; `cron-session-lease-e2e.test.ts` runs them with real processes.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CRON_SESSION_RESERVATION_ENV, type CronSessionDelegateInfo } from "../domain/cron-session-delegate.js";
import { CronSessionDelegates, type CronSessionDelegateModule, type DelegatedSessionOwner } from "./cron-session-delegates.js";
import { readStoredSessionFile } from "./session-cwd.js";
import type { WakeOutcome } from "./scheduled-message-wake.js";

type Lease = { holder: "host" | "child" | "other"; state: "active" | "reserved"; reservation?: string };

/** One lease per Pi session, and the delegate module that claims it. */
class FakeCronPackage implements CronSessionDelegateModule {
  readonly leases = new Map<string, Lease>();
  private readonly deferred = new Map<string, () => void>();
  claims = 0;
  /** Lets a test hold a claim while something else happens (the module loads slowly). */
  gate?: Promise<void>;

  async claimDelegatedSessionOwner(options: { sessionId: string; onDeferred?: (delivery: { id: string }) => void }): Promise<DelegatedSessionOwner> {
    this.claims += 1;
    await this.gate;
    const existing = this.leases.get(options.sessionId);
    if (existing && existing.holder !== "host") throw Object.assign(new Error("busy"), { code: "busy" });
    const lease: Lease = { holder: "host", state: "active" };
    this.leases.set(options.sessionId, lease);
    this.deferred.set(options.sessionId, () => options.onDeferred?.({ id: "delivery" }));
    const leases = this.leases;
    const deferred = this.deferred;
    let stopped = false;
    return {
      get state() { return stopped ? "stopped" : lease.state; },
      async reserveForSuccessor() {
        lease.state = "reserved";
        lease.reservation = `reservation-${options.sessionId}`;
        deferred.delete(options.sessionId);
        return lease.reservation;
      },
      releaseReservation() {
        stopped = true;
        if (leases.get(options.sessionId) !== lease) return "adopted";
        leases.delete(options.sessionId);
        return "released";
      },
      async stop() {
        stopped = true;
        deferred.delete(options.sessionId);
        if (leases.get(options.sessionId) === lease) leases.delete(options.sessionId);
      },
    };
  }

  /** The daemon delivers to whoever holds the lease: the Host's delegate answers `deferred`. */
  deliver(piSessionId: string): "deferred" | "no host lease" {
    const notify = this.deferred.get(piSessionId);
    if (!notify || this.leases.get(piSessionId)?.state !== "active") return "no host lease";
    notify();
    return "deferred";
  }

  /** The cron extension in a starting child adopts the reservation from its environment. */
  adopt(piSessionId: string, environment: Record<string, string>): boolean {
    const lease = this.leases.get(piSessionId);
    if (!lease || lease.state !== "reserved" || environment[CRON_SESSION_RESERVATION_ENV] !== lease.reservation) return false;
    this.leases.set(piSessionId, { holder: "child", state: "active" });
    return true;
  }

  /** The child exited: its owner is provably dead, so the next claim replaces it. */
  childGone(piSessionId: string): void {
    if (this.leases.get(piSessionId)?.holder === "child") this.leases.delete(piSessionId);
  }
}

let appSupportDir: string;
let cron: FakeCronPackage;
let children: Set<string>;
let woken: string[];
let delegates: CronSessionDelegates;

beforeEach(async () => {
  appSupportDir = await mkdtemp(path.join(tmpdir(), "picky-cron-delegates-"));
  cron = new FakeCronPackage();
  children = new Set();
  woken = [];
  delegates = make();
  await storeSession("pickle-1", {});
});
afterEach(async () => {
  vi.useRealTimers();
  await delegates.stop();
  await rm(appSupportDir, { recursive: true, force: true });
});

function make(overrides: { wake?: (sessionId: string) => WakeOutcome } = {}): CronSessionDelegates {
  return new CronSessionDelegates({
    file: path.join(appSupportDir, "cron-session-delegates.json"),
    hasChild: (sessionId) => children.has(sessionId),
    readSession: (sessionId) => readStoredSessionFile(appSupportDir, sessionId),
    wake: overrides.wake ?? ((sessionId) => { woken.push(sessionId); return "starting"; }),
    loadModule: async () => cron,
    adoptionTimeoutMs: 60_000,
    claimRetryMs: 30_000,
  });
}

async function storeSession(sessionId: string, fields: Record<string, unknown>): Promise<void> {
  const home = path.join(appSupportDir, "sessions", sessionId);
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, `${sessionId}.json`), JSON.stringify({ id: sessionId, cwd: appSupportDir, ...fields }));
}

const info = (piSessionId = "pi-1"): CronSessionDelegateInfo => ({ modulePath: "/pkg/session-delegate.mjs", agentDir: "/agent", piSessionId, piSessionFile: `/agent/sessions/${piSessionId}.jsonl` });

/** The child asked to sleep, was approved, and exited. */
async function sleep(sessionId = "pickle-1", piSessionId = "pi-1"): Promise<void> {
  delegates.noteIdleRelease(sessionId, info(piSessionId));
  children.delete(sessionId);
  cron.childGone(piSessionId);
  await delegates.childExited(sessionId);
}

/** A child of the session starts the way the supervisor starts one: the environment first, then the process. */
async function startChild(sessionId = "pickle-1"): Promise<Record<string, string>> {
  const environment = await delegates.environmentForChild(sessionId);
  children.add(sessionId);
  return environment;
}

it("holds a sleeping Pickle's lease, wakes it for a delivery, and hands the lease to the child it starts", async () => {
  // While the child runs, its own bridge owns the session: the Host holds nothing.
  children.add("pickle-1");
  cron.leases.set("pi-1", { holder: "child", state: "active" });
  expect(delegates.holds("pickle-1")).toBe(false);

  await sleep();
  expect(cron.leases.get("pi-1")).toEqual({ holder: "host", state: "active" });

  expect(cron.deliver("pi-1")).toBe("deferred");
  await vi.waitFor(() => expect(woken).toEqual(["pickle-1"]));

  const environment = await startChild();
  expect(environment).toEqual({ [CRON_SESSION_RESERVATION_ENV]: "reservation-pi-1" });
  // Until the child adopts the reservation the daemon defers (no RPC process writes the file the child is about to open).
  expect(cron.leases.get("pi-1")?.state).toBe("reserved");
  expect(cron.adopt("pi-1", environment)).toBe(true);
  expect(cron.leases.get("pi-1")).toEqual({ holder: "child", state: "active" });

  // The awake child's own bridge takes the redelivery; the Host's delegate is out of the way.
  expect(cron.deliver("pi-1")).toBe("no host lease");

  // It sleeps again: the Host holds the lease again, and nothing of the earlier reservation is left behind.
  await sleep();
  expect(cron.leases.get("pi-1")).toEqual({ holder: "host", state: "active" });
  expect(cron.claims).toBe(2);
});

it("removes a reservation the child did not adopt when it exits, and holds the lease again while the Pickle sleeps", async () => {
  await sleep();
  await startChild();
  // The child ran without the cron extension (or failed before its runtime started) and exited.
  children.delete("pickle-1");
  await delegates.childExited("pickle-1");
  expect(cron.leases.get("pi-1")).toEqual({ holder: "host", state: "active" });
});

it("ends an unadopted reservation after the adoption window and takes the lease back when no child came", async () => {
  vi.useFakeTimers();
  await sleep();
  // The spawn failed before a process existed: there is no exit to wait for.
  await delegates.environmentForChild("pickle-1");
  expect(cron.leases.get("pi-1")?.state).toBe("reserved");
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.waitFor(() => expect(cron.leases.get("pi-1")).toEqual({ holder: "host", state: "active" }));
});

it("does not wake an archived or deleted Pickle, and lets the daemon resume it as before", async () => {
  await sleep();
  await storeSession("pickle-1", { archived: true });
  expect(cron.deliver("pi-1")).toBe("deferred");
  await vi.waitFor(() => expect(cron.leases.has("pi-1")).toBe(false));
  expect(woken).toEqual([]);
  // An archived Pickle's later exit takes no lease either.
  await delegates.childExited("pickle-1");
  expect(cron.leases.has("pi-1")).toBe(false);
});

it("drops the lease when the Pickle cannot get a child, so deliveries do not wait for one forever", async () => {
  await delegates.stop();
  delegates = make({ wake: () => "unavailable" });
  await sleep();
  cron.deliver("pi-1");
  await vi.waitFor(() => expect(cron.leases.has("pi-1")).toBe(false));
});

it("never takes a lease another owner holds, and tries again later", async () => {
  vi.useFakeTimers();
  delegates.noteIdleRelease("pickle-1", info());
  // The daemon's RPC run (or a terminal Pi) got the session first.
  cron.leases.set("pi-1", { holder: "other", state: "active" });
  await delegates.childExited("pickle-1");
  expect(cron.leases.get("pi-1")?.holder).toBe("other");
  cron.leases.delete("pi-1");
  await vi.advanceTimersByTimeAsync(30_000);
  await vi.waitFor(() => expect(cron.leases.get("pi-1")).toEqual({ holder: "host", state: "active" }));
});

it("hands the lease to a child that starts while the claim is still loading the module", async () => {
  let open!: () => void;
  cron.gate = new Promise((resolve) => { open = resolve; });
  delegates.noteIdleRelease("pickle-1", info());
  const claiming = delegates.childExited("pickle-1");
  const starting = startChild();
  open();
  await claiming;
  expect(await starting).toEqual({ [CRON_SESSION_RESERVATION_ENV]: "reservation-pi-1" });
  expect(cron.adopt("pi-1", { [CRON_SESSION_RESERVATION_ENV]: "reservation-pi-1" })).toBe(true);
});

it("gives every lease back when the Host stops, and takes none for the children that exit with it", async () => {
  await storeSession("pickle-2", {});
  await sleep("pickle-1", "pi-1");
  await sleep("pickle-2", "pi-2");
  expect([...cron.leases.keys()].sort()).toEqual(["pi-1", "pi-2"]);
  await delegates.stop();
  expect(cron.leases.size).toBe(0);
  await delegates.childExited("pickle-1");
  expect(cron.leases.size).toBe(0);
});

it("holds the leases of Pickles that slept across a Host restart, but not of a Pickle that is gone", async () => {
  await storeSession("pickle-2", {});
  await sleep("pickle-1", "pi-1");
  delegates.noteIdleRelease("pickle-2", info("pi-2"));
  await delegates.stop();
  await rm(path.join(appSupportDir, "sessions", "pickle-2"), { recursive: true });

  delegates = make();
  await delegates.start();
  expect([...cron.leases.keys()]).toEqual(["pi-1"]);
});

it("leaves a Pickle whose runtime has no cron bridge alone", async () => {
  delegates.noteIdleRelease("pickle-1", undefined);
  await delegates.childExited("pickle-1");
  expect(cron.claims).toBe(0);
});

it("stops holding the lease once a woken child reports no delegate, so a Pickle that cannot take the delivery is resumed by the daemon", async () => {
  await sleep();
  cron.deliver("pi-1");
  await vi.waitFor(() => expect(woken).toEqual(["pickle-1"]));
  expect(cron.adopt("pi-1", await startChild())).toBe(true);
  // The child's runtime went away right after it adopted the lease (a Pickle whose last turn failed): its bridge drained, and its
  // idle release request carries no delegate.
  delegates.noteIdleRelease("pickle-1", undefined);
  children.delete("pickle-1");
  cron.childGone("pi-1");
  await delegates.childExited("pickle-1");
  expect(cron.leases.has("pi-1")).toBe(false);
  expect(cron.deliver("pi-1")).toBe("no host lease");
});
