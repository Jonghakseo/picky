import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeHost, until } from "../testing/fake-host";
import { HostControl } from "./host-control";

let host: FakeHost;
let control: HostControl;
beforeEach(async () => {
  host = await FakeHost.start();
  control = new HostControl(host.supportDir, async () => true);
});
afterEach(async () => {
  vi.useRealTimers();
  await host.stop();
});

const CHILD = { sessionId: "a", generation: 2, port: 2, adopted: false };

// parity: P21-090
it.each([
  ["status", 5_000, () => control.status()],
  ["stop", 5_000, () => control.stop("run-1")],
  ["retire", 5_000, () => control.retire("run-1", "idle")],
  ["list", 10_000, () => control.releasePickle("a")],
  ["release", 20_000, () => {
    host.answer = (command, reply) => {
      if (command.type === "listPickleDaemons") reply({ type: "pickleDaemonList", commandId: command.id, children: [CHILD] });
      return "handled";
    };
    return control.releasePickle("a");
  }],
] as const)("a %s the Host never answers ends after %i ms", async (name, limitMs, ask) => {
  // The sockets go on with their own clock.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  host.answer = () => "handled";
  let ended: unknown;
  ask().then(() => { ended = "answered"; }, (error: unknown) => { ended = error; });
  const isSent = () => host.commands.length === (name === "release" ? 2 : 1);
  while (!isSent()) await new Promise((resolve) => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(limitMs - 1);
  expect(ended).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(ended).toMatchObject({ reason: "timeout" });
});

describe("a Host that leaves", () => {
  // parity: P21-091
  it("before its answer is out has done what it was asked to, and nothing else is taken for done", async () => {
    host.answer = () => {
      host.dropClients();
      return "handled";
    };
    await control.stop("run-1");
    await control.retire("run-1", "now");
    await expect(control.retire("run-1", "idle")).rejects.toMatchObject({ reason: "disconnected" });
    await expect(control.status()).rejects.toMatchObject({ reason: "disconnected" });
  });
});

// parity: P21-091
it("a newer Host's answer of an unknown type completes its command, except where the answer is what was asked for", async () => {
  host.answer = (command, reply) => {
    reply({ type: "somethingNew", commandId: "another command" });
    reply({ type: "somethingNew", commandId: command.id });
    return "handled";
  };
  await control.stop("run-1");
  await control.retire("run-1", "idle");
  await expect(control.status()).rejects.toMatchObject({ code: "noReply" });
  await until("each asked once", () => host.commands.length === 3);
});

// parity: P26-136
it("names the run that is meant, and a Host of another run on the port refuses", async () => {
  host.answer = (command, reply) => {
    reply({ type: "error", code: "hostRunMismatch", message: "another run", commandId: command.id });
    return "handled";
  };
  await expect(control.retire("run-0", "now")).rejects.toMatchObject({ code: "hostRunMismatch" });
  await expect(control.stop("run-0")).rejects.toMatchObject({ code: "hostRunMismatch" });
  expect(host.commands.map(({ type, runId, when }) => [type, runId, when])).toEqual([["retireHost", "run-0", "now"], ["stopHost", "run-0", undefined]]);
});
