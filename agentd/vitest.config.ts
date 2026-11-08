import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Vitest 4 no longer excludes dist/ by default; the build copies compiled tests there.
    exclude: [...configDefaults.exclude, "**/dist/**"],
    // Tests start without the running Picky's environment, even from a shell inside a Pickle
    // (src/__tests__/running-picky-environment.ts).
    setupFiles: ["src/__tests__/setup.ts"],
  },
});
