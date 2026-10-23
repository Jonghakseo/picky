import { describe, expect, it } from "vitest";
import { clearRunningPickyEnvironment, isRunningPickyVariable } from "./running-picky-environment.js";

describe("agentd tests and the running Picky's environment", () => {
  it("drops the app's and the Pickle's identity and keeps what a developer sets for the test run", () => {
    const env: NodeJS.ProcessEnv = {
      PICKY_APP_SUPPORT_DIR: "/tmp/live-picky",
      PICKY_AGENTD_TOKEN: "live-token",
      PICKY_CLI_CONTEXT: "{\"sessionId\":\"session-live\"}",
      PICKY_AGENTD_MODE: "child",
      PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "0",
      PI_SESSION_ID: "pi-live",
      PICKY_RUN_PI_INTEGRATION: "1",
      PICKY_EDGE_TTS_LIVE_TEST: "1",
      PICKY_SDK_SPAWN_FENCE_TARGETS: "{}",
      PICKY_TEST_EXTENSION_ROOT: "/tmp/extensions",
      HOME: "/tmp/home",
      PATH: "/usr/bin",
    };

    clearRunningPickyEnvironment(env);

    expect(env).toEqual({
      PICKY_RUN_PI_INTEGRATION: "1",
      PICKY_EDGE_TTS_LIVE_TEST: "1",
      PICKY_SDK_SPAWN_FENCE_TARGETS: "{}",
      PICKY_TEST_EXTENSION_ROOT: "/tmp/extensions",
      HOME: "/tmp/home",
      PATH: "/usr/bin",
    });
  });

  it("is gone from every test process, even one started from a shell inside a Pickle", () => {
    expect(Object.keys(process.env).filter(isRunningPickyVariable)).toEqual([]);
  });
});
