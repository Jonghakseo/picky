import { mkdtemp, rm, readdir } from "node:fs/promises";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectPrivateToUser } from "../__tests__/private-path.js";
import { RegistryStore, backgroundRespawnRecords, isAdoptable, registryEntries, registryPath, respawnRecordsFor, type RegistryState } from "./registry.js";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "picky-host-registry-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const state: RegistryState = {
  hostPid: 100,
  parentPid: 200,
  primary: { pid: 101, port: 17631, ready: false },
  // The second child was still starting: it has a pid and no port yet.
  children: [{ sessionId: "s1", cwd: "/work", pid: 102, port: 5000, generation: 3 }, { sessionId: "s2", cwd: "/work", pid: 103, generation: 1 }],
  generations: { s1: 3, s2: 1, gone: 7 },
};

describe("daemon registry", () => {
  it("gives the next Host the daemons this one could not decide about", () => {
    const store = new RegistryStore(registryPath(root));
    const undecided = { role: "child" as const, sessionId: "s1", cwd: "/w", pid: 12, port: 5001, generation: 2, buildId: "b", controlId: "name" };
    store.write({ hostPid: 1, children: [], generations: {}, undecided: [undecided] });
    expect(registryEntries(store.read() as RegistryState)).toEqual([undecided]);
  });

  it("round-trips a snapshot through <appSupport>/Host/daemons.json with private permissions", async () => {
    const file = registryPath(root);
    expect(file).toBe(path.join(root, "Host", "daemons.json"));
    const store = new RegistryStore(file);
    store.write(state);
    expect(store.read()).toEqual(state);
    expectPrivateToUser(file);
    expectPrivateToUser(path.dirname(file));
  });

  it("replaces the file atomically and leaves no temporary file behind", async () => {
    const file = registryPath(root);
    const store = new RegistryStore(file);
    store.write(state);
    store.write({ ...state, children: [] });
    expect(store.read()?.children).toEqual([]);
    expect(await readdir(path.dirname(file))).toEqual(["daemons.json"]);
  });

  it("holds no secrets", () => {
    const file = registryPath(root);
    new RegistryStore(file).write(state);
    expect(readFileSync(file, "utf8")).not.toMatch(/token/i);
  });

  it("reads a missing file as nothing to adopt", () => {
    expect(new RegistryStore(registryPath(root)).read()).toBeUndefined();
  });

  it("reads a corrupt or malformed file as nothing to adopt", () => {
    const file = registryPath(root);
    mkdirSync(path.dirname(file), { recursive: true });
    const store = new RegistryStore(file);
    writeFileSync(file, "{ not json");
    expect(store.read()).toBeUndefined();
    writeFileSync(file, JSON.stringify({ version: 1, hostPid: 1, children: [{ sessionId: "s", pid: "x" }], generations: {} }));
    expect(store.read()).toBeUndefined();
    writeFileSync(file, JSON.stringify({ version: 2, hostPid: 1, children: [], generations: {} }));
    expect(store.read()).toBeUndefined();
  });

  it("lists the primary first, then each child, including one that has no port yet", () => {
    expect(registryEntries(state).map((entry) => entry.role)).toEqual(["primary", "child", "child"]);
    expect(registryEntries(state).filter(isAdoptable)).toHaveLength(2);
  });

  it("keeps the sessions a child was spawned for, and reads a file written without them", () => {
    const file = registryPath(root);
    const store = new RegistryStore(file);
    const withRecords: RegistryState = { ...state, childSessions: { s1: { cwd: "/work" } } };
    store.write(withRecords);
    expect(store.read()).toEqual(withRecords);
    writeFileSync(file, JSON.stringify({ version: 1, hostPid: 1, children: [], generations: {} }));
    expect(store.read()).toEqual({ hostPid: 1, children: [], generations: {} });
  });

  it("reads a file an earlier Host wrote with launch values, which the Host no longer records", () => {
    const file = registryPath(root);
    new RegistryStore(file).write(state); // creates the folder
    writeFileSync(file, JSON.stringify({ version: 1, hostPid: 1, children: [], generations: {}, childSessions: { s1: { cwd: "/work" } }, launch: { piCodingAgentDir: "/pi", archivedPickleAutoDelete: true } }));
    expect(new RegistryStore(file).read()).toEqual({ hostPid: 1, children: [], generations: {}, childSessions: { s1: { cwd: "/work" } } });
  });

  it("offers a restarted Host the spawn records of its own app run only, and none for another run's id, a missing id, or a pid match alone", () => {
    const withRecords: RegistryState = { ...state, appRunId: "run-a", childSessions: { s1: { cwd: "/work" } } };
    expect(respawnRecordsFor(withRecords, "run-a")).toEqual({ childSessions: withRecords.childSessions });
    expect(respawnRecordsFor(withRecords, "run-b")).toEqual({});
    expect(respawnRecordsFor(withRecords, undefined)).toEqual({});
    expect(respawnRecordsFor(undefined, "run-a")).toEqual({});
    // A registry written without a run id (an older Host, or a Host that was given none) never matches, not even another Host without one.
    const withoutRunId: RegistryState = { ...withRecords, appRunId: undefined };
    expect(respawnRecordsFor(withoutRunId, "run-a")).toEqual({});
    expect(respawnRecordsFor(withoutRunId, undefined)).toEqual({});
  });

  it("offers a background Host the spawn records of a background Host of its own build only", () => {
    const background: RegistryState = { ...state, hostLifetime: "background", hostBuildId: "build-a", childSessions: { s1: { cwd: "/work" } } };
    expect(backgroundRespawnRecords(background, "build-a")).toEqual({ childSessions: background.childSessions });
    expect(backgroundRespawnRecords(background, "build-b")).toEqual({});
    expect(backgroundRespawnRecords({ ...background, hostLifetime: "app" }, "build-a")).toEqual({});
    expect(backgroundRespawnRecords(undefined, "build-a")).toEqual({});
  });

  it("keeps the app run id in the file", () => {
    const store = new RegistryStore(registryPath(root));
    store.write({ ...state, appRunId: "run-a" });
    expect(store.read()?.appRunId).toBe("run-a");
  });
});
