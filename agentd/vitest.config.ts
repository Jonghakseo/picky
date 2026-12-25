import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The browser packages' names for agentd/src and web/ui/src (`paths` in their tsconfig.json, which esbuild and tsc read).
    alias: [
      { find: /^@src\//, replacement: fileURLToPath(new URL("./src/", import.meta.url)) },
      { find: /^@ui\//, replacement: fileURLToPath(new URL("../web/ui/src/", import.meta.url)) },
      // What web/ui asks its page; an app's build answers with its own module.
      { find: /^picky:(layout|navigation|platform)$/, replacement: fileURLToPath(new URL("../web/ui/src/standalone/$1.ts", import.meta.url)) },
      // The shell's tests see what Electron is asked for; Electron itself runs on Windows only.
      { find: /^electron$/, replacement: fileURLToPath(new URL("../windows/shell/src/testing/electron.ts", import.meta.url)) },
    ],
  },
  test: {
    // The browser packages' tests run here too: some drive the phone's store and transport against the real gateway modules, and
    // one run keeps them in every `test:ci` (pre-push, release, Windows CI).
    // client-core's tests run here for the same reasons. `scripts/architecture-rules/web-packages.js` fails when a package
    // under web/ has tests and no pattern here.
    include: [...configDefaults.include, "../web/phone/src/**/*.test.{ts,tsx}", "../web/ui/src/**/*.test.{ts,tsx}", "../web/client-core/src/**/*.test.ts", "../web/desktop/src/**/*.test.{ts,tsx}", "../windows/shell/src/**/*.test.ts"],
    // Vitest 4 no longer excludes dist/ by default; the build copies compiled tests there.
    exclude: [...configDefaults.exclude, "**/dist/**"],
    // Tests start without the running Picky's environment, even from a shell inside a Pickle
    // (src/platform/running-picky-environment.ts).
    setupFiles: ["src/__tests__/setup.ts"],
  },
});
