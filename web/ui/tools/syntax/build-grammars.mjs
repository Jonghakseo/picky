#!/usr/bin/env node
/**
 * Compiles the grammars the web colors with, from the same C sources the Mac app builds.
 *
 *   node web/ui/tools/syntax/build-grammars.mjs --checkouts DIR --wasi-sdk DIR [name ...]
 *
 * `--checkouts` is a SwiftPM checkouts folder of Packages/PickySyntax (`swift build --scratch-path DIR` leaves DIR/checkouts),
 * so the versions are the ones Package.swift pins; the vendored grammars come from the package itself. `--wasi-sdk` is a
 * wasi-sdk 29 release, for example the one `tree-sitter build --wasm` downloads to ~/.cache/tree-sitter/wasi-sdk.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { GRAMMARS_DIR } from "./build.mjs";

const { values, positionals } = parseArgs({ options: { checkouts: { type: "string" }, "wasi-sdk": { type: "string" }, out: { type: "string", default: GRAMMARS_DIR } }, allowPositionals: true });
if (!values.checkouts || !values["wasi-sdk"]) throw new Error("--checkouts and --wasi-sdk are required");
const vendored = join(GRAMMARS_DIR, "../../../../Packages/PickySyntax/Grammars");

/** Parser name to its folder, the one that holds src/parser.c. */
const FOLDERS = {
  bash: "tree-sitter-bash", css: join(vendored, "css"), html: "tree-sitter-html", json: "tree-sitter-json", markdown: "tree-sitter-markdown/tree-sitter-markdown",
  markdown_inline: "tree-sitter-markdown/tree-sitter-markdown-inline", python: join(vendored, "python"), swift: "tree-sitter-swift", tsx: "tree-sitter-typescript/tsx",
  typescript: "tree-sitter-typescript/typescript", yaml: join(vendored, "yaml"),
};
// A parser module has neither files nor a process. The one scanner that uses them (Swift) reports being out of memory.
const SHIM = "#include <stdio.h>\n#include <stdlib.h>\n#define fprintf(...) ((void)0)\n#define exit(code) __builtin_trap()\n";

const work = mkdtempSync(join(tmpdir(), "picky-grammars-"));
try {
  writeFileSync(join(work, "shim.h"), SHIM);
  for (const [name, folder] of Object.entries(FOLDERS)) {
    if (positionals.length > 0 && !positionals.includes(name)) continue;
    const source = join(folder.startsWith("/") ? folder : join(values.checkouts, folder), "src");
    const out = join(values.out, `${name}.wasm`);
    execFileSync(join(values["wasi-sdk"], "bin/clang"), [
      "--target=wasm32-unknown-wasi", "-fPIC", "-shared", "-Os", "-DNDEBUG", "-w", `-Wl,--export=tree_sitter_${name}`, "-Wl,--allow-undefined", "-Wl,--no-entry", "-nostdlib",
      "-fno-exceptions", "-fvisibility=hidden", `-ffile-prefix-map=${source}=src`, "-I", source, "-include", join(work, "shim.h"), "-o", out,
      join(source, "parser.c"), ...(existsSync(join(source, "scanner.c")) ? [join(source, "scanner.c")] : []),
    ], { stdio: "inherit" });
    console.log(`${name.padEnd(16)} ${String(statSync(out).size).padStart(9)} bytes, ${gzipSync(readFileSync(out), { level: 9 }).length} compressed`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
