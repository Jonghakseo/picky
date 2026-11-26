import { describe, expect, it } from "vitest";
import { normalizeOpenTarget, OpenTargetError, registerMainCommands } from "./main-cli.js";
import { runFakeCli, session, sessionHandlers, type FakeHandler } from "./__tests__/fake-cli-deps.js";
import { PickyCliServerError } from "./ws-client.js";

describe("normalizeOpenTarget", () => {
  it("turns what was typed into the picky:// link the app is sent", () => {
    expect(normalizeOpenTarget(undefined)).toEqual({ kind: "link", link: "picky://hub" });
    expect(normalizeOpenTarget("meetings")).toEqual({ kind: "link", link: "picky://hub/meetings" });
    expect(normalizeOpenTarget("settings/voice")).toEqual({ kind: "link", link: "picky://settings/voice" });
    expect(normalizeOpenTarget("hub/vault")).toEqual({ kind: "link", link: "picky://hub/vault" });
    expect(normalizeOpenTarget("meeting/m 1?t=12:30".replace(" ", "%20"))).toEqual({ kind: "link", link: "picky://meeting/m%201?t=12:30" });
    expect(normalizeOpenTarget("inbox/it#1")).toEqual({ kind: "link", link: "picky://inbox/it%231" });
    expect(normalizeOpenTarget("picky://pickle/p-1")).toEqual({ kind: "link", link: "picky://pickle/p-1" });
  });

  it("leaves a Pickle to be found by id, latest, or title", () => {
    expect(normalizeOpenTarget("pickle/latest")).toEqual({ kind: "pickle", reference: "latest" });
    expect(normalizeOpenTarget("pickle/Release audit")).toEqual({ kind: "pickle", reference: "Release audit" });
  });

  it("refuses text with spaces, a query on anything but a meeting, and nested paths", () => {
    for (const raw of ["two words", "inbox/a?t=1:00", "meeting/a?x=1", "settings/a/b", "picky://hub/a b", "../etc"]) {
      expect(() => normalizeOpenTarget(raw), raw).toThrow(OpenTargetError);
    }
  });
});

describe("picky open", () => {
  const caller = { bindingId: "b", sessionId: "p-1", piSessionId: "pi-1", generation: 0 };
  const insidePickle = { PICKY_CLI_CONTEXT: JSON.stringify(caller), PI_SESSION_ID: "pi-1" };
  const identity = (remote: boolean): FakeHandler => () => ({
    type: "cliIdentity",
    identity: { schemaVersion: 1, kind: "pickle", id: "p-1", name: "P", status: "running", cwd: null, createdAt: null, group: null, ...(remote ? { remote: true } : {}) },
  });
  const opened: FakeHandler = (frame) => ({ type: "appControlResult", action: frame.action, handledBy: "app" });
  const handlers = { ...sessionHandlers([session({ id: "p-1", title: "Release audit" })]), runAppControl: opened };

  it("opens a Pickle by title as its picky://pickle link", async () => {
    const result = await runFakeCli(registerMainCommands, ["open", "pickle/release audit"], handlers);
    expect(result.frames.at(-1)).toEqual({ type: "runAppControl", action: "open", target: "picky://pickle/p-1" });
    expect(result.out).toBe("Opened picky://pickle/p-1\n");
  });

  it("refuses a request that began on the phone, or one whose origin cannot be confirmed, without opening anything", async () => {
    const remote = await runFakeCli(registerMainCommands, ["open", "meetings"], { ...handlers, whoami: identity(true) }, { env: insidePickle });
    expect(remote.failure?.code).toBe(1);
    const unknown = await runFakeCli(registerMainCommands, ["open", "meetings"], { ...handlers, whoami: () => new PickyCliServerError("x", "binding expired") }, { env: insidePickle });
    expect(unknown.failure?.code).toBe(1);
    expect([...remote.frames, ...unknown.frames].map((frame) => frame.type)).toEqual(["whoami", "whoami"]);

    const local = await runFakeCli(registerMainCommands, ["open", "meetings"], { ...handlers, whoami: identity(false) }, { env: insidePickle });
    expect(local.frames.map((frame) => frame.type)).toEqual(["whoami", "runAppControl"]);
    // A process the Pickle started (a subagent) asks with the binding it inherited, and is refused when it has none to ask with.
    const inherited = await runFakeCli(registerMainCommands, ["open"], { ...handlers, whoami: identity(true) }, { env: { ...insidePickle, PI_SESSION_ID: "pi-nested" } });
    expect(inherited.failure?.code).toBe(1);
    expect(inherited.frames.map((frame) => frame.type)).toEqual(["whoami"]);
    const unbound = await runFakeCli(registerMainCommands, ["open"], handlers, { env: { PICKY_AGENTD_SESSION_ID: "p-1" } });
    expect(unbound.failure).toEqual({ code: 1, message: "Could not confirm that this request began on the Mac, so nothing was opened: this command runs inside Picky session p-1 and has no binding to ask with." });
    expect(unbound.frames).toEqual([]);
    // A terminal or a script is not asked.
    const outside = await runFakeCli(registerMainCommands, ["open"], handlers);
    expect(outside.frames).toEqual([{ type: "runAppControl", action: "open", target: "picky://hub" }]);
  });

  it("prints the app's error and exits 64 for a target it cannot read", async () => {
    const failed = await runFakeCli(registerMainCommands, ["open", "nowhere"], { runAppControl: () => new PickyCliServerError("APP_CONTROL_FAILED", "Picky has no page called nowhere") });
    expect(failed.error?.message).toBe("Picky has no page called nowhere");
    expect((await runFakeCli(registerMainCommands, ["open", "two words"], {})).failure?.code).toBe(64);
  });
});

describe("picky stop, main-new, and main-log", () => {
  it("say when the daemon acted without the app, and refuse the main agent", async () => {
    const result = await runFakeCli(registerMainCommands, ["stop", "--json"], { runAppControl: () => ({ type: "appControlResult", action: "stopMain", handledBy: "daemon" }) });
    expect(result.frames).toEqual([{ type: "runAppControl", action: "stopMain" }]);
    expect(JSON.parse(result.out)).toEqual({ schemaVersion: 1, action: "stopMain", handledBy: "daemon" });
    for (const command of ["stop", "main-new", "main-log"]) {
      const refused = await runFakeCli(registerMainCommands, [command], {}, { mainAgent: true });
      expect(refused.failure?.code, command).toBe(64);
      expect(refused.frames).toEqual([]);
    }
  });

  it("prints the last messages of the main conversation under the main agent's name", async () => {
    const messages = [
      { role: "user", text: "first", createdAt: new Date(2026, 10, 20, 9, 0).toISOString() },
      { role: "user", text: "hello", createdAt: new Date(2026, 10, 20, 9, 1).toISOString() },
      { role: "assistant", text: "hi there", createdAt: new Date(2026, 10, 20, 9, 2).toISOString() },
    ];
    const result = await runFakeCli(registerMainCommands, ["main-log", "--limit", "2"], {
      listMainMessages: () => ({ type: "mainMessagesSnapshot", messages }),
      getMainAgentStatus: () => ({ type: "mainAgentStatus", name: "Pip", working: false, tasks: [], decisions: [] }),
    }, { now: new Date(2026, 10, 20, 12, 0) });
    expect(result.out).toBe("[09:01] you: hello\n[09:02] Pip: hi there\n");
  });
});
