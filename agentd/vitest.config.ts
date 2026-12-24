import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The phone web app's name for agentd/src (its tsconfig.json `paths`, which esbuild and tsc read).
    alias: [{ find: /^@src\//, replacement: fileURLToPath(new URL("./src/", import.meta.url)) }],
  },
  test: {
    // Vitest 4 no longer excludes dist/ by default; the build copies compiled tests there.
    exclude: [...configDefaults.exclude, "**/dist/**"],
    // Tests start without the running Picky's environment, even from a shell inside a Pickle
    // (src/platform/running-picky-environment.ts).
    setupFiles: ["src/__tests__/setup.ts"],
  },
});
