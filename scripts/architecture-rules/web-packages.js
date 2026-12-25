"use strict";

// Browser packages (`web/<package>/src/`): the phone web app and the shared UI today, the desktop UI later
// (docs/multi-platform-plan.md, stage 4). `web/client-core` is the one package here that runs in Node: it has rules of its own
// (second half of this file), except its `src/page/`, which pages load. Browser packages run in a page, so they may not reach Node, the Pi SDK, or the Host and
// gateway processes. What they share with agentd comes through one alias, `@src/`, and only from the modules listed here.
// Apps build on web/ui through `@ui/`; web/ui imports no app, no shell and no client-core code (web/ui/README.md).
// Tests are exempt: they run in Node, and some drive the real gateway.

const { isBuiltin } = require("node:module");
const path = require("node:path");
const { checkHubStyles, checkHubStylesFixtures } = require("./hub-styles.js");

const GUARD_FILE = "scripts/architecture-rules/web-packages.js";
const ALIAS = "@src/";

// agentd/src modules whose code a page may load. Each one, with everything it imports at start, must stay free of
// packages, Node, and the wire schemas (`checkWebValueModules`).
const VALUE_MODULES = new Set([
  "domain/pickle-delegation-question",
  "domain/pickle-placeholder-title",
  "domain/remote-access-rules",
  "domain/session-projection-reducer",
  "remote/computer-words",
  "remote/constants",
  "remote/room-digest",
  "remote/status-presentation",
  "remote/vault-approval",
]);

// agentd/src modules a page may name in `import type` only: their code brings zod and every daemon schema (about 100 KB gzip).
const TYPE_ONLY_MODULES = new Set([
  "domain/async-task-contract",
  "domain/inbox",
  "domain/repository/git-output",
  "domain/repository/unified-diff",
  "domain/vault",
  "features/alarms/schema",
  "features/app-settings/catalog.generated",
  "features/core-settings/schema",
  "features/main-tasks/schema",
  "host/activity-ledger-protocol",
  "host/app-settings-protocol",
  "host/github/protocol",
  "host/plugin-catalog-protocol",
  "host/remote-access-protocol",
  "host/vault-import-protocol",
  "protocol",
  "protocol-github-activity",
  "protocol-inbox-item",
  "protocol-meeting-reference",
  "protocol-reply-reference",
  "remote/protocol",
  "domain/meeting",
  "domain/meeting-material",
  "host/meeting-protocol",
]);

const CLIENT_CORE = "web/client-core/";
/** What pages import from client-core: the wire types and their side of the protocol. */
const CLIENT_CORE_PAGE = `${CLIENT_CORE}src/page/`;
const UI_PACKAGE = "web/ui/";
// Everything web/ui may import from outside itself besides `@src/`: libraries it draws with, and the questions it asks the
// page it runs in, which each app's build answers (web/ui/src/standalone/).
const UI_LIBRARIES = new Set(["@codemirror/commands", "@codemirror/state", "@codemirror/view", "@preact/signals", "lovely-mermaid", "marked", "preact", "preact/hooks", "web-tree-sitter"]);
const UI_PAGE_MODULES = new Set(["picky:layout", "picky:navigation", "picky:platform"]);
const DESKTOP_PACKAGE = "web/desktop/";
/** What the desktop pages draw with, besides web/ui. A shell is reached through web/desktop/src/page/shell.ts, never imported. */
const DESKTOP_LIBRARIES = new Set(["@preact/signals", "jsqr", "preact", "preact/hooks"]);

function isWebSource(relative) {
  if (relative.startsWith(CLIENT_CORE)) return /^web\/client-core\/(src\/page|debug-page)\/[^/]+(?<!\.test)\.ts$/.test(relative);
  return /^web\/[^/]+\/src\/.*\.[cm]?[jt]sx?$/.test(relative) && !/\.test\.[cm]?[jt]sx?$/.test(relative) && !relative.includes("/__tests__/");
}

/** Every non-test source file of the browser packages. */
function webSourceFiles(ctx) {
  return ctx.walk("web", (file) => isWebSource(ctx.rel(file)));
}

/** client-core's own files, tests and development tools included. */
function clientCoreFiles(ctx) {
  return ctx.walk("web/client-core/src", (file) => file.endsWith(".ts") && !ctx.rel(file).startsWith(CLIENT_CORE_PAGE));
}

/** What is wrong with a browser file's imports. `relativeFile` is repo-relative. */
function webImportViolations(ctx, source, relativeFile) {
  const values = new Set(ctx.valueSpecifiers(source));
  const violations = [];
  for (const specifier of new Set(ctx.moduleSpecifiers(source))) {
    if (specifier.startsWith("@earendil-works/")) violations.push(`imports ${specifier}; browser code never runs the Pi SDK`);
    else if (isBuiltin(specifier)) violations.push(`imports ${specifier}; a page has no Node modules`);
    else if (specifier.startsWith(ALIAS)) {
      const name = specifier.slice(ALIAS.length);
      if (VALUE_MODULES.has(name)) continue;
      if (!TYPE_ONLY_MODULES.has(name)) violations.push(`imports ${specifier}, which is not on the browser-safe list in ${GUARD_FILE}`);
      else if (values.has(specifier)) violations.push(`imports ${specifier} as a value; use \`import type\`, its code brings zod and the daemon schemas`);
    } else if (specifier.startsWith(".")) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relativeFile), specifier));
      const ownPackage = relativeFile.split("/", 2).join("/");
      if (!resolved.startsWith("web/")) violations.push(`imports ${specifier}, outside web/; agentd modules come through ${ALIAS}`);
      else if (resolved.startsWith(CLIENT_CORE)) {
        // The wire types may name types of client-core itself; a page still loads no code of it.
        const isWireType = relativeFile.startsWith(CLIENT_CORE_PAGE) && !values.has(specifier);
        if (!resolved.startsWith(CLIENT_CORE_PAGE) && !isWireType) violations.push(`imports ${specifier}; a page reaches client-core only through ${CLIENT_CORE_PAGE}`);
      } else if (!resolved.startsWith(`${ownPackage}/`)) violations.push(`imports ${specifier}, outside ${ownPackage}; web/ui comes through @ui/, and no package imports an app`);
    } else if (relativeFile.startsWith(UI_PACKAGE)) {
      const violation = uiImportViolation(specifier, values);
      if (violation) violations.push(violation);
    } else if (relativeFile.startsWith(DESKTOP_PACKAGE) && !DESKTOP_LIBRARIES.has(specifier) && !specifier.startsWith("@ui/")) {
      violations.push(`imports ${specifier}; a desktop page draws with web/ui and the libraries listed in ${GUARD_FILE}, and asks its shell through src/page/shell.ts`);
    }
  }
  return violations;
}

// agentd/src modules client-core may load. It speaks to the Host and shares its schemas and pure rules; it never runs a part of
// the Host, the gateway, or a daemon.
const CLIENT_CORE_MODULES = new Set([
  "application/terminal-clipboard",
  "connection-info-store",
  "domain/archive-refusals",
  "domain/async-task-contract",
  "domain/client-profile",
  "domain/diagnostic-redaction",
  "domain/image-size",
  "domain/inbox",
  "domain/meeting",
  "domain/repository/answer-assembler",
  "domain/session-projection-reducer",
  "domain/main-agent-name",
  "domain/slash-commands",
  "domain/user-bash-format",
  "domain/vault",
  "features/alarms/schema",
  "features/app-settings/catalog.generated",
  "features/app-settings/secret-accounts",
  "features/core-settings/defaults",
  "features/core-settings/schema",
  "features/debug/schema",
  "features/main-tasks/schema",
  "features/ui-theme/stored-image",
  "gateway/dock-order",
  "gateway/file-reference-cache",
  "gateway/file-references",
  "gateway/file-service",
  "gateway/http/request-context",
  "gateway/http/responses",
  "gateway/http/static-files",
  "gateway/local-open",
  "gateway/main-conversation",
  "gateway/pickle-creation",
  "gateway/submission-text",
  "host/activity-ledger-protocol",
  "host/app-settings-protocol",
  "host/background-environment",
  "host/command-classes",
  "host/cron-jobs/cron-jobs-protocol",
  "host/dock-layout-policy",
  "host/dock-layout-protocol",
  "host/github/protocol",
  "host/inbox-protocol",
  "host/lifecycle-protocol",
  "host/lifetime",
  "host/log-files",
  "host/meeting-protocol",
  "host/pickle-folders-protocol",
  "host/plugin-catalog-protocol",
  "host/plugins/decisions",
  "host/plugins/package-source",
  "host/protocol",
  "host/remote-access-protocol",
  "host/repository-protocol",
  "host/vault-host-values-protocol",
  "host/vault-import-protocol",
  "host/vault-protocol",
  "host/vault-totp",
  "node-version-guard",
  "platform/app-support-dir",
  "platform/atomic-file",
  "platform/node-launcher",
  "platform/port-owner",
  "platform/process-control",
  "platform/system-language",
  "platform/user-path",
  "protocol",
  "protocol-base",
  "protocol-reply-reference",
]);
const CLIENT_CORE_PACKAGES = new Set(["ws", "zod"]);

/** Tests and development tools may start a real Host and use build tools. */
function isClientCoreTool(relative) {
  return /\.test\.ts$/.test(relative) || /^web\/client-core\/src\/(dev|testing)\//.test(relative);
}

/** What is wrong with a client-core file's imports: no shell, no Pi SDK, no other web package, no running part of agentd. */
function clientCoreImportViolations(ctx, source, relativeFile) {
  const violations = [];
  const tool = isClientCoreTool(relativeFile);
  for (const specifier of new Set(ctx.moduleSpecifiers(source))) {
    if (/^(electron|koffi)(\/|$)|^@(electron|tauri-apps)\//.test(specifier)) violations.push(`imports ${specifier}; client-core runs under any shell and knows none`);
    else if (specifier.startsWith("@earendil-works/")) violations.push(`imports ${specifier}; only daemons run the Pi SDK`);
    else if (specifier.startsWith(".")) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relativeFile), specifier));
      if (!resolved.startsWith(`${CLIENT_CORE}src/`)) violations.push(`imports ${specifier}, outside ${CLIENT_CORE}src/; agentd modules come through ${ALIAS}`);
      else if (!tool && isClientCoreTool(`${resolved}.ts`)) violations.push(`imports ${specifier}, which is for tests and development`);
    } else if (tool || isBuiltin(specifier)) continue;
    else if (specifier.startsWith(ALIAS)) {
      if (!CLIENT_CORE_MODULES.has(specifier.slice(ALIAS.length))) violations.push(`imports ${specifier}, which is not on client-core's list in ${GUARD_FILE}`);
    } else if (!CLIENT_CORE_PACKAGES.has(specifier)) violations.push(`imports ${specifier}, which is not on client-core's package list in ${GUARD_FILE}`);
  }
  return violations;
}

/** Why a client-core tsconfig lets browser globals in, or undefined. */
function clientCoreDomLeak(tsconfig) {
  const lib = /"lib":\s*\[([^\]]*)\]/.exec(tsconfig)?.[1];
  if (lib === undefined) return "names no `lib`, so TypeScript adds the DOM";
  return /dom|webworker/i.test(lib) ? "lists a browser `lib`" : undefined;
}

/** The web packages with tests that agentd's Vitest run, the one in pre-push, release, and Windows CI, would not pick up. */
function packagesWithoutTestRun(testFiles, vitestConfig) {
  const packages = new Set(testFiles.map((file) => file.split("/")[1]));
  return [...packages].filter((name) => !vitestConfig.includes(`"../web/${name}/src/**/*.test.`));
}

function checkClientCore(ctx) {
  const used = new Set();
  for (const file of clientCoreFiles(ctx)) {
    const relative = ctx.rel(file);
    const source = ctx.fs.readFileSync(file, "utf8");
    for (const violation of clientCoreImportViolations(ctx, source, relative)) ctx.addError(`${relative} ${violation}.`);
    if (!isClientCoreTool(relative)) for (const specifier of ctx.moduleSpecifiers(source)) if (specifier.startsWith(ALIAS)) used.add(specifier.slice(ALIAS.length));
  }
  for (const name of CLIENT_CORE_MODULES) if (!used.has(name)) ctx.addError(`${GUARD_FILE} lists ${name} for client-core, which no longer imports it; remove the entry.`);
  const leak = clientCoreDomLeak(ctx.read(`${CLIENT_CORE}tsconfig.json`));
  if (leak) ctx.addError(`${CLIENT_CORE}tsconfig.json ${leak}; client-core has no DOM.`);
  const tests = ctx.walk("web", (file) => /^web\/[^/]+\/src\/.*\.test\.tsx?$/.test(ctx.rel(file))).map((file) => ctx.rel(file));
  for (const name of packagesWithoutTestRun(tests, ctx.read("agentd/vitest.config.ts"))) ctx.addError(`web/${name} has tests, but agentd/vitest.config.ts does not include them, so no gate runs them.`);
}

/** What is wrong with a bare import of web/ui, or undefined. client-core's types describe data, so `import type` may name them. */
function uiImportViolation(specifier, values) {
  if (UI_LIBRARIES.has(specifier) || UI_PAGE_MODULES.has(specifier)) return undefined;
  if (/^@picky\/client-core(\/|$)/.test(specifier) && !values.has(specifier)) return undefined;
  return `imports ${specifier}; web/ui takes data and actions as props and loads no app, shell or client-core code. A new library goes on the list in ${GUARD_FILE}`;
}

/**
 * Whether a desktop style or drawing names `:hover`. The HUD window is click-through and inactive most of the time, so the
 * browser's own hover state is wrong there; the pointer feed marks elements with `data-hover` (web/desktop/src/page/hover.ts).
 */
function namesCssHover(source) {
  return /:hover\b/.test(source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""));
}

function checkDesktopHover(ctx) {
  const folders = ["web/desktop/src", "web/ui/src/overlay", "web/ui/src/quick-input"];
  for (const file of folders.flatMap((folder) => ctx.walk(folder, (path) => /\.(css|tsx?)$/.test(path)))) {
    if (namesCssHover(ctx.fs.readFileSync(file, "utf8"))) ctx.addError(`${ctx.rel(file)} uses :hover; write [data-hover], which the pointer feed sets (web/desktop/src/page/hover.ts).`);
  }
}

/** Why a module of VALUE_MODULES is not safe to load in a page, following what it loads at start, or undefined. */
function unsafeValueModule(ctx, entry, readSource) {
  const queue = [entry];
  const seen = new Set(queue);
  while (queue.length > 0) {
    const file = queue.shift();
    const source = readSource(file);
    if (source === undefined) return `${file} does not exist`;
    const outside = ctx.valueSpecifiers(source).find((specifier) => !specifier.startsWith("."));
    if (outside) return `${file} loads ${outside}`;
    for (const next of ctx.startupImports(source, file)) {
      if (/^agentd\/src\/(gateway|host|runtime)\//.test(next)) return `${file} loads ${next}`;
      if (!seen.has(next)) queue.push(next);
      seen.add(next);
    }
  }
  return undefined;
}

function checkWebPackages(ctx) {
  checkClientCore(ctx);
  checkDesktopHover(ctx);
  checkHubStyles(ctx);
  const used = new Set();
  for (const file of webSourceFiles(ctx)) {
    const relative = ctx.rel(file);
    const source = ctx.fs.readFileSync(file, "utf8");
    for (const violation of webImportViolations(ctx, source, relative)) ctx.addError(`${relative} ${violation}.`);
    for (const specifier of ctx.moduleSpecifiers(source)) if (specifier.startsWith(ALIAS)) used.add(specifier.slice(ALIAS.length));
  }
  for (const name of [...VALUE_MODULES, ...TYPE_ONLY_MODULES]) {
    if (!used.has(name)) ctx.addError(`${GUARD_FILE} lists ${name}, which no browser package imports any more; remove the entry.`);
  }
  for (const name of VALUE_MODULES) {
    const reason = unsafeValueModule(ctx, `agentd/src/${name}.ts`, (file) => (ctx.exists(file) ? ctx.read(file) : undefined));
    if (reason) ctx.addError(`Browser code loads agentd/src/${name}.ts, but ${reason}. Keep it free of packages, Node, and daemon code, or move it to TYPE_ONLY_MODULES in ${GUARD_FILE}.`);
  }
}

function checkWebPackagesFixtures(ctx) {
  const file = "web/phone/src/app/store.ts";
  const blocked = [
    'import { defineTool } from "@earendil-works/pi-coding-agent";',
    'import type { AutocompleteItem } from "@earendil-works/pi-tui";',
    'import { readFileSync } from "node:fs";',
    'import { join } from "path";',
    'const { createHash } = await import("node:crypto");',
    'import { GatewayCore } from "@src/gateway/core";',
    'import { HostServer } from "@src/host/server";',
    'import type { SessionRelay } from "@src/host/session-relay";',
    'import { RemoteClientMessageSchema } from "@src/remote/protocol";',
    'import { type RemoteRoom, RemoteClientMessageSchema } from "@src/remote/protocol";',
    'export * from "@src/protocol";',
    'const { EventEnvelopeSchema } = await import("@src/protocol");',
    'import { MAIN_ROOM_ID } from "../../../../agentd/src/remote/constants";',
    'import type { RemoteRoom } from "../../../../agentd/src/remote/protocol";',
    'import { ClientCore } from "../../../client-core/src/client-core";',
    'import { t } from "../../../ui/src/i18n";',
  ];
  const allowed = [
    'import { MAIN_ROOM_ID } from "@src/remote/constants";',
    'import type { RemoteRoom } from "@src/remote/protocol";',
    'import {\n  type RemoteRoom,\n  type RemoteFolders,\n} from "@src/remote/protocol";',
    'import { signal } from "@preact/signals";',
    'import strings from "../../i18n/lazy/pair.json";',
    'import { measured } from "../../node_modules/lovely-mermaid/dist/width.js";',
    'import RoomView from "picky:room";',
    'import type { DockState } from "../../../client-core/src/page/protocol";',
    'import { t } from "@ui/i18n";',
    '// import { readFileSync } from "node:fs";',
  ];
  for (const fixture of blocked) {
    if (webImportViolations(ctx, fixture, file).length === 0) ctx.addError(`Web package boundary self-test failed to block: ${fixture}`);
  }
  for (const fixture of allowed) {
    if (webImportViolations(ctx, fixture, file).length > 0) ctx.addError(`Web package boundary self-test incorrectly blocked: ${fixture}`);
  }

  const uiFile = "web/ui/src/room/RoomView.tsx";
  const uiBlocked = [
    'import { AppStore } from "../../../phone/src/app/store";',
    'import type { Route } from "../../../phone/src/app/router";',
    'import "../../../phone/src/styles/phone.css";',
    'const { HudCard } = await import("../../../desktop/src/hud/HudCard");',
    'import { HostClient } from "../../../client-core/src/host-client";',
    'import { AppStore } from "@picky/phone";',
    'import { HostClient } from "@picky/client-core";',
    'export { HostClient } from "@picky/client-core/host-client";',
    'const { HostClient } = await import("@picky/client-core");',
    'import { ipcRenderer } from "electron";',
    'import { invoke } from "@tauri-apps/api/core";',
    'import { RoomView } from "picky:room";',
    'import { t } from "@ui/i18n";',
  ];
  const uiAllowed = [
    'import { t } from "../i18n";',
    'import type { SessionView } from "@picky/client-core";',
    'import { currentWide } from "picky:layout";',
    'import { signal } from "@preact/signals";',
    'import { useEffect } from "preact/hooks";',
    'import strings from "../../i18n/lazy/original-photo.json";',
    'import { measured } from "../../node_modules/lovely-mermaid/dist/width.js";',
    'import type { RemoteRoom } from "@src/remote/protocol";',
  ];
  for (const fixture of uiBlocked) {
    if (webImportViolations(ctx, fixture, uiFile).length === 0) ctx.addError(`web/ui boundary self-test failed to block: ${fixture}`);
  }
  for (const fixture of uiAllowed) {
    if (webImportViolations(ctx, fixture, uiFile).length > 0) ctx.addError(`web/ui boundary self-test incorrectly blocked: ${fixture}`);
  }

  const desktopFile = "web/desktop/src/hud/HudPage.tsx";
  const desktopBlocked = [
    'import { ipcRenderer } from "electron";',
    'import { invoke } from "@tauri-apps/api/core";',
    'import { AppStore } from "../../../phone/src/app/store";',
    'import { ClientCore } from "../../../client-core/src/client-core";',
    'import { marked } from "marked";',
    'import { moveSession } from "@src/host/dock-layout-policy";',
  ];
  const desktopAllowed = [
    'import { RoomView } from "@ui/room/RoomView";',
    'import { PageClient } from "../../../client-core/src/page/client";',
    'import { signal } from "@preact/signals";',
    'import { needsResponse } from "@src/remote/status-presentation";',
  ];
  for (const fixture of desktopBlocked) if (webImportViolations(ctx, fixture, desktopFile).length === 0) ctx.addError(`web/desktop boundary self-test failed to block: ${fixture}`);
  for (const fixture of desktopAllowed) if (webImportViolations(ctx, fixture, desktopFile).length > 0) ctx.addError(`web/desktop boundary self-test incorrectly blocked: ${fixture}`);
  if (!namesCssHover(".row:hover { color: red }") || namesCssHover("/* not :hover */ .row[data-hover] {}")) ctx.addError("web/desktop hover self-test failed.");

  const entry = "agentd/src/remote/entry.ts";
  const unsafe = (files) => unsafeValueModule(ctx, entry, (name) => files[name]) !== undefined;
  const through = (line) => ({ [entry]: 'import { x } from "../domain/x.js";', "agentd/src/domain/x.ts": line, "agentd/src/protocol.ts": 'import { z } from "zod";' });
  for (const line of ['import { z } from "zod";', 'import { Schema } from "../protocol.js";', 'import { sep } from "node:path";', 'import { core } from "../gateway/core.js";']) {
    if (!unsafe(through(line))) ctx.addError(`Web value module self-test failed to block: ${line}`);
  }
  if (unsafe(through('import type { Event } from "../protocol.js";'))) ctx.addError("Web value module self-test incorrectly blocked a type-only import.");

  const wireFile = "web/client-core/src/page/protocol.ts";
  if (webImportViolations(ctx, 'import type { OverlayState } from "../voice/overlay-state";', wireFile).length > 0) ctx.addError("Web page protocol self-test incorrectly blocked a type of client-core.");
  if (webImportViolations(ctx, 'import { overlayState } from "../voice/overlay-state";', wireFile).length === 0) ctx.addError("Web page protocol self-test failed to block code of client-core.");

  checkClientCoreFixtures(ctx);
  checkHubStylesFixtures(ctx);

  const sources = ["web/phone/src/a.ts", "web/ui/src/room/B.tsx", "web/client-core/src/page/protocol.ts", "web/client-core/debug-page/page.ts"];
  const others = ["web/phone/src/a.test.ts", "web/phone/src/__tests__/a.ts", "web/phone/build.mjs", "web/phone/node_modules/x/src/a.ts", "web/phone/src/a.css", "web/client-core/src/client-core.ts", "web/client-core/src/page/a.test.ts"];
  if (!sources.every(isWebSource) || others.some(isWebSource)) ctx.addError("Web package self-test failed to tell browser sources from other files.");
}

function checkClientCoreFixtures(ctx) {
  const file = "web/client-core/src/client-core.ts";
  const blocked = [
    [file, 'import { app } from "electron";'],
    [file, 'import { invoke } from "@tauri-apps/api/core";'],
    [file, 'import { defineTool } from "@earendil-works/pi-coding-agent";'],
    [file, 'import { HostServer } from "@src/host/server";'],
    [file, 'import { build } from "esbuild";'],
    [file, 'import { signal } from "../../phone/src/app/store";'],
    [file, 'import { FakeHost } from "./testing/fake-host";'],
    [file, 'import { HostClient } from "../../../agentd/src/host/server";'],
    ["web/client-core/src/dev/run.ts", 'const { app } = await import("electron");'],
  ];
  const allowed = [
    [file, 'import { readFile } from "node:fs/promises";'],
    [file, 'import WebSocket from "ws";'],
    [file, 'import { PROTOCOL_VERSION } from "@src/protocol-base";'],
    [file, 'import type { Topic } from "./page/protocol";'],
    ["web/client-core/src/dev/demo.ts", 'import { startDevHost } from "@src/gateway/dev/host-process";'],
    ["web/client-core/src/a.test.ts", 'import { FakeHost } from "./testing/fake-host";'],
  ];
  for (const [relative, fixture] of blocked) if (clientCoreImportViolations(ctx, fixture, relative).length === 0) ctx.addError(`client-core boundary self-test failed to block: ${fixture}`);
  for (const [relative, fixture] of allowed) if (clientCoreImportViolations(ctx, fixture, relative).length > 0) ctx.addError(`client-core boundary self-test incorrectly blocked: ${fixture}`);
  if (!clientCoreDomLeak('{ "lib": ["ES2022", "DOM"] }') || !clientCoreDomLeak("{}") || clientCoreDomLeak('{ "lib": ["ES2022"] }')) ctx.addError("client-core DOM self-test failed.");
  const config = 'include: ["../web/phone/src/**/*.test.{ts,tsx}"]';
  if (packagesWithoutTestRun(["web/phone/src/a.test.ts", "web/ui/src/b.test.tsx"], config).join() !== "ui") ctx.addError("Web test run self-test failed.");
}

module.exports = { checkWebPackages, checkWebPackagesFixtures, clientCoreFiles, webSourceFiles };
