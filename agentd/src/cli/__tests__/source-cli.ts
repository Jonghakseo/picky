/** Starts a TypeScript entry with this Node and the tsx loader. `node_modules/.bin/tsx` is a shell script, which Windows cannot start. */
import { fileURLToPath } from "node:url";

/** Node options that load TypeScript. The loader is a URL, because `--import` does not take a Windows path. */
export const TSX_ARGV: readonly string[] = ["--import", new URL("../../../node_modules/tsx/dist/loader.mjs", import.meta.url).href];
export const CLI_ENTRY = fileURLToPath(new URL("../../cli.ts", import.meta.url));

/** The arguments of `process.execPath` that run `picky <args>` from source. */
export function sourceCliArgs(args: readonly string[]): string[] {
  return [...TSX_ARGV, CLI_ENTRY, ...args];
}

/** For `vi.setConfig`: each run starts a Node process that loads TypeScript, and a few in a row pass Vitest's 5 s on Windows or a busy Mac. */
export const CLI_TEST_CONFIG = { testTimeout: 30_000 } as const;
