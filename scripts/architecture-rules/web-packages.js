"use strict";

// Browser packages (`web/<package>/src/`): the phone web app today, the shared UI and the desktop UI later
// (docs/multi-platform-plan.md, stage 4). They run in a page, so they may not reach Node, the Pi SDK, or the Host and
// gateway processes. What they share with agentd comes through one alias, `@src/`, and only from the modules listed here.
// Tests are exempt: they run in Node, and some drive the real gateway.

const { isBuiltin } = require("node:module");
const path = require("node:path");

const GUARD_FILE = "scripts/architecture-rules/web-packages.js";
const ALIAS = "@src/";

// agentd/src modules whose code a page may load. Each one, with everything it imports at start, must stay free of
// packages, Node, and the wire schemas (`checkWebValueModules`).
const VALUE_MODULES = new Set([
  "domain/pickle-delegation-question",
  "domain/pickle-placeholder-title",
  "domain/session-projection-reducer",
  "remote/constants",
  "remote/room-digest",
  "remote/status-presentation",
  "remote/vault-approval",
]);

// agentd/src modules a page may name in `import type` only: their code brings zod and every daemon schema (about 100 KB gzip).
const TYPE_ONLY_MODULES = new Set([
  "domain/async-task-contract",
  "protocol",
  "protocol-github-activity",
  "protocol-inbox-item",
  "protocol-meeting-reference",
  "protocol-reply-reference",
  "remote/protocol",
]);

function isWebSource(relative) {
  return /^web\/[^/]+\/src\/.*\.[cm]?[jt]sx?$/.test(relative) && !/\.test\.[cm]?[jt]sx?$/.test(relative) && !relative.includes("/__tests__/");
}

/** Every non-test source file of the browser packages. */
function webSourceFiles(ctx) {
  return ctx.walk("web", (file) => isWebSource(ctx.rel(file)));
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
      if (!resolved.startsWith("web/")) violations.push(`imports ${specifier}, outside web/; agentd modules come through ${ALIAS}`);
    }
  }
  return violations;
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
  ];
  const allowed = [
    'import { MAIN_ROOM_ID } from "@src/remote/constants";',
    'import type { RemoteRoom } from "@src/remote/protocol";',
    'import {\n  type RemoteRoom,\n  type RemoteFolders,\n} from "@src/remote/protocol";',
    'import { signal } from "@preact/signals";',
    'import strings from "../../i18n/lazy/pair.json";',
    'import { measured } from "../../node_modules/lovely-mermaid/dist/width.js";',
    'import RoomView from "picky:room";',
    '// import { readFileSync } from "node:fs";',
  ];
  for (const fixture of blocked) {
    if (webImportViolations(ctx, fixture, file).length === 0) ctx.addError(`Web package boundary self-test failed to block: ${fixture}`);
  }
  for (const fixture of allowed) {
    if (webImportViolations(ctx, fixture, file).length > 0) ctx.addError(`Web package boundary self-test incorrectly blocked: ${fixture}`);
  }

  const entry = "agentd/src/remote/entry.ts";
  const unsafe = (files) => unsafeValueModule(ctx, entry, (name) => files[name]) !== undefined;
  const through = (line) => ({ [entry]: 'import { x } from "../domain/x.js";', "agentd/src/domain/x.ts": line, "agentd/src/protocol.ts": 'import { z } from "zod";' });
  for (const line of ['import { z } from "zod";', 'import { Schema } from "../protocol.js";', 'import { sep } from "node:path";', 'import { core } from "../gateway/core.js";']) {
    if (!unsafe(through(line))) ctx.addError(`Web value module self-test failed to block: ${line}`);
  }
  if (unsafe(through('import type { Event } from "../protocol.js";'))) ctx.addError("Web value module self-test incorrectly blocked a type-only import.");

  const sources = ["web/phone/src/a.ts", "web/ui/src/room/B.tsx"];
  const others = ["web/phone/src/a.test.ts", "web/phone/src/__tests__/a.ts", "web/phone/build.mjs", "web/phone/node_modules/x/src/a.ts", "web/phone/src/a.css"];
  if (!sources.every(isWebSource) || others.some(isWebSource)) ctx.addError("Web package self-test failed to tell browser sources from other files.");
}

module.exports = { checkWebPackages, checkWebPackagesFixtures, webSourceFiles };
