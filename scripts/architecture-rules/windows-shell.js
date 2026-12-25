"use strict";

// The Windows shell (`windows/shell/`): windows, tray, notifications, and nothing Picky decides (docs/multi-platform-plan.md 10.3, 10.8).
// It reaches the rest of Picky through types and a few small modules, holds no Host token, and gives a page no more than its bridge.

const { isBuiltin } = require("node:module");
const path = require("node:path");

const GUARD_FILE = "scripts/architecture-rules/windows-shell.js";
const SHELL = "windows/shell/src/";
const ELECTRON_FREE = new Set(["core-page", "core-process", "core-session", "geometry", "hit-table", "keyboard-lease", "links", "log", "native/click-through", "native/helper-wire", "native/pointer-helper", "native/pointer-standin", "native/pointer-worker", "native/win32", "notices", "paths", "pointer", "shell-port", "state-file", "words"].map((name) => `${SHELL}${name}.ts`));
/** The only file with native calls. It goes away when the helper (windows/native) has them. */
const NATIVE_CALLS = `${SHELL}native/win32.ts`;
/** Code the shell loads from the rest of Picky. Types may come from anywhere in web/. */
const VALUE_MODULES = new Set(["@src/platform/app-support-dir", "@src/platform/atomic-file"]);
const VALUE_FILES = new Set(["web/client-core/src/page/client", "web/desktop/src/page/window-colors", "web/ui/src/hud-panels/model/window-frame"]);
/** What a window is created with. Each line has to stay in page-windows.ts, the one place that makes windows. */
const WINDOW_LOCKS = ["contextIsolation: true", "sandbox: true", "nodeIntegration: false", "webviewTag: false"];

function shellViolations(ctx, source, relative) {
  const violations = [];
  const values = new Set(ctx.valueSpecifiers(source));
  const isPreload = relative.startsWith(`${SHELL}preload/`);
  for (const specifier of new Set(ctx.moduleSpecifiers(source))) {
    if (specifier === "electron") {
      if (ELECTRON_FREE.has(relative) && values.has(specifier)) violations.push("imports electron; its rules are tested without it");
    } else if (specifier === "koffi") {
      if (relative !== NATIVE_CALLS) violations.push(`imports koffi; native calls stay in ${NATIVE_CALLS}`);
    } else if (isBuiltin(specifier)) {
      if (isPreload) violations.push(`imports ${specifier}; a sandboxed preload script has no Node`);
    } else if (specifier.startsWith(".")) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relative), specifier));
      if (resolved.startsWith(SHELL)) continue;
      if (!resolved.startsWith("web/")) violations.push(`imports ${specifier}; agentd modules come through @src/`);
      else if (values.has(specifier) && !VALUE_FILES.has(resolved)) violations.push(`loads code of ${resolved}; the shell takes types from web/, and only the code listed in ${GUARD_FILE}`);
    } else if (specifier.startsWith("@src/")) {
      if (values.has(specifier) && !VALUE_MODULES.has(specifier)) violations.push(`loads ${specifier}, which is not on the list in ${GUARD_FILE}`);
    } else if (specifier !== "ws") violations.push(`imports ${specifier}, which is not on the shell's list in ${GUARD_FILE}`);
  }
  if (/\bnew BrowserWindow\(/.test(source) && relative !== `${SHELL}page-windows.ts`) violations.push("creates a window; page-windows.ts makes them all, with the same locks");
  if (/PICKY_AGENTD_TOKEN|agentd-connection/.test(source)) violations.push("names the Host's token or its connection file; only client-core has them");
  return violations;
}

function checkWindowsShell(ctx) {
  const files = ctx.walk("windows/shell/src", (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
  for (const file of files) for (const violation of shellViolations(ctx, ctx.fs.readFileSync(file, "utf8"), ctx.rel(file))) ctx.addError(`${ctx.rel(file)} ${violation}.`);
  const windows = ctx.read(`${SHELL}page-windows.ts`);
  for (const lock of WINDOW_LOCKS) if (!windows.includes(lock)) ctx.addError(`${SHELL}page-windows.ts no longer says \`${lock}\`; pages are kept away from the shell's own rights.`);
  if (!ctx.read("agentd/vitest.config.ts").includes('"../windows/shell/src/**/*.test.ts"')) ctx.addError("windows/shell has tests, but agentd/vitest.config.ts does not include them, so no gate runs them.");
}

function checkWindowsShellFixtures(ctx) {
  const blocked = [
    ["geometry.ts", 'import { screen } from "electron";'],
    ["main.ts", 'import koffi from "koffi";'],
    ["preload/hud.ts", 'import { readFileSync } from "node:fs";'],
    ["main.ts", 'import { ClientCore } from "../../../web/client-core/src/client-core";'],
    ["main.ts", 'import { HostServer } from "@src/host/server";'],
    ["main.ts", 'import { defineTool } from "@earendil-works/pi-coding-agent";'],
    ["tray.ts", "const window = new BrowserWindow({});"],
    ["paths.ts", 'const file = "agentd-connection.json";'],
  ];
  const allowed = [
    ["main.ts", 'import { app } from "electron";'],
    ["main.ts", 'import type { ShellPort } from "../../../web/client-core/src/shell/port";'],
    ["core-page.ts", 'import { PageClient } from "../../../web/client-core/src/page/client";'],
    ["native/win32.ts", 'import koffi from "koffi";'],
  ];
  for (const [file, source] of blocked) if (shellViolations(ctx, source, `${SHELL}${file}`).length === 0) ctx.addError(`Windows shell self-test failed to block in ${file}: ${source}`);
  for (const [file, source] of allowed) if (shellViolations(ctx, source, `${SHELL}${file}`).length > 0) ctx.addError(`Windows shell self-test incorrectly blocked in ${file}: ${source}`);
}

module.exports = { checkWindowsShell, checkWindowsShellFixtures };
