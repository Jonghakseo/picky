import { describe, expect, it } from "vitest";
import { buildChildEnvironment, buildPrimaryEnvironment, CHILD_RESUME_ENV, HOST_URL_ENV, LIVE_CHILD_SESSION_IDS_ENV, resolveHostPort } from "./environment.js";

/** What the app builds for the primary (`applyPrimaryEnvironment` + `baseLaunchEnvironment`). */
const primaryEnvironment: NodeJS.ProcessEnv = {
  PATH: "/Users/me/.pi/agent/bin:/usr/bin:/bin",
  HOME: "/Users/me",
  PICKY_AGENTD_MODE: "primary",
  PICKY_AGENTD_PORT: "17631",
  PICKY_AGENTD_TOKEN: "token",
  PICKY_AGENTD_PARENT_PID: "4242",
  PICKY_AGENTD_RUNTIME: "mock",
  PICKY_APP_SUPPORT_DIR: "/tmp/support",
  PICKY_DEFAULT_CWD: "/Users/me/work",
  PICKY_MAIN_AGENT_CWD: "/Users/me/work",
  PICKY_MAIN_AGENT_THINKING_LEVEL: "medium",
  PICKY_MAIN_AGENT_MODEL: "provider/main",
  PICKY_MAIN_AGENT_DISPLAY_NAME: "Pickle",
  PICKY_PICKLE_MODEL: "provider/launch-time",
  PICKY_PICKLE_THINKING_LEVEL: "low",
  PICKY_PI_BINARY_PATH: "/launch/time/pi",
  PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "1",
  PI_CODING_AGENT_DIR: "/Users/me/.pi/agent",
  PICKY_AGENTD_PRIMARY_URL: "ws://127.0.0.1:1",
};

const launch = { piCodingAgentDir: "/Users/me/.pi/agent" };

describe("primary environment", () => {
  it("starts the primary as the primary when the Host was launched from a Pickle's shell", () => {
    // A Pickle's bash tool runs inside its child daemon, so a Host an e2e test starts there inherits this.
    const pickleShell = buildChildEnvironment(primaryEnvironment, { sessionId: "session-1", cwd: "/work/a", launch });
    const env = buildPrimaryEnvironment(pickleShell, ["pickle-a"]);
    expect(env.PICKY_AGENTD_MODE).toBe("primary");
    for (const key of ["PICKY_AGENTD_SESSION_ID", "PICKY_AGENTD_SESSION_CWD", "PICKY_AGENTD_PRIMARY_URL"]) expect(env[key], key).toBeUndefined();
    expect(env.PICKY_AGENTD_PORT).toBe("0");
    expect(env[LIVE_CHILD_SESSION_IDS_ENV]).toBe('["pickle-a"]');
    expect(env.PICKY_AGENTD_TOKEN).toBe("token");
  });
});

describe("the Host's own URL in a daemon's environment", () => {
  it("tells the primary the Host's URL, replacing one inherited from another Host's primary, and tells a primary no Host started nothing", () => {
    const inherited = { ...primaryEnvironment, [HOST_URL_ENV]: "ws://127.0.0.1:1" };
    expect(buildPrimaryEnvironment(inherited, [], "ws://127.0.0.1:17631")[HOST_URL_ENV]).toBe("ws://127.0.0.1:17631");
    expect(buildPrimaryEnvironment(inherited, [])[HOST_URL_ENV]).toBeUndefined();
  });

  it("never gives a child a Host URL, even when the Host was launched from a primary's shell", () => {
    const env = buildChildEnvironment({ ...primaryEnvironment, [HOST_URL_ENV]: "ws://127.0.0.1:1" }, { sessionId: "session-1", cwd: "/work/a", launch });
    expect(env[HOST_URL_ENV]).toBeUndefined();
  });
});

describe("child environment", () => {
  it("switches to child mode for one session and drops the primary-only values", () => {
    const env = buildChildEnvironment(primaryEnvironment, { sessionId: "session-1", cwd: "/work/a", launch });
    expect(env.PICKY_AGENTD_MODE).toBe("child");
    expect(env.PICKY_AGENTD_SESSION_ID).toBe("session-1");
    expect(env.PICKY_AGENTD_SESSION_CWD).toBe("/work/a");
    for (const key of [
      "PICKY_AGENTD_PORT", "PICKY_AGENTD_PRIMARY_URL", "PICKY_DEFAULT_CWD", "PICKY_MAIN_AGENT_CWD",
      "PICKY_MAIN_AGENT_THINKING_LEVEL", "PICKY_MAIN_AGENT_MODEL", "PICKY_MAIN_AGENT_DISPLAY_NAME",
    ]) {
      expect(env[key], key).toBeUndefined();
    }
  });

  it("keeps everything else the app gave the Host, without touching the Host's own object", () => {
    const before = { ...primaryEnvironment };
    const env = buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", launch });
    expect(env.PICKY_AGENTD_TOKEN).toBe("token");
    expect(env.PICKY_AGENTD_PARENT_PID).toBe("4242");
    expect(env.PICKY_AGENTD_RUNTIME).toBe("mock");
    expect(env.PICKY_APP_SUPPORT_DIR).toBe("/tmp/support");
    expect(env.HOME).toBe("/Users/me");
    expect(primaryEnvironment).toEqual(before);
  });

  it("turns archived-Pickle deletion off whatever the launch-time value was: a child never purges", () => {
    expect(primaryEnvironment.PICKY_ARCHIVED_PICKLE_AUTO_DELETE).toBe("1");
    expect(buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", launch }).PICKY_ARCHIVED_PICKLE_AUTO_DELETE).toBe("0");
    const { PICKY_ARCHIVED_PICKLE_AUTO_DELETE: _flag, ...without } = primaryEnvironment;
    expect(buildChildEnvironment(without, { sessionId: "s", cwd: "/w", launch }).PICKY_ARCHIVED_PICKLE_AUTO_DELETE).toBe("0");
  });

  it("sets or removes the Pickle model and thinking level per spawn", () => {
    const set = buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", launch: { ...launch, pickleModel: "  provider/fresh  ", pickleThinkingLevel: "high" } });
    expect(set.PICKY_PICKLE_MODEL).toBe("provider/fresh");
    expect(set.PICKY_PICKLE_THINKING_LEVEL).toBe("high");
    const removed = buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", launch: { ...launch, pickleModel: "   " } });
    expect(removed.PICKY_PICKLE_MODEL).toBeUndefined();
    expect(removed.PICKY_PICKLE_THINKING_LEVEL).toBeUndefined();
  });

  it("sets or removes the Pi binary path per spawn", () => {
    expect(buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", launch: { ...launch, piBinaryPath: "/fresh/pi" } }).PICKY_PI_BINARY_PATH).toBe("/fresh/pi");
    expect(buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", launch }).PICKY_PI_BINARY_PATH).toBeUndefined();
  });

  it("puts the spawn's Pi agent directory first on PATH in place of the launch-time Pi bin", () => {
    const env = buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", launch: { ...launch, piCodingAgentDir: "/other/agent" } }, "darwin");
    expect(env.PI_CODING_AGENT_DIR).toBe("/other/agent");
    expect(env.PATH).toBe("/other/agent/bin:/usr/bin:/bin");
  });

  it("leaves PATH order alone when the agent directory did not change", () => {
    const env = buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", launch }, "darwin");
    expect(env.PATH).toBe("/Users/me/.pi/agent/bin:/usr/bin:/bin");
  });

  it("builds a PATH from nothing when the Host had none", () => {
    const { PATH: _path, ...withoutPath } = primaryEnvironment;
    const env = buildChildEnvironment(withoutPath, { sessionId: "s", cwd: "/w", launch }, "darwin");
    expect(env.PATH).toBe("/Users/me/.pi/agent/bin");
  });

  it("keeps the search path of a Windows user, whose variable is `Path`, and replaces the launch-time Pi bin in any spelling", () => {
    const base = { Path: "c:\\users\\me\\.pi\\agent\\BIN\\;C:\\Program Files\\Git\\cmd;C:\\Windows", PI_CODING_AGENT_DIR: "C:\\Users\\me\\.pi\\agent" };
    const env = buildChildEnvironment(base, { sessionId: "s", cwd: "C:\\w", launch: { piCodingAgentDir: "D:\\agent" } }, "win32");
    expect(env.PATH).toBe("D:\\agent\\bin;C:\\Program Files\\Git\\cmd;C:\\Windows");
    expect(Object.keys(env).filter((key) => key.toUpperCase() === "PATH")).toEqual(["PATH"]);
  });
});

describe("whether a child resumes its session", () => {
  it("tells a child that resumes so, and tells a child that creates its Pickle nothing, even when the Host was launched from a resuming child's shell", () => {
    expect(buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", resume: true, launch })[CHILD_RESUME_ENV]).toBe("1");
    expect(buildChildEnvironment(primaryEnvironment, { sessionId: "s", cwd: "/w", launch })[CHILD_RESUME_ENV]).toBeUndefined();
    const inherited = { ...primaryEnvironment, [CHILD_RESUME_ENV]: "1" };
    expect(buildChildEnvironment(inherited, { sessionId: "s", cwd: "/w", resume: false, launch })[CHILD_RESUME_ENV]).toBeUndefined();
    expect(buildPrimaryEnvironment(inherited, [])[CHILD_RESUME_ENV]).toBeUndefined();
  });
});

describe("resolveHostPort", () => {
  it("listens where clients always connected: the configured daemon port, unless a Host port is set", () => {
    expect(resolveHostPort({ PICKY_AGENTD_PORT: "17631" })).toBe(17631);
    expect(resolveHostPort({ PICKY_AGENTD_PORT: "17631", PICKY_HOST_PORT: "0" })).toBe(0);
    expect(resolveHostPort({ PICKY_AGENTD_PORT: "17631", PICKY_HOST_PORT: "18000" })).toBe(18000);
  });

  it("takes a free port when neither is set or the Host one is blank", () => {
    expect(resolveHostPort({})).toBe(0);
    expect(resolveHostPort({ PICKY_HOST_PORT: "  ", PICKY_AGENTD_PORT: " " })).toBe(0);
    expect(resolveHostPort({ PICKY_HOST_PORT: " ", PICKY_AGENTD_PORT: "17631" })).toBe(17631);
  });

  it("names the variable that is malformed", () => {
    expect(() => resolveHostPort({ PICKY_AGENTD_PORT: "abc" })).toThrow(/Invalid PICKY_AGENTD_PORT/);
    expect(() => resolveHostPort({ PICKY_HOST_PORT: "70000", PICKY_AGENTD_PORT: "17631" })).toThrow(/Invalid PICKY_HOST_PORT/);
  });
});
