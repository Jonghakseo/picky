import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tests start without the running Picky's environment, even from a shell inside a Pickle
    // (src/__tests__/running-picky-environment.ts).
    setupFiles: ["src/__tests__/setup.ts"],
  },
});
