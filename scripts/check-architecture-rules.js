#!/usr/bin/env node
/* eslint-disable no-console */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const platformCoupling = require("./architecture-rules/platform-coupling.js");
const webPackages = require("./architecture-rules/web-packages.js");
const windowsShell = require("./architecture-rules/windows-shell.js");

const root = path.resolve(__dirname, "..");
const strict = process.env.PICKY_ARCH_GUARD_STRICT === "1";
const warnings = [];
const errors = [];

function rel(filePath) {
  return path.relative(root, filePath).replaceAll(path.sep, "/");
}

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function exists(relativePath) {
  return fs.existsSync(path.join(root, relativePath));
}

function walk(relativeDir, predicate = () => true) {
  const base = path.join(root, relativeDir);
  if (!fs.existsSync(base)) return [];
  const result = [];
  const stack = [base];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (predicate(full)) {
        result.push(full);
      }
    }
  }
  return result.sort();
}

function addWarning(message) {
  warnings.push(message);
}

function addError(message) {
  errors.push(message);
}

const nodeSideEffectModulePattern = String.raw`(?:node:)?(?:fs(?:\/[^"']*)?|http|https|child_process)`;
const nodeSideEffectImportPatterns = [
  new RegExp(String.raw`from\s+["']${nodeSideEffectModulePattern}["']`),
  new RegExp(String.raw`^\s*import\s+["']${nodeSideEffectModulePattern}["']`, "m"),
  new RegExp(String.raw`\brequire\s*\(\s*["']${nodeSideEffectModulePattern}["']\s*\)`),
  new RegExp(String.raw`\bimport\s*\(\s*["']${nodeSideEffectModulePattern}["']\s*\)`),
];

function hasNodeSideEffectImport(text) {
  return nodeSideEffectImportPatterns.some((pattern) => pattern.test(text));
}

function checkGuardPatternFixtures() {
  const blocked = [
    "import { readFileSync } from \"node:fs\";",
    "import { readFile } from \"node:fs/promises\";",
    "import { readFile } from \"fs/promises\";",
    "import \"node:fs\";",
    "const fs = require(\"node:fs/promises\");",
    "const fs = require(\"fs/promises\");",
    "const fs = await import(\"node:fs/promises\");",
    "const fs = await import(\"fs/promises\");",
    "import http from \"node:http\";",
    "const childProcess = require(\"child_process\");",
  ];
  const allowed = [
    "import path from \"node:path\";",
    "import type { RuntimeEvent } from \"../runtime/types.js\";",
    "import { readFixture } from \"../test-fixtures/fs-helper.js\";",
  ];

  for (const fixture of blocked) {
    if (!hasNodeSideEffectImport(fixture)) addError(`Architecture guard self-test failed to block: ${fixture}`);
  }
  for (const fixture of allowed) {
    if (hasNodeSideEffectImport(fixture)) addError(`Architecture guard self-test incorrectly blocked: ${fixture}`);
  }
}

function stripSwiftCommentsAndStrings(source) {
  let result = "";
  let index = 0;
  let blockCommentDepth = 0;
  let state = "code";

  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];
    const nextTwo = source.slice(index, index + 3);

    if (state === "code") {
      if (character === "/" && next === "/") {
        state = "lineComment";
        result += "  ";
        index += 2;
      } else if (character === "/" && next === "*") {
        state = "blockComment";
        blockCommentDepth = 1;
        result += "  ";
        index += 2;
      } else if (nextTwo === '\"\"\"') {
        state = "multilineString";
        result += "   ";
        index += 3;
      } else if (character === '\"') {
        state = "string";
        result += " ";
        index += 1;
      } else {
        result += character;
        index += 1;
      }
    } else if (state === "lineComment") {
      if (character === "\n") {
        state = "code";
        result += "\n";
      } else {
        result += " ";
      }
      index += 1;
    } else if (state === "blockComment") {
      if (character === "/" && next === "*") {
        blockCommentDepth += 1;
        result += "  ";
        index += 2;
      } else if (character === "*" && next === "/") {
        blockCommentDepth -= 1;
        if (blockCommentDepth === 0) state = "code";
        result += "  ";
        index += 2;
      } else {
        result += character === "\n" ? "\n" : " ";
        index += 1;
      }
    } else if (state === "string") {
      if (character === "\\") {
        result += "  ";
        index += 2;
      } else if (character === '\"') {
        state = "code";
        result += " ";
        index += 1;
      } else {
        result += character === "\n" ? "\n" : " ";
        index += 1;
      }
    } else if (state === "multilineString") {
      if (nextTwo === '\"\"\"') {
        state = "code";
        result += "   ";
        index += 3;
      } else {
        result += character === "\n" ? "\n" : " ";
        index += 1;
      }
    }
  }

  return result;
}

// Comments blanked, string literals kept: a rule that looks for the text of an argument (`"git"`) needs the string.
function stripSwiftComments(source) {
  let result = "";
  let index = 0;
  let blockCommentDepth = 0;
  let state = "code";

  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];
    const nextTwo = source.slice(index, index + 3);

    if (state === "code") {
      if (character === "/" && next === "/") {
        state = "lineComment";
        result += "  ";
        index += 2;
      } else if (character === "/" && next === "*") {
        state = "blockComment";
        blockCommentDepth = 1;
        result += "  ";
        index += 2;
      } else if (nextTwo === '"""') {
        state = "multilineString";
        result += nextTwo;
        index += 3;
      } else if (character === '"') {
        state = "string";
        result += character;
        index += 1;
      } else {
        result += character;
        index += 1;
      }
    } else if (state === "lineComment") {
      if (character === "\n") {
        state = "code";
        result += "\n";
      } else {
        result += " ";
      }
      index += 1;
    } else if (state === "blockComment") {
      if (character === "/" && next === "*") {
        blockCommentDepth += 1;
        result += "  ";
        index += 2;
      } else if (character === "*" && next === "/") {
        blockCommentDepth -= 1;
        if (blockCommentDepth === 0) state = "code";
        result += "  ";
        index += 2;
      } else {
        result += character === "\n" ? "\n" : " ";
        index += 1;
      }
    } else if (state === "string") {
      if (character === "\\") {
        result += character + (next ?? "");
        index += 2;
      } else {
        if (character === '"') state = "code";
        result += character;
        index += 1;
      }
    } else if (state === "multilineString") {
      if (nextTwo === '"""') {
        state = "code";
        result += nextTwo;
        index += 3;
      } else {
        result += character;
        index += 1;
      }
    }
  }

  return result;
}

const permissionPromptAPIs = [
  { capability: "screenRecording", api: "CGRequestScreenCaptureAccess", pattern: /\bCGRequestScreenCaptureAccess\s*\(/ },
  { capability: "screenContent", api: "SCShareableContent.excludingDesktopWindows", pattern: /\bSCShareableContent\s*\.\s*excludingDesktopWindows\s*\(/ },
  { capability: "screenContent", api: "SCScreenshotManager.captureImage", pattern: /\bSCScreenshotManager\s*\.\s*captureImage\s*\(/ },
  { capability: "microphone", api: "AVCaptureDevice.requestAccess", pattern: /\bAVCaptureDevice\s*\.\s*requestAccess(?:\s*\(|\s*\{)/ },
  { capability: "speechRecognition", api: "SFSpeechRecognizer.requestAuthorization", pattern: /\bSFSpeechRecognizer\s*\.\s*requestAuthorization(?:\s*\(|\s*\{)/ },
  { capability: "accessibility", api: "AXIsProcessTrustedWithOptions", pattern: /\bAXIsProcessTrustedWithOptions\s*\(/ },
];

function checkPermissionPromptAPIUsage() {
  const gateway = "Picky/Context/PickySystemPermissionGateway.swift";
  const productionFiles = walk("Picky", (file) => file.endsWith(".swift"));
  const testFiles = [
    ...walk("PickyTests", (file) => file.endsWith(".swift")),
    ...walk("PickyUITests", (file) => file.endsWith(".swift")),
  ];

  for (const file of productionFiles) {
    const relative = rel(file);
    if (relative === gateway) continue;
    const source = stripSwiftCommentsAndStrings(fs.readFileSync(file, "utf8"));
    for (const { capability, api, pattern } of permissionPromptAPIs) {
      if (pattern.test(source)) {
        addError(`${relative} directly invokes ${api} for ${capability}; route permission prompts through ${gateway}.`);
      }
    }
  }

  for (const file of testFiles) {
    const relative = rel(file);
    const source = stripSwiftCommentsAndStrings(fs.readFileSync(file, "utf8"));
    for (const { capability, api, pattern } of permissionPromptAPIs) {
      if (pattern.test(source)) {
        addError(`${relative} invokes ${api} for ${capability}; unit tests must use PickySystemPermissionGateway fakes instead.`);
      }
    }
  }

  const blockedFixtures = [
    "let granted = CGRequestScreenCaptureAccess()",
    "let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)",
    "SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)",
    "AVCaptureDevice.requestAccess(for: .audio) { _ in }",
    "SFSpeechRecognizer.requestAuthorization { _ in }",
    "AXIsProcessTrustedWithOptions(options)",
  ];
  const allowedFixtures = [
    "// CGRequestScreenCaptureAccess()",
    "let documentation = \"SCScreenshotManager.captureImage(...)\"",
    "let hasAccess = CGPreflightScreenCaptureAccess()",
  ];
  for (const fixture of blockedFixtures) {
    const source = stripSwiftCommentsAndStrings(fixture);
    if (!permissionPromptAPIs.some(({ pattern }) => pattern.test(source))) {
      addError(`Permission prompt architecture guard self-test failed to block: ${fixture}`);
    }
  }
  for (const fixture of allowedFixtures) {
    const source = stripSwiftCommentsAndStrings(fixture);
    if (permissionPromptAPIs.some(({ pattern }) => pattern.test(source))) {
      addError(`Permission prompt architecture guard self-test incorrectly blocked: ${fixture}`);
    }
  }
}

function checkProtocolParity() {
  const swift = read("Picky/Protocol/PickyAgentProtocol.swift").match(/pickyAgentProtocolVersion\s*=\s*"([^"]+)"/);
  const ts = read("agentd/src/protocol-base.ts").match(/PROTOCOL_VERSION\s*=\s*"([^"]+)"/);
  if (!swift) addError("Could not find Swift pickyAgentProtocolVersion.");
  if (!ts) addError("Could not find TypeScript PROTOCOL_VERSION.");
  if (!swift || !ts) return;

  const swiftVersion = swift[1];
  const tsVersion = ts[1];
  if (swiftVersion !== tsVersion) {
    addError(`Protocol version drift: Swift=${swiftVersion}, TypeScript=${tsVersion}.`);
  }

  const fixtureFiles = walk("contracts/protocol", (file) => file.endsWith(".json"));
  for (const file of fixtureFiles) {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    if (json.protocolVersion && json.protocolVersion !== swiftVersion) {
      addError(`${rel(file)} uses protocolVersion=${json.protocolVersion}, expected ${swiftVersion}.`);
    }
    if (Array.isArray(json.supportedProtocolVersions)) {
      for (const version of json.supportedProtocolVersions) {
        if (version !== swiftVersion) addError(`${rel(file)} supports ${version}, expected ${swiftVersion}.`);
      }
    }
  }
}

// Message types the daemon accepts or emits only for the local `picky` CLI and
// other external clients. Picky.app never sends or decodes them, so they are the
// only permitted TypeScript-only protocol members. Remove an entry when the app
// adopts the message; the guard errors if an entry is present in Swift.
const EXTERNAL_ONLY_PROTOCOL_COMMANDS = new Set([
  "awaitPickleSessionTerminal",
  "createPickleFromExternal",
  "submitMainFromExternal",
  "listPickySettings",
  "getPickySettings",
  "setPickySettings",
  "listDockGroups",
  "manageDockGroups",
  // `picky device`: the CLI runs the app's device-control executor through the daemon; the app only answers with `completeDeviceControl`.
  "runDeviceControl",
  "getDeviceControlStatus",
  // `picky feedback`: the CLI asks the daemon, which asks the app (`feedbackSubmissionRequested`); the app only answers with `completeFeedbackSubmission`.
  "submitFeedback",
  // `picky open`, `picky stop`, `picky main-new`: the CLI asks the daemon, which asks the app (`appControlRequested`); the app only answers with `completeAppControl`.
  "runAppControl",
  // `picky status`: the CLI keeps no view of the main agent, so it asks once; the app is sent the same as events.
  "getMainAgentStatus",
  // Host-only lease commands: the Host moves a child session's write lease on its own connection to the primary (step 2c-2b-2).
  "lendSessionLease",
  "returnSessionLease",
  "listLentSessionLeases",
  // The Host asks each daemon for the Pickles it holds, to merge the list of every Pickle (step 2f); the app never sends it.
  "listOwnedSessions",
  // The Host's client link answers the primary's request to create a Pickle in a child (step 2f); the app has no part in it.
  "completePickleCreation",
  // The Host's client link to a daemon answers the daemon's request to route a finished Pickle's completion (step 2g); the app has no part in it.
  "completePickleCompletion",
  // The Host's client link to a child answers the child's request to release itself while its Pickle is quiet; the app has no part in it.
  "completePickleIdleRelease",
  // The Host's client link to a daemon answers an agent's mailbox request (docs/inbox-plan.md); the app has no part in it.
  "completeInboxRequest",
  // The Host's client link to a daemon answers a Pickle's pull request tool (docs/github-connector-plan.md 11.3); the app has no part in it.
  "completeGithubRequest",
  // The Host's client link to a daemon answers an agent's Vault tool (docs/vault-implementation.md 7.2); the app has no part in it.
  "completeVaultRequest",
  // The Host leaves a system line in a Pickle's conversation after a popover action; only the Host's connection to the daemon sends it.
  "recordSystemNote",
  // Google tools in a Pickle's own daemon ask the primary for the granted services and a short-lived token, per call; the app never sends it.
  "getConnectorAccess",
  // A Task worker's Vault tool asks the primary to run the real tool for it (docs/vault-implementation.md 15); the app never sends it.
  "runTaskVaultTool",
  // A scheduled job's inbox tool asks the primary to run the real tool for it (docs/inbox-plan.md 4.5); the app never sends it.
  "runTaskInboxTool",
  // The Host's client link asks the primary to turn a meeting transcript into notes (meeting mode, unit T3); the app never sends it.
  "summarizeMeetingTranscript",
  // The same link asks the primary for the user's calendar, a meeting briefing, and live action candidates (meeting mode step 2); the app never sends them.
  "listMeetingCalendarEvents",
  "composeMeetingBriefing",
  "readMeetingMaterial",
  "findMeetingActionCandidates",
  // A Pickle's daemon asks the primary to name the Pickle from its first message (Settings > Pickle names); the app never sends it.
  "generatePickleTitle",
  // A Pickle's daemon asks the primary how a message sent to its working Pickle should be delivered (Hub > Plugins > Auto delivery); the app never sends it.
  "classifyPickleInput",
  // The Cron daemon's job runner asks the primary to run a scheduled job in a Task worker; the app never sends it.
  "runScheduledJob",
  // The Host's client link asks the primary for a virtual meeting's spoken reply, and stops it (docs/virtual-meeting-implementation.md); the app never sends them.
  "replyVirtualMeeting",
  "cancelVirtualMeetingReply",
]);
const EXTERNAL_ONLY_PROTOCOL_EVENTS = new Set([
  "dockGroupsSnapshot",
  "pickleSessionsSnapshot",
  "cliIdentity",
  "externalEntryAck",
  "pickySettingsAck",
  // `picky device` replies: the daemon answers the CLI socket that asked. The app never decodes them.
  "deviceControlResult",
  "deviceControlStatus",
  "pushToTalkControlAck",
  // The daemon's answer to `picky feedback`, to the CLI socket that asked.
  "feedbackSubmissionAck",
  // The daemon's answer to `runAppControl`, to the CLI socket that asked.
  "appControlResult",
  // The daemon's answer to `getMainAgentStatus`, to the CLI socket that asked.
  "mainAgentStatus",
  // `picky-debug` replies: the daemon answers the CLI socket that asked. The app
  // sends debug commands and app-side trace records, and never decodes these.
  "debugAppResult",
  "debugTrace",
  // The Host's reply to its own lease command (`listLentSessionLeases`); only the Host's connection to the primary receives it.
  "lentSessionLeases",
  // The primary's request to the Host's client link to create a Pickle in a child (step 2f); only the Host's connection receives it.
  "pickleCreationRequested",
  // A daemon's request to the Host's client link to route a finished Pickle's completion (step 2g); only the Host's connection receives it.
  "pickleCompletionRequested",
  // A child's request to the Host's client link to release itself while its Pickle is quiet; only the Host's connection receives it.
  "pickleIdleReleaseRequested",
  // An agent's mailbox request to the Host's client link (docs/inbox-plan.md); only the Host's connection receives it.
  "inboxRequested",
  // A Pickle's pull request tool request to the Host's client link (docs/github-connector-plan.md 11.3); only the Host's connection receives it.
  "githubRequested",
  // An agent's Vault tool request to the Host's client link (docs/vault-implementation.md 7.2); only the Host's connection receives it.
  "vaultRequested",
  // The primary's answer to `getConnectorAccess`, to the Google tool that asked. It carries an access token; the app never decodes it.
  "connectorAccess",
  // The primary's answer to `runTaskVaultTool`, to the worker's tool that asked; the app never decodes it.
  "taskVaultToolResult",
  // The primary's answer to `runTaskInboxTool`, to the worker's tool that asked; the app never decodes it.
  "taskInboxToolResult",
  // The primary's answer to `summarizeMeetingTranscript`, to the Host's client link that asked; the app never decodes it.
  "meetingSummaryResult",
  // The primary's answers to the three requests above, to the Host's client link that asked; the app never decodes them.
  "meetingCalendarEventsResult",
  "meetingBriefingResult",
  "meetingMaterialResult",
  "meetingCandidatesResult",
  // The primary's answer to `generatePickleTitle`, to the Pickle daemon that asked; the app never decodes it.
  "pickleTitleResult",
  // The primary's answer to `classifyPickleInput`, to the Pickle daemon that asked; the app never decodes it.
  "pickleInputRouteResult",
  // The primary's answer to `runScheduledJob`, to the runner that asked; the app never decodes it.
  "scheduledJobResult",
  // The primary's reply to `replyVirtualMeeting`, sentence by sentence and then its end, to the Host's client link that asked; the app never decodes them.
  "virtualMeetingReplySentence",
  "virtualMeetingReplyResult",
]);

// Reads the `type: z.literal("...")` discriminators of a `const <name> = [ ... ]`
// schema list, which is how a feature slice exports its wire messages.
function zodSchemaListTypeLiterals(name, sources) {
  for (const source of sources) {
    const header = source.match(new RegExp(String.raw`const ${name}(?:\s*:[^=]+)?\s*=\s*\[`));
    if (!header) continue;
    const start = header.index + header[0].length - 1;
    let index = start;
    let depth = 0;
    for (; index < source.length; index += 1) {
      if (source[index] === "[") depth += 1;
      else if (source[index] === "]") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const types = new Set();
    for (const match of source.slice(start, index).matchAll(/type:\s*z\.literal\("([A-Za-z0-9_]+)"\)/g)) types.add(match[1]);
    return types;
  }
  return undefined;
}

// Reads the `type: z.literal("...")` discriminators of a zod discriminated union,
// following identifiers that reference schemas declared elsewhere in the file and
// `...sliceSchemas` spreads that pull in `agentd/src/features/<slice>/schema.ts`.
function zodUnionTypeLiterals(source, unionName, extraSources = []) {
  const header = `export const ${unionName} = z.discriminatedUnion("type", [`;
  const start = source.indexOf(header);
  if (start === -1) return undefined;
  let index = start + header.length - 1;
  let depth = 0;
  for (; index < source.length; index += 1) {
    if (source[index] === "[") depth += 1;
    else if (source[index] === "]") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const body = source.slice(start + header.length, index);
  const types = new Set();
  for (const match of body.matchAll(/type:\s*z\.literal\("([A-Za-z0-9_]+)"\)/g)) types.add(match[1]);
  for (const match of body.matchAll(/^\s*([A-Za-z0-9_]+),?\s*$/gm)) {
    const referenced = source.match(new RegExp(String.raw`const ${match[1]}\s*=[\s\S]*?type:\s*z\.literal\("([A-Za-z0-9_]+)"\)`));
    if (referenced) types.add(referenced[1]);
    else addError(`Could not resolve zod schema ${match[1]} referenced by ${unionName}.`);
  }
  for (const match of body.matchAll(/^\s*\.\.\.([A-Za-z0-9_]+),?\s*$/gm)) {
    const spread = zodSchemaListTypeLiterals(match[1], [source, ...extraSources]);
    if (spread && spread.size > 0) for (const type of spread) types.add(type);
    else addError(`Could not resolve zod schema list ${match[1]} spread into ${unionName}. Feature slice schemas must stay readable by the protocol parity guard.`);
  }
  return types;
}

// Feature slices compose their wire messages back into `protocol.ts`, so parity
// has to read their schema files too.
function featureSliceSchemaSources() {
  return walk("agentd/src/features", (file) => file.endsWith("schema.ts")).map((file) => fs.readFileSync(file, "utf8"));
}

// Raw values of a `String` enum, honoring `case a, b` lists and `case a = "raw"`.
function swiftStringEnumRawValues(source, enumName) {
  const match = source.match(new RegExp(String.raw`enum ${enumName}: String[^{]*\{([\s\S]*?)\n\}`));
  if (!match) return undefined;
  const values = new Set();
  for (const line of stripSwiftCommentsAndStrings(match[1]).split("\n")) {
    const caseLine = line.match(/^\s*case\s+(.+)$/);
    if (!caseLine) continue;
    for (const entry of caseLine[1].split(",")) {
      const name = entry.trim().match(/^([A-Za-z0-9_]+)(?:\s*=\s*(.*))?$/);
      if (!name) continue;
      if (name[2] !== undefined) {
        const raw = match[1].match(new RegExp(String.raw`case[^\n]*\b${name[1]}\s*=\s*"([^"]+)"`));
        values.add(raw ? raw[1] : name[1]);
      } else {
        values.add(name[1]);
      }
    }
  }
  return values;
}

// Event type strings matched by `PickyEvent.init(type:decoder:)` and its decode helpers.
function swiftDecodedEventTypes(source) {
  const start = source.indexOf("init(type: String, decoder: Decoder) throws");
  if (start === -1) return undefined;
  const end = source.indexOf("\n}\n", start);
  const types = new Set();
  for (const match of source.slice(start, end).matchAll(/^\s*case\s+((?:"[A-Za-z0-9_]+",?\s*)+):/gm)) {
    for (const literal of match[1].matchAll(/"([A-Za-z0-9_]+)"/g)) types.add(literal[1]);
  }
  return types;
}

// The messages the Host's session endpoint answers or sends itself (step 2e, 2f, 3a-3): the `type: z.literal(...)` of the dock layout,
// Pickle folder, repository, inbox, meeting, and GitHub connector protocols, and the session removal event (no command schema: the Host only sends it).
function hostHandledProtocolMessages() {
  const commands = new Set();
  const events = new Set();
  const literals = (text) => [...text.matchAll(/type:\s*z\.literal\("([A-Za-z0-9_]+)"\)/g)].map((match) => match[1]);
  for (const [file, commandSchema, eventSchema] of [
    ["agentd/src/host/dock-layout-protocol.ts", "DockLayoutCommandSchema", "DockLayoutSnapshotEventSchema"],
    ["agentd/src/host/pickle-folders-protocol.ts", "PickleFoldersCommandSchema", "PickleFoldersSnapshotEventSchema"],
    ["agentd/src/host/app-settings-protocol.ts", "AppSettingsCommandSchema", "AppSettingsSnapshotEventSchema"],
    ["agentd/src/host/repository-protocol.ts", "RepositoryCommandSchema", "RepositoryResultEventSchema"],
    ["agentd/src/host/repository-protocol.ts", undefined, "RepositoryRemoteResultEventSchema"],
    ["agentd/src/host/session-removal-protocol.ts", undefined, "SessionProjectionRemovedEventSchema"],
    ["agentd/src/host/inbox-protocol.ts", "InboxCommandSchema", "InboxCommandResultEventSchema"],
    ["agentd/src/host/inbox-protocol.ts", undefined, "InboxSnapshotEventSchema"],
    ["agentd/src/host/inbox-protocol.ts", undefined, "InboxItemArrivedEventSchema"],
    ["agentd/src/host/vault-protocol.ts", "VaultCommandSchema", "VaultCommandResultEventSchema"],
    ["agentd/src/host/vault-protocol.ts", undefined, "VaultSnapshotEventSchema"],
    ["agentd/src/host/vault-protocol.ts", undefined, "VaultValueRequestedEventSchema"],
    ["agentd/src/host/vault-protocol.ts", undefined, "VaultOtpEnrollRequestedEventSchema"],
    ["agentd/src/host/meeting-protocol.ts", "MeetingCommandSchema", "MeetingCommandResultEventSchema"],
    ["agentd/src/host/meeting-protocol.ts", undefined, "MeetingsSnapshotEventSchema"],
    ["agentd/src/host/meeting-protocol.ts", undefined, "MeetingCaptureRequestedEventSchema"],
    ["agentd/src/host/meeting-protocol.ts", undefined, "MeetingTranscriptionRequestedEventSchema"],
    ["agentd/src/host/meeting-protocol.ts", undefined, "MeetingTranscriptionCancelledEventSchema"],
    ["agentd/src/host/meeting-protocol.ts", undefined, "MeetingRecoveryRequestedEventSchema"],
    ["agentd/src/host/github/protocol.ts", "GithubCommandSchema", "GithubConnectorUpdatedEventSchema"],
    ["agentd/src/host/plugin-catalog-protocol.ts", "PluginCatalogCommandSchema", "PluginCatalogSnapshotEventSchema"],
    ["agentd/src/host/plugin-catalog-protocol.ts", undefined, "PluginCatalogResultEventSchema"],
    ["agentd/src/host/plugin-catalog-protocol.ts", undefined, "PluginFilesChangedEventSchema"],
    ["agentd/src/host/cron-jobs/cron-jobs-protocol.ts", "CronJobsCommandSchema", "CronJobsSnapshotEventSchema"],
    ["agentd/src/host/cron-jobs/cron-jobs-protocol.ts", undefined, "CronJobsResultEventSchema"],
  ]) {
    const source = read(file);
    const commandStart = commandSchema === undefined ? 0 : source.indexOf(`export const ${commandSchema}`);
    const eventStart = source.indexOf(`export const ${eventSchema}`);
    if (commandStart === -1 || eventStart === -1 || eventStart < commandStart) {
      addError(`Could not locate ${commandSchema ?? "(no command schema)"}/${eventSchema} in ${file}.`);
      continue;
    }
    const eventEnd = source.indexOf("export type", eventStart);
    if (commandSchema !== undefined) for (const type of literals(source.slice(commandStart, eventStart))) commands.add(type);
    for (const type of literals(source.slice(eventStart, eventEnd === -1 ? undefined : eventEnd))) events.add(type);
  }
  return { commands, events };
}

function checkProtocolMessageSetParity() {
  const ts = read("agentd/src/protocol.ts");
  const swift = read("Picky/Protocol/PickyAgentProtocol.swift");
  const sliceSources = featureSliceSchemaSources();
  const tsCommands = zodUnionTypeLiterals(ts, "CommandEnvelopeSchema", sliceSources);
  const tsEvents = zodUnionTypeLiterals(ts, "EventEnvelopeVariantSchema", sliceSources);
  const swiftCommands = swiftStringEnumRawValues(swift, "PickyCommandType");
  const swiftEvents = swiftDecodedEventTypes(swift);
  if (!tsCommands || !tsEvents) addError("Could not locate CommandEnvelopeSchema/EventEnvelopeVariantSchema in agentd/src/protocol.ts.");
  if (!swiftCommands || !swiftEvents) addError("Could not locate PickyCommandType or the PickyEvent decoder in Picky/Protocol/PickyAgentProtocol.swift.");
  if (!tsCommands || !tsEvents || !swiftCommands || !swiftEvents) return;

  const compare = (kind, tsSet, swiftSet, externalOnly, hostSet) => {
    for (const type of swiftSet) {
      if (!tsSet.has(type) && !hostSet.has(type)) addError(`Swift ${kind} "${type}" has no TypeScript schema in agentd/src/protocol.ts. Add both sides and a contracts/protocol fixture in the same change.`);
      if (externalOnly.has(type)) addError(`Protocol ${kind} "${type}" is listed as external-only but Picky.app defines it; remove it from the external-only allowlist.`);
    }
    for (const type of tsSet) {
      if (!swiftSet.has(type) && !externalOnly.has(type)) addError(`TypeScript ${kind} "${type}" is missing from Picky/Protocol/PickyAgentProtocol.swift. Mirror it in Swift, or add it to the external-only allowlist if only the CLI uses it.`);
    }
    for (const type of externalOnly) {
      if (!tsSet.has(type)) addError(`External-only ${kind} "${type}" no longer exists in agentd/src/protocol.ts; remove it from the allowlist.`);
    }
  };
  // The dock layout messages are the Host's own: its session endpoint answers them and no daemon sees them, so they are
  // defined in `agentd/src/host/dock-layout-protocol.ts` and `pickle-folders-protocol.ts`, not in the daemon union. Swift may use them; the reverse
  // direction (every daemon message has a Swift side) is unchanged.
  const hostHandled = hostHandledProtocolMessages();
  compare("command", tsCommands, swiftCommands, EXTERNAL_ONLY_PROTOCOL_COMMANDS, hostHandled.commands);
  compare("event", tsEvents, swiftEvents, EXTERNAL_ONLY_PROTOCOL_EVENTS, hostHandled.events);
}

function checkProtocolMessageSetParityFixtures() {
  const tsFixture = [
    "const ReferencedSchema = Base.extend({",
    '  type: z.literal("referenced"),',
    "});",
    'export const SampleSchema = z.discriminatedUnion("type", [',
    '  Base.extend({ type: z.literal("inline"), payload: z.array(z.string()) }),',
    "  ReferencedSchema,",
    "]);",
  ].join("\n");
  const tsTypes = zodUnionTypeLiterals(tsFixture, "SampleSchema");
  if (!tsTypes || [...tsTypes].sort().join(",") !== "inline,referenced") addError("Protocol parity self-test: zod union extraction drifted.");

  const sliceFixture = [
    "export const sliceSchemas = [",
    '  Base.extend({ type: z.literal("sliced"), values: z.array(z.string()) }),',
    '  Base.extend({ type: z.literal("slicedToo") }),',
    "] as const;",
  ].join("\n");
  const spreadFixture = [
    'export const SpreadSchema = z.discriminatedUnion("type", [',
    '  Base.extend({ type: z.literal("inline") }),',
    "  ...sliceSchemas,",
    "]);",
  ].join("\n");
  const spreadTypes = zodUnionTypeLiterals(spreadFixture, "SpreadSchema", [sliceFixture]);
  if (!spreadTypes || [...spreadTypes].sort().join(",") !== "inline,sliced,slicedToo") {
    addError("Protocol parity self-test: feature slice spread extraction drifted.");
  }
  if (zodSchemaListTypeLiterals("missingSchemas", [sliceFixture]) !== undefined) {
    addError("Protocol parity self-test: an unresolved schema list must not report members.");
  }

  const swiftEnumFixture = [
    "enum SampleType: String, Codable, Equatable {",
    "    case alpha",
    "    case beta, gamma",
    '    case delta = "deltaRaw"',
    "    // case commented",
    "    var label: String { rawValue }",
    "}",
  ].join("\n");
  const swiftValues = swiftStringEnumRawValues(swiftEnumFixture, "SampleType");
  if (!swiftValues || [...swiftValues].sort().join(",") !== "alpha,beta,deltaRaw,gamma") addError("Protocol parity self-test: Swift enum extraction drifted.");

  const swiftDecoderFixture = [
    "    init(type: String, decoder: Decoder) throws {",
    "        switch type {",
    '        case "one": return .one',
    '        case "two", "three":',
    "            return .grouped",
    '        default: throw DecodingError.dataCorruptedError("unknown")',
    "        }",
    "    }",
    "}",
    "",
  ].join("\n");
  const swiftTypes = swiftDecodedEventTypes(swiftDecoderFixture);
  if (!swiftTypes || [...swiftTypes].sort().join(",") !== "one,three,two") addError("Protocol parity self-test: Swift event decoder extraction drifted.");
}

function checkSwiftDomainImports() {
  const disallowed = new Set([
    "SwiftUI",
    "AppKit",
    "Combine",
    "AVFoundation",
    "ScreenCaptureKit",
    "Security",
    "Sparkle",
    "SwiftTerm",
  ]);
  const dirs = ["Picky/Domain", "Picky/Interaction"];
  for (const dir of dirs) {
    for (const file of walk(dir, (candidate) => candidate.endsWith(".swift"))) {
      const text = fs.readFileSync(file, "utf8");
      for (const match of text.matchAll(/^import\s+([A-Za-z0-9_]+)/gm)) {
        if (disallowed.has(match[1])) {
          addError(`${rel(file)} imports ${match[1]}; pure domain/interaction code must stay UI/effect-free.`);
        }
      }
    }
  }
}

function checkAgentdDomainImports() {
  const forbiddenPatterns = [
    { pattern: /from\s+["']ws["']/, reason: "transport adapter" },
    { pattern: /from\s+["']\.\.\/server(?:\.js)?["']/, reason: "server adapter" },
    { pattern: /from\s+["']\.\.\/application\//, reason: "application service" },
    { pattern: /from\s+["']\.\.\/session-supervisor(?:\.js)?["']/, reason: "session supervisor facade" },
  ];
  for (const file of walk("agentd/src/domain", (candidate) => candidate.endsWith(".ts") && !candidate.endsWith(".test.ts"))) {
    const text = fs.readFileSync(file, "utf8");
    if (hasNodeSideEffectImport(text)) addError(`${rel(file)} imports node side-effect module; domain code should remain pure.`);
    for (const { pattern, reason } of forbiddenPatterns) {
      if (pattern.test(text)) addError(`${rel(file)} imports ${reason}; domain code should remain pure.`);
    }
    if (/from\s+["']\.\.\/runtime\//.test(text)) {
      addWarning(`${rel(file)} imports runtime types. Keep this type-only and avoid runtime adapter coupling.`);
    }
  }
}

// Pi SDK packages may be imported only by the runtime adapter layer and the
// composition root. Application, domain, transport, and CLI code must go
// through `runtime/types.ts` so an SDK upgrade stays inside the adapter.
const PI_SDK_IMPORT_PATTERN = /["']@earendil-works\/[^"']+["']/;
const PI_SDK_IMPORT_ALLOWED_PREFIXES = ["agentd/src/runtime/", "agentd/src/bootstrap.ts"];

function checkPiSdkImportBoundary() {
  for (const file of walk("agentd/src", (candidate) => candidate.endsWith(".ts") && !candidate.endsWith(".test.ts") && !rel(candidate).includes("/__tests__/"))) {
    const relative = rel(file);
    if (PI_SDK_IMPORT_ALLOWED_PREFIXES.some((prefix) => relative.startsWith(prefix))) continue;
    if (PI_SDK_IMPORT_PATTERN.test(fs.readFileSync(file, "utf8"))) {
      addError(`${relative} may not mention an @earendil-works/* package outside agentd/src/runtime/ and bootstrap.ts. Route the dependency through runtime/types.ts or move the adapter into runtime/.`);
    }
  }
}

function checkPiSdkImportBoundaryFixtures() {
  const blocked = [
    'import { defineTool } from "@earendil-works/pi-coding-agent";',
    'import type { AutocompleteItem } from "@earendil-works/pi-tui";',
    'const runtime = await import("@earendil-works/pi-coding-agent");',
    'fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent/rpc-entry"))',
    'const pkg = "@earendil-works/pi-coding-agent"; await import(pkg);',
    'const sdk = require("@earendil-works/pi-ai");',
  ];
  const allowed = [
    'const label = "earendil";',
    'import { RuntimeCustomTool } from "../runtime/types.js";',
    'import { z } from "zod";',
  ];
  for (const fixture of blocked) {
    if (!PI_SDK_IMPORT_PATTERN.test(fixture)) addError(`Pi SDK boundary self-test failed to block: ${fixture}`);
  }
  for (const fixture of allowed) {
    if (PI_SDK_IMPORT_PATTERN.test(fixture)) addError(`Pi SDK boundary self-test incorrectly blocked: ${fixture}`);
  }
}

// The Host (`agentd/src/host/`) starts and stops daemons; it never runs a Pi session. It must stay a
// small process that loads in milliseconds and keeps working while a Pi runtime is broken, so it may
// not import the Pi SDK, the runtime adapters, or the composition root that wires them together.
// Every import form counts, type-only ones too; the check resolves relative specifiers, so
// `../runtime/x.js` and `../../src/runtime/x.js` are both caught.
function moduleSpecifiers(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const specifiers = [];
  for (const pattern of [IMPORT_STATEMENT_PATTERN, REEXPORT_STATEMENT_PATTERN]) {
    for (const match of text.matchAll(pattern)) specifiers.push(match[3]);
  }
  for (const match of text.matchAll(SIDE_EFFECT_IMPORT_PATTERN)) specifiers.push(match[1]);
  for (const match of text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) specifiers.push(match[1]);
  for (const match of text.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) specifiers.push(match[1]);
  return specifiers;
}

/// The forbidden module a Host file imports, or undefined. `relativeFile` is repo-relative.
function hostForbiddenImport(source, relativeFile) {
  for (const specifier of moduleSpecifiers(source)) {
    if (specifier.startsWith("@earendil-works/")) return specifier;
    if (!specifier.startsWith(".")) continue;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relativeFile), specifier));
    if (resolved === "agentd/src/runtime" || resolved.startsWith("agentd/src/runtime/")) return specifier;
    if (/^agentd\/src\/bootstrap(?:\.[cm]?[jt]s)?$/.test(resolved)) return specifier;
  }
  return undefined;
}

function checkHostImportBoundary() {
  for (const file of walk("agentd/src/host", (candidate) => /\.[cm]?ts$/.test(candidate))) {
    const specifier = hostForbiddenImport(fs.readFileSync(file, "utf8"), rel(file));
    if (!specifier) continue;
    addError(
      `${rel(file)} imports ${specifier}. The Host (agentd/src/host/) must not depend on the Pi SDK, agentd/src/runtime/, or agentd/src/bootstrap.ts; keep it a daemon supervisor that works while a Pi runtime is broken.`,
    );
  }
}

function checkHostImportBoundaryFixtures() {
  const file = "agentd/src/host/supervisor.ts";
  const blocked = [
    'import { PiRuntime } from "../runtime/pi-sdk-runtime.js";',
    'import type { RuntimeEvent } from "../runtime/types.js";',
    'import { composeAgentdServices } from "../bootstrap.js";',
    'import { composeAgentdServices } from "../bootstrap";',
    'const { composeAgentdServices } = await import("../bootstrap.js");',
    'const runtime = require("../runtime/types.js");',
    'export { RuntimeEvent } from "../runtime/types.js";',
    'import "../runtime/extension-ui-bridge.js";',
    'import { defineTool } from "@earendil-works/pi-coding-agent";',
    'const sdk = await import("@earendil-works/pi-ai");',
    'import { x } from "../../src/runtime/types.js";',
    'import { x } from "./../runtime/x.js";',
  ];
  const allowed = [
    'import { isAuthorized } from "../auth.js";',
    'import { CommandBaseSchema } from "../protocol-base.js";',
    'import { defaultPickyAppSupportDir } from "../platform/app-support-dir.js";',
    'import { WebSocketServer } from "ws";',
    'import { buildChildEnvironment } from "./environment.js";',
    'import { bootstrapHelper } from "./bootstrap-helper.js";',
    'import { x } from "../runtime-notes.js";',
    '// import { composeAgentdServices } from "../bootstrap.js";',
    '/** Never import ../runtime/types.js here. */',
  ];
  for (const fixture of blocked) {
    if (!hostForbiddenImport(fixture, file)) addError(`Host import boundary self-test failed to block: ${fixture}`);
  }
  for (const fixture of allowed) {
    if (hostForbiddenImport(fixture, file)) addError(`Host import boundary self-test incorrectly blocked: ${fixture}`);
  }
}

// The `picky` CLI is a new Node process for every call, and agents call it thousands of times a day. Loading
// `agentd/src/protocol.ts` builds every command and event schema of the wire protocol: about 25 ms of a 115 ms
// `picky --help` (measured 2026-12-06). So nothing a CLI entry loads at start may reach it: the few values the CLI needs
// live in `protocol-base.ts`, and types come through `import type`, which is erased.
//
// The check follows what runs at start: imports and re-exports that bind a value, and side-effect imports. A dynamic
// `import()` is not followed; that is how a command loads something heavy only when it runs.
const CLI_ENTRY_FILES = ["agentd/src/cli.ts", "agentd/src/debug-cli.ts", "agentd/src/cron-job-runner.ts"];
const CLI_FORBIDDEN_MODULE = "agentd/src/protocol.ts";

/// Specifiers of the modules a file loads when it starts: imports and re-exports that bind a value, and side-effect imports.
function startupSpecifiers(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const specifiers = [];
  for (const pattern of [IMPORT_STATEMENT_PATTERN, REEXPORT_STATEMENT_PATTERN]) {
    for (const match of text.matchAll(pattern)) {
      if (!match[1] && clauseBindsValue(match[2])) specifiers.push(match[3]);
    }
  }
  for (const match of text.matchAll(SIDE_EFFECT_IMPORT_PATTERN)) specifiers.push(match[1]);
  return specifiers;
}

/// Startup specifiers plus `import()` and `require()`: every import that survives type erasure.
function valueSpecifiers(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const loaded = [...text.matchAll(/\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);
  return [...startupSpecifiers(source), ...loaded];
}

/// Repo-relative source files a module loads when it starts. `relativeFile` is repo-relative.
function startupImports(source, relativeFile) {
  return startupSpecifiers(source)
    .filter((specifier) => specifier.startsWith("."))
    .map((specifier) => path.posix.normalize(path.posix.join(path.posix.dirname(relativeFile), specifier)).replace(/\.[cm]?js$/, ".ts"))
    .map((resolved) => (/\.[cm]?ts$/.test(resolved) ? resolved : `${resolved}.ts`));
}

/// The chain of files from an entry to `forbidden`, or undefined. `readSource` returns a file's text, or undefined when it does not exist.
function startupImportPath(entries, forbidden, readSource) {
  const cameFrom = new Map(entries.map((entry) => [entry, undefined]));
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.shift();
    if (file === forbidden) {
      const chain = [];
      for (let current = file; current !== undefined; current = cameFrom.get(current)) chain.unshift(current);
      return chain;
    }
    const source = readSource(file);
    if (source === undefined) continue;
    for (const next of startupImports(source, file)) {
      if (cameFrom.has(next)) continue;
      cameFrom.set(next, file);
      queue.push(next);
    }
  }
  return undefined;
}

function checkCliProtocolImportBoundary() {
  const chain = startupImportPath(CLI_ENTRY_FILES, CLI_FORBIDDEN_MODULE, (file) => (exists(file) ? read(file) : undefined));
  if (!chain) return;
  addError(`The picky CLI loads ${CLI_FORBIDDEN_MODULE} at start: ${chain.join(" -> ")}. Every CLI call pays for building the whole wire protocol. Import values from protocol-base.ts and only types (import type) from protocol.ts.`);
}

function checkCliProtocolImportBoundaryFixtures() {
  const reaches = (files) => startupImportPath(["agentd/src/cli.ts"], CLI_FORBIDDEN_MODULE, (file) => files[file]) !== undefined;
  const through = (line) => ({ "agentd/src/cli.ts": 'import { run } from "./cli/run.js";', "agentd/src/cli/run.ts": line, [CLI_FORBIDDEN_MODULE]: "" });
  const blocked = [
    { "agentd/src/cli.ts": 'import { PROTOCOL_VERSION, type EventEnvelope } from "./protocol.js";', [CLI_FORBIDDEN_MODULE]: "" },
    through('import { PickyCliIdentitySchema } from "../protocol.js";'),
    through('import {\n  CommandEnvelopeSchema,\n  type EventEnvelope,\n} from "../protocol.js";'),
    through('import * as protocol from "../protocol.js";'),
    through('export { PROTOCOL_VERSION } from "../protocol.js";'),
    through('export * from "../protocol.js";'),
    through('import "../protocol.js";'),
    // Two steps away, through a module outside agentd/src/cli/.
    { "agentd/src/cli.ts": 'import { run } from "./cli/run.js";', "agentd/src/cli/run.ts": 'import { rename } from "../domain/rename.js";', "agentd/src/domain/rename.ts": 'import { TitleSchema } from "../protocol.js";', [CLI_FORBIDDEN_MODULE]: "" },
  ];
  const allowed = [
    through('import type { EventEnvelope } from "../protocol.js";'),
    through('import { type EventEnvelope } from "../protocol.js";'),
    through('export type { EventEnvelope } from "../protocol.js";'),
    through('import { PROTOCOL_VERSION } from "../protocol-base.js";'),
    through('const { EventEnvelopeSchema } = await import("../protocol.js");'),
    through('// import { PROTOCOL_VERSION } from "../protocol.js";'),
  ];
  for (const fixture of blocked) {
    if (!reaches(fixture)) addError(`CLI protocol boundary self-test failed to block: ${JSON.stringify(fixture)}`);
  }
  for (const fixture of allowed) {
    if (reaches(fixture)) addError(`CLI protocol boundary self-test incorrectly blocked: ${JSON.stringify(fixture)}`);
  }
}

// A feature slice (`agentd/src/features/<slice>/`) owns its wire schema, its
// command handlers, and the services that have no other owner. It must not pull
// the session supervisor in as a value: supervisor capabilities arrive through a
// narrow port on the slice's context object, so the slice stays a leaf of the
// graph and server.ts keeps deciding what a slice may reach. That covers every
// form that survives type erasure: value imports, re-exports (`export { X }
// from`, `export * from`), and side-effect imports, which run the module even
// though they bind nothing. Type-only imports are fine, whether they use
// `import type` or inline `{ type X }`.
const IMPORT_STATEMENT_PATTERN = /\bimport\s+(type\s+)?((?:[^;'"]|'[^']*'|"[^"]*")*?)from\s*["']([^"']+)["']/g;
const REEXPORT_STATEMENT_PATTERN = /\bexport\s+(type\s+)?((?:[^;'"]|'[^']*'|"[^"]*")*?)from\s*["']([^"']+)["']/g;
// `import "x";` with no binding clause: erased by nothing, runs the module.
const SIDE_EFFECT_IMPORT_PATTERN = /\bimport\s*["']([^"']+)["']/g;
const SESSION_SUPERVISOR_MODULE_PATTERN = /(?:^|\/)session-supervisor(?:\.js)?$/;

/// Whether an import/export clause binds anything that survives type erasure.
/// `{ type A }` does not; `{ type A, b }`, `A`, `* as ns`, and `{}` (a module
/// that is still evaluated) do.
function clauseBindsValue(clause) {
  const text = clause.trim();
  const braced = text.match(/^\{([\s\S]*)\}$/);
  if (!braced) return true;
  const specifiers = braced[1]
    .split(",")
    .map((specifier) => specifier.trim())
    .filter(Boolean);
  if (specifiers.length === 0) return true;
  return specifiers.some((specifier) => !/^type\s+\S/.test(specifier));
}

function sessionSupervisorValueImport(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  for (const pattern of [IMPORT_STATEMENT_PATTERN, REEXPORT_STATEMENT_PATTERN]) {
    for (const match of text.matchAll(pattern)) {
      if (match[1]) continue;
      if (!SESSION_SUPERVISOR_MODULE_PATTERN.test(match[3])) continue;
      if (clauseBindsValue(match[2])) return match[3];
    }
  }
  for (const match of text.matchAll(SIDE_EFFECT_IMPORT_PATTERN)) {
    if (SESSION_SUPERVISOR_MODULE_PATTERN.test(match[1])) return match[1];
  }
  const dynamic = text.match(/\bimport\s*\(\s*["']([^"']*session-supervisor(?:\.js)?)["']\s*\)/);
  if (dynamic) return dynamic[1];
  const required = text.match(/\brequire\s*\(\s*["']([^"']*session-supervisor(?:\.js)?)["']\s*\)/);
  return required ? required[1] : undefined;
}

function checkFeatureSliceSupervisorBoundary() {
  // Only direct specifiers are checked. A re-export chain through another module,
  // a specifier assembled at runtime, or createRequire aliasing is not traced;
  // review catches those, and none exist today.
  for (const file of walk("agentd/src/features", (candidate) => /\.[cm]?ts$/.test(candidate))) {
    const specifier = sessionSupervisorValueImport(fs.readFileSync(file, "utf8"));
    if (!specifier) continue;
    addError(
      `${rel(file)} imports ${specifier} as a value. A feature slice must receive supervisor capabilities through a narrow port on its context (see agentd/src/features/slice-contract.ts); "import type" is still allowed.`,
    );
  }
}

function checkFeatureSliceSupervisorBoundaryFixtures() {
  const blocked = [
    'import { SessionSupervisor } from "../../session-supervisor.js";',
    'import {\n  SessionSupervisor,\n} from "../../session-supervisor.js";',
    'const { SessionSupervisor } = await import("../../session-supervisor.js");',
    'const supervisor = require("../../session-supervisor.js");',
    // Re-exports hand the value to every importer of the slice.
    'export { SessionSupervisor } from "../../session-supervisor.js";',
    'export {\n  SessionSupervisor,\n} from "../../session-supervisor.js";',
    'export * from "../../session-supervisor.js";',
    'export * as supervisor from "../../session-supervisor.js";',
    // Side-effect import: nothing is bound, but the module still runs.
    'import "../../session-supervisor.js";',
    'import {} from "../../session-supervisor.js";',
    // A mixed clause still binds one value.
    'import { type SessionSupervisor, startSession } from "../../session-supervisor.js";',
    'import SessionSupervisor from "../../session-supervisor.js";',
    'import * as supervisor from "../../session-supervisor.js";',
  ];
  const allowed = [
    'import type { SessionSupervisor } from "../../session-supervisor.js";',
    'import type {\n  SessionSupervisor,\n} from "../../session-supervisor.js";',
    // Inline type specifiers are erased the same way the `import type` form is.
    'import { type SessionSupervisor } from "../../session-supervisor.js";',
    'import {\n  type SessionSupervisor,\n  type SessionSupervisorPort,\n} from "../../session-supervisor.js";',
    'export type { SessionSupervisor } from "../../session-supervisor.js";',
    'export { type SessionSupervisor } from "../../session-supervisor.js";',
    'import { logAgentd } from "../../local-log.js";',
    'import { reloadPlugins } from "../../application/plugin-reload.js";',
    '// import { SessionSupervisor } from "../../session-supervisor.js";',
    '/** Calls back into session-supervisor.ts through ctx. */',
  ];
  for (const fixture of blocked) {
    if (!sessionSupervisorValueImport(fixture)) addError(`Feature slice supervisor boundary self-test failed to block: ${fixture}`);
  }
  for (const fixture of allowed) {
    if (sessionSupervisorValueImport(fixture)) addError(`Feature slice supervisor boundary self-test incorrectly blocked: ${fixture}`);
  }
}

function checkInteractionReducerMutationBoundary() {
  const allowedFiles = new Set([
    "Picky/Interaction/PickyInteractionReducer.swift",
    "Picky/Interaction/PickyInteractionAnnotationReducer.swift",
    "Picky/Interaction/PickyInteractionVisualNarrationReducer.swift",
  ]);
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    const relative = rel(file);
    if (allowedFiles.has(relative)) continue;
    if (fs.readFileSync(file, "utf8").includes("PickyInteractionReducing")) {
      addError(`${relative} accesses PickyInteractionReducing; reducer mutation is restricted to the reducer implementation files.`);
    }
  }
}

// Rejects secret-like names among the `case` lines of PickySettings.swift, so new
// credentials go to PickySecretStore (Keychain) instead of settings.json. Settings
// types declared in other files are not scanned and are left to review.
function checkSecretCodingKeys() {
  const file = "Picky/App/Settings/PickySettings.swift";
  const text = read(file);
  for (const match of text.matchAll(/case\s+([A-Za-z0-9_]*(?:apiKey|APIKey|token|Token|secret|Secret)[A-Za-z0-9_]*)\b/g)) {
    addError(`${file} persists secret-like CodingKey '${match[1]}'. Store secrets in PickySecretStore (Keychain) instead.`);
  }
}

function lineCount(file) {
  return fs.readFileSync(file, "utf8").split("\n").length;
}

// Lower-only ratchet: count code references after stripping Swift comments and strings.
// When a refactor lowers this count, re-run the count, pin the new lower value here, and
// update the self-test. Never raise this baseline; new concrete HUD references must be removed.
// Mounted HUD production code receives only PickySessionCommands and registry
// child stores; no HUD file references the concrete session list view model.
const HUD_SESSION_LIST_VIEW_MODEL_REFERENCE_BASELINE = 0;

// Session-shaped value types that must never be exposed as a public observable
// collection. Renaming one of these silently disarms the rule, so the self-test
// asserts every entry still resolves to a declared Swift type.
const SESSION_PROJECTION_VALUE_TYPES = [
  "SessionCard",
  "PickySessionCard",
  "PickySessionMessage",
  "PickyAgentSession",
  "PickySessionMetadata",
  "PickySessionDockProjection",
];
const sessionProjectionValueTypePattern = SESSION_PROJECTION_VALUE_TYPES.join("|");
const observableSessionArrayPattern = new RegExp(
  String.raw`^\s*(?:@[A-Za-z_][A-Za-z0-9_]*(?:\([^\n]*\))?\s*)*((?:(?:public|internal|package|fileprivate|private(?:\(set\))?|static|class|final|lazy|weak|unowned|nonisolated)\s+)*)(var|let)\s+[A-Za-z_][A-Za-z0-9_]*\s*:\s*\[\s*(${sessionProjectionValueTypePattern})\s*\](?!\s*\{)`,
  "gm",
);

// Lower-only ratchet across the whole app: a view may not subscribe to the
// global session façade. `Picky/HUD` has its own stricter reference ratchet;
// this one closes the gap for views outside that directory.
const FACADE_OBSERVATION_BASELINE = 0;
const facadeObservationPattern = /@(?:ObservedObject|EnvironmentObject|StateObject)(?:\s*\([^\n]*\))?\s+(?:(?:public|internal|package|fileprivate|private(?:\(set\))?|var|let|weak|unowned)\s+)*[A-Za-z_][A-Za-z0-9_]*\s*:\s*PickySessionListViewModel\b/g;

function facadeObservationViolations(source) {
  return [...stripSwiftCommentsAndStrings(source).matchAll(facadeObservationPattern)].map((match) => match[0]);
}

function facadeObservationCount() {
  return walk("Picky", (candidate) => candidate.endsWith(".swift"))
    .reduce((count, file) => count + facadeObservationViolations(fs.readFileSync(file, "utf8")).length, 0);
}

// Projection indexes are built from server-provided identity, which is not
// unique inside a session (real sessions repeat subagent `runId`). The trapping
// initializer turns that data into a launch crash, so it is banned here.
const trappingDictionaryPattern = /Dictionary\(\s*uniqueKeysWithValues:/g;

function trappingDictionaryViolations(source) {
  return [...stripSwiftCommentsAndStrings(source).matchAll(trappingDictionaryPattern)].map((match) => match[0]);
}

const PROJECTION_INDEX_DIRECTORY = "Picky/Sessions";

function projectionTrappingDictionaryFiles() {
  return walk(PROJECTION_INDEX_DIRECTORY, (candidate) => candidate.endsWith(".swift"))
    .filter((file) => trappingDictionaryViolations(fs.readFileSync(file, "utf8")).length > 0)
    .map((file) => rel(file));
}

// Lower-only ratchet: fixed microtask pumps make terminal/journal assertions
// order-dependent. New waits must express their condition (`waitUntil`).
// 138 is the independently recounted post-waitUntil ceiling. The baseline may
// shrink with future conversions, but must never rise above this proven count.
const SETTLE_PUMP_HARD_CEILING = 138;
const SETTLE_PUMP_BASELINE = 132;

function settlePumpBaselineExceedsCeiling(baseline) {
  return baseline > SETTLE_PUMP_HARD_CEILING;
}

function settlePumpCount() {
  return walk("agentd/src", (candidate) => candidate.endsWith(".test.ts"))
    .reduce((count, file) => count + (fs.readFileSync(file, "utf8").match(/\bsettle\(\)/g)?.length ?? 0), 0);
}

function observableSessionArrayViolations(source) {
  const stripped = stripSwiftCommentsAndStrings(source);
  if (!/@Observable\b/.test(stripped)) return [];
  return [...stripped.matchAll(observableSessionArrayPattern)]
    .filter((match) => !(match[1].trim() === "private" && match[2] === "var"))
    .map((match) => match[3]);
}

function hudSessionListViewModelReferenceCount() {
  return walk("Picky/HUD", (candidate) => candidate.endsWith(".swift"))
    .reduce((count, file) => count + (stripSwiftCommentsAndStrings(fs.readFileSync(file, "utf8")).match(/\bPickySessionListViewModel\b/g)?.length ?? 0), 0);
}

function hudSessionListViewModelReferenceExceedsBaseline(referenceCount) {
  return referenceCount > HUD_SESSION_LIST_VIEW_MODEL_REFERENCE_BASELINE;
}

function checkSessionProjectionRules() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    const violations = observableSessionArrayViolations(fs.readFileSync(file, "utf8"));
    if (violations.length > 0) {
      addError(`${rel(file)} exposes non-private stored [${violations.join("], [")}] property from an @Observable store; project sessions through a private store boundary.`);
    }
  }

  const referenceCount = hudSessionListViewModelReferenceCount();
  if (hudSessionListViewModelReferenceExceedsBaseline(referenceCount)) {
    addError(`Picky/HUD concrete PickySessionListViewModel references grew to ${referenceCount}, above recorded baseline ${HUD_SESSION_LIST_VIEW_MODEL_REFERENCE_BASELINE}.`);
  }

  const observationCount = facadeObservationCount();
  if (observationCount > FACADE_OBSERVATION_BASELINE) {
    addError(`Picky views observing the concrete PickySessionListViewModel grew to ${observationCount}, above recorded baseline ${FACADE_OBSERVATION_BASELINE}. Observe the exact projection store instead of the global façade.`);
  }

  for (const file of projectionTrappingDictionaryFiles()) {
    addError(`${file} builds a projection index with Dictionary(uniqueKeysWithValues:). Server identity repeats inside a session, so use uniquingKeysWith (lastProjectionValueWins) instead of trapping at launch.`);
  }

  const settleCount = settlePumpCount();
  if (settleCount > SETTLE_PUMP_BASELINE) {
    addError(`agentd tests use settle() ${settleCount} times, above recorded baseline ${SETTLE_PUMP_BASELINE}. Await an explicit condition (waitUntil) instead of a fixed microtask pump.`);
  }
}

function checkSessionProjectionGuardFixtures() {
  // A rename that orphans an entry disarms the rule silently, which is exactly
  // how `SessionCard` -> `PickySessionCard` slipped past it once.
  const declaredTypePattern = (type) => new RegExp(String.raw`\b(?:struct|final class|class|enum|typealias)\s+${type}\b`);
  const swiftSources = walk("Picky", (candidate) => candidate.endsWith(".swift")).map((file) => fs.readFileSync(file, "utf8"));
  for (const type of SESSION_PROJECTION_VALUE_TYPES) {
    if (!swiftSources.some((source) => declaredTypePattern(type).test(source))) {
      addError(`Session-projection guard lists '${type}', which no longer names a declared Swift type. Update SESSION_PROJECTION_VALUE_TYPES after the rename so the rule keeps matching.`);
    }
  }

  for (const type of SESSION_PROJECTION_VALUE_TYPES) {
    const canonicalStore = `
    @Observable
    final class SessionStore {
      var values: [${type}] = []
    }
  `;
    if (observableSessionArrayViolations(canonicalStore).length !== 1) {
      addError(`Session-projection guard self-test failed to block a non-private Observable [${type}] array.`);
    }
  }

  const blockedFacadeObservers = `
    struct PanelView: View {
      @ObservedObject var viewModel: PickySessionListViewModel
      @EnvironmentObject private var injected: PickySessionListViewModel
      @StateObject var owned: PickySessionListViewModel
    }
  `;
  const allowedNarrowObserver = `
    struct PanelView: View {
      @ObservedObject var viewModel: PickySessionDockStore
      let commands: PickySessionCommands
    }
  `;
  if (facadeObservationViolations(blockedFacadeObservers).length !== 3) {
    addError("Session-projection guard self-test failed to block views observing the concrete fa\u00e7ade.");
  }
  if (facadeObservationViolations(allowedNarrowObserver).length !== 0) {
    addError("Session-projection guard self-test incorrectly blocked a narrow projection observer.");
  }
  if (facadeObservationCount() !== FACADE_OBSERVATION_BASELINE) {
    addError(`Session-projection guard self-test fa\u00e7ade observation count drifted from its recorded baseline ${FACADE_OBSERVATION_BASELINE}.`);
  }
  const blockedIndex = `
    func replace(_ runs: [PickySubagentRun]) {
      runsByID = Dictionary(uniqueKeysWithValues: runs.map { ($0.id, $0) })
    }
  `;
  const allowedIndex = `
    func replace(_ runs: [PickySubagentRun]) {
      runsByID = Dictionary(runs.map { ($0.id, $0) }, uniquingKeysWith: lastProjectionValueWins)
    }
  `;
  if (trappingDictionaryViolations(blockedIndex).length !== 1) {
    addError("Session-projection guard self-test failed to block a trapping projection index.");
  }
  if (trappingDictionaryViolations(allowedIndex).length !== 0) {
    addError("Session-projection guard self-test incorrectly blocked a duplicate-tolerant projection index.");
  }
  if (projectionTrappingDictionaryFiles().length !== 0) {
    addError(`Session-projection guard self-test found trapping projection indexes still present: ${projectionTrappingDictionaryFiles().join(", ")}.`);
  }

  if (settlePumpBaselineExceedsCeiling(SETTLE_PUMP_BASELINE)) {
    addError(`Session-projection guard self-test settle() baseline ${SETTLE_PUMP_BASELINE} exceeds the hard lower-only ceiling ${SETTLE_PUMP_HARD_CEILING}.`);
  }
  if (!settlePumpBaselineExceedsCeiling(SETTLE_PUMP_HARD_CEILING + 1)) {
    addError("Session-projection guard self-test failed to reject a raised settle() baseline.");
  }
  if (settlePumpCount() !== SETTLE_PUMP_BASELINE) {
    addError(`Session-projection guard self-test settle() count drifted from its recorded baseline ${SETTLE_PUMP_BASELINE}. Lower the pin when waits are converted; never raise it.`);
  }

  const blockedStore = `
    @Observable
    final class SessionStore {
      var cards: [SessionCard] = []
      var messages: [PickySessionMessage] = []
      var sessions: [PickyAgentSession] = []
    }
  `;
  const blockedAccessModifiedStore = `
    @Observable
    final class SessionStore {
      internal var cards: [SessionCard] = []
      public private(set) var messages: [PickySessionMessage] = []
      package var sessions: [PickyAgentSession] = []
      static var cachedCards: [SessionCard] = []
      private(set) var cachedMessages: [PickySessionMessage] = []
      private static var cachedSessions: [PickyAgentSession] = []
    }
  `;
  const allowedPrivateStore = `
    @Observable
    final class SessionStore {
      private var cards: [SessionCard] = []
    }
  `;
  const allowedNonObservableStore = `
    final class SessionStore {
      var cards: [SessionCard] = []
    }
  `;

  if (observableSessionArrayViolations(blockedStore).length !== 3) {
    addError("Session-projection guard self-test failed to block non-private Observable session arrays.");
  }
  if (observableSessionArrayViolations(blockedAccessModifiedStore).length !== 6) {
    addError("Session-projection guard self-test failed to block access-modified Observable session arrays.");
  }
  if (observableSessionArrayViolations(allowedPrivateStore).length !== 0) {
    addError("Session-projection guard self-test incorrectly blocked a private Observable session array.");
  }
  if (observableSessionArrayViolations(allowedNonObservableStore).length !== 0) {
    addError("Session-projection guard self-test incorrectly blocked a non-Observable store.");
  }
  if (hudSessionListViewModelReferenceCount() !== HUD_SESSION_LIST_VIEW_MODEL_REFERENCE_BASELINE) {
    addError("Session-projection guard self-test HUD reference count drifted from its recorded baseline.");
  }
  if (hudSessionListViewModelReferenceExceedsBaseline(HUD_SESSION_LIST_VIEW_MODEL_REFERENCE_BASELINE)) {
    addError("Session-projection guard self-test incorrectly rejected the HUD reference baseline.");
  }
  if (!hudSessionListViewModelReferenceExceedsBaseline(HUD_SESSION_LIST_VIEW_MODEL_REFERENCE_BASELINE + 1)) {
    addError("Session-projection guard self-test failed to reject HUD references above the baseline.");
  }
}

function checkTestWindowReleasePolicy() {
  // NSWindow/NSPanel default to isReleasedWhenClosed = true. A test that closes
  // one under ARC over-releases it, and the crash surfaces much later inside an
  // unrelated autorelease pool drain, blaming whichever test happens to be
  // running. Production window controllers already opt out; tests must too.
  for (const file of walk("PickyTests", (candidate) => candidate.endsWith(".swift"))) {
    const text = fs.readFileSync(file, "utf8");
    if (!/NS(Window|Panel)\s*\(/.test(text)) continue;
    if (!/\.close\(\)/.test(text)) continue;
    if (/isReleasedWhenClosed\s*=\s*false/.test(text)) continue;
    addError(
      `${rel(file)} closes an NSWindow/NSPanel without setting isReleasedWhenClosed = false. ` +
        "ARC then double-releases the window and crashes the test host during a later autorelease drain."
    );
  }
}

function checkFileSizeRatchet() {
  // Hard ratchet: existing oversized files may only shrink. Growing past the
  // pinned ratchet, or adding a new file above the threshold, is an error.
  // When a refactor lowers a file below its ratchet, tighten the pin to the
  // new size + small headroom (or delete the entry once under the threshold).
  const thresholds = {
    swift: 1500,
    ts: 1500,
  };
  const allowlist = new Map([
    ["Picky/PickySessionViewModel.swift", 2040],
    ["Picky/Companion/CompanionManager.swift", 2370],
    ["Picky/Interaction/PickyInteractionReducer.swift", 1370],
    ["Picky/Overlay/BlueCursorView.swift", 1700],
    ["Picky/Protocol/PickyAgentProtocol.swift", 1249],
    ["agentd/src/session-supervisor.ts", 1965],
    // `agentd/src/runtime/pi-sdk-runtime.ts` kept a 1539 pin until its adapters
    // moved out; at 301 lines it is back under the plain threshold, so the
    // exception is gone rather than parked.
  ]);

  const swiftFiles = walk("Picky", (file) => file.endsWith(".swift"));
  const tsFiles = walk("agentd/src", (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !rel(file).includes("/__tests__/"));

  const webFiles = [...webPackages.webSourceFiles(ruleContext()), ...webPackages.clientCoreFiles(ruleContext()).filter((file) => !file.endsWith(".test.ts"))].filter((file) => /\.tsx?$/.test(file));

  for (const file of [...swiftFiles, ...tsFiles, ...webFiles]) {
    const relative = rel(file);
    const ext = relative.endsWith(".swift") ? "swift" : "ts";
    const lines = lineCount(file);
    const allowedMax = allowlist.get(relative);
    if (allowedMax !== undefined) {
      if (lines > allowedMax) addError(`${relative} grew to ${lines} lines, above ratchet ${allowedMax}. Shrink the file; do not raise the ratchet.`);
      continue;
    }
    if (lines > thresholds[ext]) {
      addError(`${relative} is ${lines} lines, above the ${ext} file-size limit ${thresholds[ext]}. Split by responsibility (docs/refactoring-principles.md) or, for a deliberate exception, add a pinned ratchet entry in checkFileSizeRatchet.`);
    }
  }

  const groups = checkSwiftTypeGroupRatchet(swiftFiles, thresholds.swift);
  checkRatchetPinsDidNotIncrease(groups, thresholds);
}

// `Foo.swift` plus every `Foo+Role.swift` extension file form one type group.
// Extension files split compilation units, not state ownership, so the group
// total is the real facade size and must obey the same lower-only ratchet.
function swiftTypeGroupStem(relativePath) {
  const name = path.posix.basename(relativePath, ".swift");
  const plus = name.indexOf("+");
  return plus === -1 ? name : name.slice(0, plus);
}

const SWIFT_TYPE_GROUP_RATCHET = new Map([
  ["CompanionManager", 3817],
  ["PickySessionViewModel", 2610],
  ["PickyHUDOverlayManager", 1634],
  ["PickyHUDDockRailView", 1553],
  // Already under the 1500 group threshold. The pin stays so the group cannot
  // drift back up to it.
  ["PickyAgentClientRouter", 764],
]);

function swiftExtensionBlockLineCount(source, stem) {
  const lines = stripSwiftCommentsAndStrings(source).split("\n");
  const opener = new RegExp(`^extension\\s+${stem.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}\\s*(?::[^\\{]*)?\\{`);
  let count = 0;
  for (let index = 0; index < lines.length; index += 1) {
    if (!opener.test(lines[index])) continue;
    let depth = 0;
    for (; index < lines.length; index += 1) {
      for (const character of lines[index]) {
        if (character === "{") depth += 1;
        if (character === "}") depth -= 1;
      }
      count += 1;
      if (depth === 0) break;
    }
  }
  return count;
}

function swiftTypeGroups(swiftFiles) {
  const groups = new Map();
  for (const file of swiftFiles) {
    const relative = rel(file);
    const stem = swiftTypeGroupStem(relative);
    const group = groups.get(stem) ?? { lines: 0, files: [], extensionContributors: [] };
    group.lines += lineCount(file);
    group.files.push(relative);
    groups.set(stem, group);
  }

  const stems = new Set([
    ...SWIFT_TYPE_GROUP_RATCHET.keys(),
    ...[...groups].filter(([, group]) => group.files.length >= 2).map(([stem]) => stem),
  ]);
  for (const stem of stems) {
    const group = groups.get(stem) ?? { lines: 0, files: [], extensionContributors: [] };
    for (const file of swiftFiles) {
      const relative = rel(file);
      if (swiftTypeGroupStem(relative) === stem) continue;
      const extensionLines = swiftExtensionBlockLineCount(fs.readFileSync(file, "utf8"), stem);
      if (extensionLines === 0) continue;
      group.lines += extensionLines;
      group.extensionContributors.push(`${relative} (${extensionLines} extension lines)`);
    }
    groups.set(stem, group);
  }
  return groups;
}

function checkSwiftTypeGroupRatchet(swiftFiles, threshold) {
  const groups = swiftTypeGroups(swiftFiles);
  for (const [stem, group] of groups) {
    if (group.files.length < 2 && !SWIFT_TYPE_GROUP_RATCHET.has(stem)) continue;
    const contributors = group.extensionContributors.length === 0 ? "" : ` Extension blocks: ${group.extensionContributors.join(", ")}.`;
    const allowedMax = SWIFT_TYPE_GROUP_RATCHET.get(stem);
    if (allowedMax !== undefined) {
      if (group.lines > allowedMax) addError(`Swift type group ${stem} grew to ${group.lines} lines across ${group.files.length} files, above ratchet ${allowedMax}. Move a coherent responsibility to its own owner; do not raise the ratchet or add another +Extension file.${contributors}`);
      continue;
    }
    if (group.lines > threshold) {
      addError(`Swift type group ${stem} spans ${group.lines} lines across ${group.files.join(", ")}, above the ${threshold}-line limit. +Extension files do not reduce facade size; split by owner or add a pinned entry in SWIFT_TYPE_GROUP_RATCHET.${contributors}`);
    }
  }
  return groups;
}

function checkSwiftTypeGroupRatchetFixtures() {
  const cases = [
    ["Picky/Companion/CompanionManager.swift", "CompanionManager"],
    ["Picky/Companion/CompanionManager+AgentAnnotationOverlay.swift", "CompanionManager"],
    ["Picky/Sessions/Projection/PickySessionViewModel+DiffStore.swift", "PickySessionViewModel"],
    ["Picky/HUD/PickyHUDView.swift", "PickyHUDView"],
  ];
  for (const [input, expected] of cases) {
    const actual = swiftTypeGroupStem(input);
    if (actual !== expected) addError(`Type-group ratchet self-test: ${input} resolved to ${actual}, expected ${expected}.`);
  }
  const extensions = `
extension CompanionManager {
  func first() {}
  func second() {}
}
extension Other {
  func ignored() {}
}
`;
  if (swiftExtensionBlockLineCount(extensions, "CompanionManager") !== 4) {
    addError("Type-group ratchet self-test failed to count a top-level CompanionManager extension block.");
  }
}

function extractRatchetPins(source) {
  const entries = (text, prefix) => [...text.matchAll(/\[\s*["']([^"']+)["']\s*,\s*(\d+)\s*\]/g)]
    .map(([, name, pin]) => [`${prefix}:${name}`, Number(pin)]);
  const groups = source.match(/const SWIFT_TYPE_GROUP_RATCHET = new Map\(\[([\s\S]*?)\]\);/)?.[1] ?? "";
  const files = source.match(/function checkFileSizeRatchet\(\) \{[\s\S]*?const allowlist = new Map\(\[([\s\S]*?)\]\);/)?.[1] ?? "";
  return new Map([...entries(groups, "group"), ...entries(files, "file")]);
}

// Pins are compared by path, so moving a file would otherwise erase its
// history: the base pin points at a path that no longer exists ("removed, and
// no longer above threshold" => allowed) while the pin at the new path looks
// brand new and can be set to any value. Git's own rename detection restores
// the link without a hand-maintained alias table.
function detectRatchetPinRenames(baseRef) {
  const output = execFileSync(
    "git",
    ["diff", "-M", "--name-status", "--diff-filter=R", baseRef, "--"],
    { cwd: root, encoding: "utf8" }
  );
  const renames = new Map();
  for (const line of output.split("\n")) {
    const [status, from, to] = line.split("\t");
    if (!status?.startsWith("R") || !from || !to) continue;
    renames.set(from, to);
  }
  return renames;
}

function ratchetPinChanges(baseSource, currentSource, isStillAboveThreshold, renames = new Map()) {
  const basePins = extractRatchetPins(baseSource);
  const currentPins = extractRatchetPins(currentSource);
  // Only file pins carry a path. Swift type groups are keyed by type name, so
  // a file move keeps the same group entry and needs no remapping.
  const followRename = (entry) => {
    if (!entry.startsWith("file:")) return entry;
    const movedTo = renames.get(entry.slice("file:".length));
    return movedTo ? `file:${movedTo}` : entry;
  };
  return [...basePins].flatMap(([entry, basePin]) => {
    const tracked = followRename(entry);
    const moved = tracked === entry ? "" : ` (moved to ${tracked.slice("file:".length)})`;
    const currentPin = currentPins.get(tracked);
    if (currentPin !== undefined && currentPin > basePin) return [`${entry}${moved} pin increased from ${basePin} to ${currentPin}.`];
    if (currentPin === undefined && isStillAboveThreshold(tracked)) return [`${entry}${moved} pin was removed while it remains above its size threshold.`];
    return [];
  });
}

function checkRatchetPinsDidNotIncrease(groups, thresholds) {
  const baseRef = process.env.PICKY_ARCH_GUARD_BASE_REF || (() => {
    try { return execFileSync("git", ["rev-parse", "--verify", "--quiet", "origin/main"], { cwd: root, encoding: "utf8" }).trim() ? "origin/main" : undefined; } catch { return undefined; }
  })();
  if (!baseRef) {
    console.log("ratchet pin history check skipped: no base ref");
    return;
  }
  let baseSource;
  try { baseSource = execFileSync("git", ["show", `${baseRef}:scripts/check-architecture-rules.js`], { cwd: root, encoding: "utf8" }); } catch {
    addError(`Unable to read ratchet pins from ${baseRef}.`);
    return;
  }
  const isStillAboveThreshold = (entry) => {
    const [kind, name] = entry.split(":", 2);
    if (kind === "group") return (groups.get(name)?.lines ?? 0) > thresholds.swift;
    const file = path.join(root, name);
    return fs.existsSync(file) && lineCount(file) > (name.endsWith(".swift") ? thresholds.swift : thresholds.ts);
  };
  let renames;
  try {
    renames = detectRatchetPinRenames(baseRef);
  } catch (error) {
    // Degrade to plain path comparison rather than failing the whole guard on
    // a git hiccup, but say so: in this mode a moved file's pin history is not
    // enforced. Working-tree moves that were never `git add`ed are invisible to
    // rename detection for the same reason and fall back the same way.
    renames = new Map();
    console.warn(`warning: ratchet pin rename detection unavailable (${error.message.split("\n")[0]}); moved-file pins are compared by path only.`);
  }
  for (const change of ratchetPinChanges(baseSource, read("scripts/check-architecture-rules.js"), isStillAboveThreshold, renames)) addError(`Ratchet history check: ${change}`);
}

function checkRatchetPinFixtures() {
  const base = `const SWIFT_TYPE_GROUP_RATCHET = new Map([["Group", 10]]);\nfunction checkFileSizeRatchet() { const allowlist = new Map([["File.swift", 20]]); }`;
  const current = `const SWIFT_TYPE_GROUP_RATCHET = new Map([["Group", 11]]);\nfunction checkFileSizeRatchet() { const allowlist = new Map([]); }`;
  const pins = extractRatchetPins(base);
  if (pins.get("group:Group") !== 10 || pins.get("file:File.swift") !== 20) addError("Ratchet pin self-test failed to extract numeric pins.");
  const changes = ratchetPinChanges(base, current, (entry) => entry === "file:File.swift");
  if (changes.length !== 2) addError("Ratchet pin self-test failed to reject a raised or removed active pin.");

  // A moved file keeps its pin history: the base pin is compared against the
  // pin at its new path, not treated as a fresh unpinned entry.
  const renames = new Map([["Old/File.swift", "New/File.swift"]]);
  const movedPin = (pin) => `function checkFileSizeRatchet() { const allowlist = new Map([["New/File.swift", ${pin}]]); }`;
  const basePinned = `function checkFileSizeRatchet() { const allowlist = new Map([["Old/File.swift", 20]]); }`;
  const alwaysAbove = () => true;
  if (ratchetPinChanges(basePinned, movedPin(30), alwaysAbove, renames).length !== 1) {
    addError("Ratchet pin self-test failed to reject a raised pin on a moved file.");
  }
  if (ratchetPinChanges(basePinned, movedPin(10), alwaysAbove, renames).length !== 0) {
    addError("Ratchet pin self-test rejected a lowered pin on a moved file.");
  }
  // Documents the degraded mode: without rename data the old path is simply
  // gone and below threshold, so the move escapes history. That is why the
  // caller warns loudly when git rename detection is unavailable.
  if (ratchetPinChanges(basePinned, movedPin(30), () => false, new Map()).length !== 0) {
    addError("Ratchet pin self-test expected path-only fallback without rename data.");
  }
}

function finish() {
  for (const warning of warnings) console.warn(`warning: ${warning}`);
  for (const error of errors) console.error(`error: ${error}`);

  if (errors.length > 0 || (strict && warnings.length > 0)) {
    console.error(`Architecture guard failed with ${errors.length} error(s), ${warnings.length} warning(s).`);
    process.exit(1);
  }

  console.log(`Architecture guard passed with ${warnings.length} warning(s).`);
}

// The measured Hub settings focus path must not regain SwiftUI's attributed
// menu-item refresh. Other surfaces remain outside this deliberately narrow
// migration; their controls require their own evidence before replacement.
function hasUncachedHubPicker(source) {
  // A bare Picker defaults to a menu on macOS; checking only .menu would
  // allow the same expensive adapter back in through an omitted style.
  return /\bPicker\b|\.pickerStyle\s*\(\s*(?:\.menu\b|(?:SwiftUI\.)?MenuPickerStyle\s*\()/.test(stripSwiftCommentsAndStrings(source));
}

function checkHubSettingsMenuBoundary() {
  const file = "Picky/Hub/Pages/PickyHubSettingsPage.swift";
  if (hasUncachedHubPicker(read(file))) {
    addError(`${file}: use PickyNativeMenuPicker for menu choices. Focus-only updates must not resolve/rebuild menu labels; see docs/hub-focus-perf.md.`);
  }
  const blocked = ["Picker(selection: selection) { choices }", "Picker(choices).pickerStyle(.menu)", "view.pickerStyle(\n MenuPickerStyle()\n)", "view.pickerStyle(SwiftUI.MenuPickerStyle())"];
  const allowed = ["view.pickerStyle(.segmented)", "PickyNativeMenuPicker(title: title, selection: selection, options: options)", "// .pickerStyle(.menu)\nText(\".pickerStyle(.menu)\")"];
  if (blocked.some((source) => !hasUncachedHubPicker(source)) || allowed.some(hasUncachedHubPicker)) {
    addError("Hub settings menu boundary self-test failed.");
  }
}

// SwiftUI's .popover always uses the system presentation transition. AppKit
// popovers must go through the one adapter that sets animates=false before show.
function hasUnmanagedSwiftPopover(source) {
  const code = stripSwiftCommentsAndStrings(source);
  return /(?:\.\s*|\b)popover\s*\(|\bNSPopover\b|\.animates\s*=\s*true\b/.test(code);
}

function checkInstantPopoverBoundary() {
  const owner = "Picky/App/PickyInstantPopover.swift";
  const implementation = read(owner);
  const code = stripSwiftCommentsAndStrings(implementation);
  const disableIndex = code.indexOf("popover.animates = false");
  const showIndex = code.indexOf("popover.show(");
  if ((code.match(/\bNSPopover\s*\(/g) ?? []).length !== 1 || disableIndex < 0 || showIndex < disableIndex ||
      /(?:\.\s*|\b)popover\s*\(|\.animates\s*=\s*true\b/.test(code)) {
    addError(`${owner} must own the only NSPopover and disable animation before presenting it.`);
  }
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift") && rel(candidate) !== owner)) {
    if (hasUnmanagedSwiftPopover(fs.readFileSync(file, "utf8"))) {
      addError(`${rel(file)}: use pickyInstantPopover; raw SwiftUI/AppKit popovers can animate.`);
    }
  }
  const blocked = ["view.popover(isPresented: flag) {}", "popover(isPresented: flag) {}", "NSPopover()", "NSPopover.init()", "popover.animates = true"];
  const allowed = ["view.pickyInstantPopover(isPresented: flag) {}", "// view.popover(isPresented: flag)\nText(\"NSPopover()\")"];
  if (blocked.some((sample) => !hasUnmanagedSwiftPopover(sample)) || allowed.some(hasUnmanagedSwiftPopover)) {
    addError("Instant popover boundary self-test failed.");
  }
}

// @AppStorage invalidates its view on a write to *any* key in the same
// UserDefaults domain, not just its own. The composer persists drafts there,
// so one @AppStorage in the HUD re-rendered every turn card per keystroke.
// Read defaults once into @State and write explicitly when an edit ends.
function hasAppStorage(source) {
  return /@AppStorage\b/.test(stripSwiftCommentsAndStrings(source));
}

function checkAppStorageBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    if (hasAppStorage(fs.readFileSync(file, "utf8"))) {
      addError(`${rel(file)}: @AppStorage re-renders on unrelated defaults writes; read into @State and persist explicitly.`);
    }
  }
  const blocked = ["@AppStorage(\"k\") var v = 0", "@AppStorage(key, store: d) private var v = 1.0"];
  const allowed = ["// @AppStorage(\"k\")", "Text(\"@AppStorage\")", "@State private var v = 0"];
  if (blocked.some((sample) => !hasAppStorage(sample)) || allowed.some(hasAppStorage)) {
    addError("AppStorage boundary self-test failed.");
  }
}

// The Host runs git and gh now (step 3a of docs/multi-platform-plan.md, section 7): the review window, the HUD chip,
// push and pull, and the PR badge ask it through PickyRepositoryQueryBroker. The app's own git code lived on only for the
// field comparison and was deleted in step 3a-3c; a second copy would give the Mac and the phone different answers again,
// and a Tauri or Electron client would have to copy it too. A source file that starts processes must not name git or gh as
// the program or its first argument (`/usr/bin/env` + ["git", ...], a path ending in /git, a "git -C ..." shell string).
const swiftGitProgramPatterns = [
  /"[^"\n]*\/(?:git|gh)"/, // an absolute path to the program: "/usr/bin/git"
  /"(?:git|gh)(?:\s[^"\n]*)?"/, // the program as an argument or a shell string: ["git", "-C", cwd], "git status"
];

function startsSwiftProcess(code) {
  return /\bProcess\s*\(\s*\)|\bNSTask\b|\bposix_spawn\b|\bPickyProcessRunner\b/.test(code);
}

function hasSwiftGitProcess(source) {
  const code = stripSwiftComments(source);
  return startsSwiftProcess(code) && swiftGitProgramPatterns.some((pattern) => pattern.test(code));
}

function checkAppRunsNoGit() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    if (hasSwiftGitProcess(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: starts git or gh in the app. The Host runs them (agentd/src/host/repository); ask it through ` +
          "PickyRepositoryQueryBroker, so the Mac, the phone, and other clients get one answer (docs/multi-platform-plan.md section 7).",
      );
    }
  }
  const blocked = [
    'let process = Process()\nprocess.executableURL = URL(fileURLWithPath: "/usr/bin/env")\nprocess.arguments = ["git", "-C", cwd] + arguments',
    'let process = Process()\nprocess.executableURL = URL(fileURLWithPath: "/usr/bin/git")',
    'let process = Process()\nprocess.arguments = ["gh"] + arguments',
    'let task = Process()\ntask.arguments = ["-c", "git status --porcelain"]',
    'let process = Process()\nlet arguments = ["git"]',
  ];
  const allowed = [
    'let process = Process()\n// process.arguments = ["git", "status"]\nprocess.executableURL = URL(fileURLWithPath: "/usr/bin/sample")',
    'let process = Process()\nprocess.executableURL = URL(fileURLWithPath: "/usr/bin/env")\nprocess.arguments = ["node", "git-helper.js"]',
    'Text("git status")', // user-facing text in a file that starts no process
    'let label = "digit"\nlet process = Process()',
  ];
  if (blocked.some((sample) => !hasSwiftGitProcess(sample)) || allowed.some(hasSwiftGitProcess)) {
    addError("App git boundary self-test failed.");
  }
}

// A repeating animation attached with `.animation(_:value:)` or started by
// `withAnimation` in `onAppear` also animates the view's layout position, so
// the first-layout shift is replayed forever and indicator dots jump around.
// `pickyRepeatingPulse` scopes the repeat to opacity; it is the only owner.
const repeatForeverOwner = "Picky/PickyRepeatingPulse.swift";

function hasRepeatForever(source) {
  return /\brepeatForever\b/.test(stripSwiftCommentsAndStrings(source));
}

// Anthropic bills a Claude subscription request as extra usage when one of its tools is named
// `mcp_...` (single underscore; Pi's own `mcp__server__tool` names are fine). With no extra usage
// left, every main-agent turn failed with a 400 once the main agent got `mcp_server_config`
// (2026-11-05). Tool names Picky defines live as string literals in these directories.
const toolNameDirs = ["agentd/src/runtime", "agentd/src/application", "agentd/src/domain", "agentd/src/features", "pi-extensions"];
const mcpPrefixedLiteral = /["'`]mcp_[a-z0-9][a-z0-9_]*["'`]/;

function checkMcpPrefixedToolNames() {
  for (const dir of toolNameDirs) {
    for (const file of walk(dir, (candidate) => /\.(ts|js|mjs)$/.test(candidate) && !/\.test\.ts$/.test(candidate) && !candidate.includes("node_modules"))) {
      // Comment lines may quote Pi's own event names (`mcp_servers_change`); only code defines a tool name.
      const code = fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join("\n");
      const match = code.match(mcpPrefixedLiteral);
      if (match) {
        addError(
          `${rel(file)}: ${match[0]} looks like a tool name starting with mcp_; Anthropic bills a request carrying such a tool ` +
            "as extra usage and rejects it with a 400 when none is left. Pick a name that does not start with mcp_.",
        );
      }
    }
  }
  const blocked = ['export const TOOL = "mcp_server_config";', "name: 'mcp_foo',"];
  const allowed = ['name: "manage_mcp_servers"', '"mcp__picky__server_config"', "picky mcp-add"];
  if (blocked.some((sample) => !mcpPrefixedLiteral.test(sample)) || allowed.some((sample) => mcpPrefixedLiteral.test(sample))) {
    addError("mcp_ tool name guard self-test failed.");
  }
}

// A `before_agent_start` handler that returns `systemPrompt` replaces Pi's prompt for the run. Pi then
// rebuilds the head of every request each turn, and any change in any part of the prompt (an MCP
// server that connected, a memory that was saved, an edited AGENTS.md) makes the session pay for its
// whole conversation again: the provider's prompt cache is keyed on the head. Left as named
// sections, Pi keeps the head and appends the changed section to the conversation. One handler that
// returns a prompt turns that off for the whole session, and until 2026-11-17 Picky's memory, Vault,
// and main-agent rules all did (26 system_changed cache misses in 28 hours from the MCP server list
// alone). Picky adds to the prompt with setPromptSection only.
const systemPromptReplacers = new Map([
  // The one place that may append to a prompt another extension already replaced: Pi ignores sections then.
  ["agentd/src/runtime/picky-prompt-sections.ts", "appends to an already replaced prompt"],
  // The persona of a subagent session the user switched into; the same text for the whole session.
  ["agentd/vendor/async-task-providers/packages/subagent/commands.ts", "subagent persona of a switched-into session"],
]);

function replacesSystemPrompt(source) {
  const code = source
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
  // A handler written where it is registered, or one written apart and typed or named as a handler.
  const handler = /["'`]before_agent_start["'`]|BeforeAgentStartEventResult|handleBeforeAgentStart/.test(code);
  return handler && /\bsystemPrompt\s*:/.test(code);
}

function checkSystemPromptReplacers() {
  for (const dir of ["agentd/src", "agentd/vendor", "pi-extensions"]) {
    for (const file of walk(dir, (candidate) => /\.(ts|js|mjs)$/.test(candidate) && !/\.test\.[a-z]+$/.test(candidate) && !/\/(fixtures|node_modules|dist)\//.test(candidate))) {
      if (systemPromptReplacers.has(rel(file)) || !replacesSystemPrompt(fs.readFileSync(file, "utf8"))) continue;
      addError(
        `${rel(file)}: a before_agent_start handler here returns systemPrompt, which replaces Pi's prompt. Pi then rebuilds the head ` +
          "of every request each turn, so any change anywhere in the prompt makes every running session rewrite its prompt cache. " +
          "Set a named section with setPromptSection (agentd/src/runtime/picky-prompt-sections.ts) and return its result instead. " +
          "Text that changes often belongs in a message, as agentd/src/features/memory/memory-index.ts does.",
      );
    }
  }
  for (const file of systemPromptReplacers.keys()) {
    if (!fs.existsSync(path.join(root, file))) addError(`${file}: listed in systemPromptReplacers but missing; remove the entry.`);
  }
  const blocked = [
    'pi.on("before_agent_start", async (event) => ({ systemPrompt: event.systemPrompt + (await list()) }));',
    "export function apply(event: Event): BeforeAgentStartEventResult | undefined { return { systemPrompt: `${event.systemPrompt}\\n${text}` }; }",
  ];
  const allowed = [
    'pi.on("before_agent_start", (event) => { event.systemPromptOptions.sections.x = "y"; return undefined; });',
    'pi.on("before_agent_start", (event) => setPromptSection(event, VAULT_SECTION, text));',
    "// pi.on(\"before_agent_start\", () => ({ systemPrompt: text }))",
    "await completeSimple(model, { systemPrompt: input.system, messages });",
  ];
  if (blocked.some((sample) => !replacesSystemPrompt(sample)) || allowed.some(replacesSystemPrompt)) {
    addError("system prompt replacer guard self-test failed.");
  }
}

// A `context` handler sees the conversation without Pi's system messages. When it returns a changed
// list, Pi folds every system message (prompt sections that changed since the session began, tools
// added later) into one new head, so the request shares no cached prefix with the one before it. The
// running reminders of background jobs and subagent runs did this until 2026-11-19: the first request
// with a pending job in a session whose prompt had changed wrote its whole conversation to the cache
// again. `context_with_system` hands the handler the full list and keeps what it returns.
const legacyContextHandler = /\.on\(\s*["'`]context["'`]/;

function registersLegacyContextHandler(source) {
  return source
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .some((line) => legacyContextHandler.test(line));
}

function checkLegacyContextHandlers() {
  for (const dir of ["agentd/src", "agentd/vendor", "pi-extensions"]) {
    for (const file of walk(dir, (candidate) => /\.(ts|js|mjs)$/.test(candidate) && !/\.test\.[a-z]+$/.test(candidate) && !/\/(fixtures|node_modules|dist)\//.test(candidate))) {
      if (!registersLegacyContextHandler(fs.readFileSync(file, "utf8"))) continue;
      addError(
        `${rel(file)}: handles Pi's "context" event. A context handler that changes the message list makes Pi fold its system ` +
          "messages (changed prompt sections, tools added later) into a new head, and the session rewrites its whole prompt cache. " +
          'Handle "context_with_system" instead and leave the system messages where they are.',
      );
    }
  }
  const blocked = ['pi.on("context", (event) => ({ messages: event.messages.slice(-10) }));', "api.on('context', handler);"];
  const allowed = [
    'pi.on("context_with_system", (event) => ({ messages: event.messages }));',
    '// pi.on("context", handler)',
    'emitter.on("contextmenu", open);',
  ];
  if (blocked.some((sample) => !registersLegacyContextHandler(sample)) || allowed.some(registersLegacyContextHandler)) {
    addError("legacy context handler guard self-test failed.");
  }
}

function checkRepeatForeverBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    if (rel(file) === repeatForeverOwner) continue;
    if (hasRepeatForever(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: repeatForever replays layout shifts forever (dots jump around); ` +
          `use .pickyRepeatingPulse for fades or a TimelineView(.animation) clock for motion (see ${repeatForeverOwner}).`,
      );
    }
  }
  const blocked = [
    ".animation(.easeInOut.repeatForever(autoreverses: true), value: on)",
    "withAnimation(Animation.linear(duration: 1).repeatForever()) { on = true }",
  ];
  const allowed = ["// .repeatForever()", 'Text("repeatForever")', ".pickyRepeatingPulse(dimmedOpacity: 0.4, halfPeriod: 0.5)"];
  if (blocked.some((sample) => !hasRepeatForever(sample)) || allowed.some(hasRepeatForever)) {
    addError("repeatForever boundary self-test failed.");
  }
}

// A theme color (docs/ui-customization-plan.md) is read from the live theme each time it is drawn. A SwiftUI
// `Color` kept in a `static let` is read once, so it stays at the theme that was in use then and the view
// that draws it ignores every later theme. A `static let` may keep `NSColor(<token>)`: that color is
// dynamic and looks its value up on each redraw. A CGColor or an alpha-adjusted NSColor is already resolved.
const themeTokenPattern = /\b(?:DS\.(?:Colors|GroupAccent|Syntax)|PickyHubTheme\.Colors)\.(?!blue\d|overlayCursor)\w+/;
// `NSColor(<token>)` with nothing chained after it: `.cgColor` or `.withAlphaComponent(...)` would resolve it for good.
const liveNSColorOfToken = /\bNSColor\(\s*(?:DS\.(?:Colors|GroupAccent|Syntax)|PickyHubTheme\.Colors)(?:\.\w+)+?(?:\.opacity\([^()]*\))?\s*\)(?!\s*\.)/g;

function staticThemeColorCaptures(source) {
  const code = stripSwiftCommentsAndStrings(source);
  const captures = [];
  const declaration = /\bstatic\s+let\s+(\w+)[^=\n{]*=/g;
  let match;
  while ((match = declaration.exec(code)) !== null) {
    // The initializer runs to the end of the line on which its brackets close.
    let depth = 0;
    let end = declaration.lastIndex;
    for (; end < code.length; end += 1) {
      const ch = code[end];
      if (ch === "(" || ch === "[" || ch === "{") depth += 1;
      else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
      else if (ch === "\n" && depth <= 0) break;
    }
    const initializer = code.slice(declaration.lastIndex, end);
    if (themeTokenPattern.test(initializer.replace(liveNSColorOfToken, ""))) captures.push(match[1]);
  }
  return captures;
}

function checkThemeColorCaptureBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    for (const name of staticThemeColorCaptures(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: static let ${name} keeps a theme color from the theme in use when it was first read, so it ignores ` +
          "a theme applied later; make it a computed `static var`, or keep `NSColor(<token>)`, which stays live (see Picky/Theme/PickyThemeStore.swift).",
      );
    }
  }
  const blocked = [
    "static let tint = DS.Colors.accent",
    "private static let fill: Color = DS.GroupAccent.teal.opacity(0.2)",
    "static let palette = Palette(\n    on: PickyHubTheme.Colors.action,\n    off: .clear\n)",
    "static let stroke = NSColor(DS.Colors.borderSubtle).cgColor",
    "static let dim = NSColor(DS.Colors.textPrimary).withAlphaComponent(0.4)",
    "static let field = DS.Colors.Composer.background",
    "static let caret = NSColor(DS.Colors.Composer.text).cgColor",
  ];
  const allowed = [
    "static var tint: Color { DS.Colors.accent }",
    "static let surface = NSColor(DS.Colors.surface1)",
    "static let wash = NSColor(PickyHubTheme.Colors.action.opacity(0.2))",
    "static let code: [Kind: NSColor] = [\n    .keyword: NSColor(DS.Syntax.keyword),\n    .string: NSColor(DS.Syntax.string),\n]",
    "static let typed = NSColor(DS.Colors.Composer.text)",
    "static let cursor = DS.Colors.overlayCursorBlue.opacity(0.4)",
    "static let scale = DS.Colors.blue500",
    "static let gap = DS.Spacing.space2",
    "// static let tint = DS.Colors.accent",
    "static let width: CGFloat = 4\nvar tint: Color { DS.Colors.accent }",
  ];
  if (blocked.some((sample) => staticThemeColorCaptures(sample).length === 0) || allowed.some((sample) => staticThemeColorCaptures(sample).length > 0)) {
    addError("Theme color capture boundary self-test failed.");
  }
}

// Text drawn with the system's label color follows the appearance, not the theme: a theme whose
// surfaces are dark in light appearance left what the user typed black on black, and nothing the
// theme checks could see it (docs/ui-customization-plan.md, section 12.5). Text is drawn with a
// theme token. A control the system draws whole (a bezel button, a menu) keeps its own colors.
function systemTextColorUses(source) {
  const code = stripSwiftCommentsAndStrings(source);
  // `.labelColor` as a value (after `(`, `:`, `=`, `?`, a space) or `NSColor.labelColor`; a property of that
  // name on another value (`style.labelColor`) is not the system color.
  return /(?:\bNSColor\s*|(?<![\w)\]?!]))\.(?:labelColor|secondaryLabelColor|tertiaryLabelColor|quaternaryLabelColor|controlTextColor)\b|\bNSColor\.textColor\b/.test(code);
}

function checkSystemTextColorBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    if (systemTextColorUses(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: text drawn with the system label color ignores the theme and can vanish on a themed surface; ` +
          "use a theme token such as NSColor(DS.Colors.textPrimary) (see Picky/Theme/PickyColorToken.swift).",
      );
    }
  }
  const blocked = [
    "textColor: .labelColor,",
    "field.textColor = NSColor.secondaryLabelColor",
    "let ink = sending ? .secondaryLabelColor : NSColor(DS.Colors.textPrimary)",
    "attributes[.foregroundColor] = NSColor.textColor",
    "view.contentTintColor = .controlTextColor",
  ];
  const allowed = [
    "textColor: NSColor(DS.Colors.Composer.text),",
    "labelColor: PickyHubTheme.Colors.textPrimary,",
    "let labelColor: Color",
    "field.textColor = textColor",
    "// textColor: .labelColor",
    "static var textSelection: NSColor { .selectedTextBackgroundColor }",
    "Text(title).foregroundColor(style.labelColor)",
  ];
  if (blocked.some((sample) => !systemTextColorUses(sample)) || allowed.some(systemTextColorUses)) {
    addError("System text color boundary self-test failed.");
  }
}

// The Hub window draws with its own colors (`PickyHubTheme.Colors`, the `hub.*` theme tokens). Until
// 2026-11 its settings drew the dock's `DS.Colors`: a theme for the dock recolored the Hub, the two
// windows could not differ in brightness, and the Hub's readability checks did not cover that text
// (docs/ui-customization-plan.md, section 12). A view under Picky/Hub that another window hosts is listed
// with its reason. Layout tokens (`DS.Spacing`, `DS.CornerRadius`) are shared and fine.
const hubDockColorAllowlist = new Map([
  ["Picky/Hub/Settings/PickyMainAgentTranscriptRow.swift", "the Quick Input panel hosts this row"],
  ["Picky/Hub/Settings/PickySettingsFieldChrome.swift", "the field frame for a host outside the Hub"],
]);

function usesDockColors(source) {
  return /\bDS\.(?:Colors|GroupAccent|Syntax)\.(?!blue\d|overlayCursor)\w+/.test(stripSwiftCommentsAndStrings(source));
}

function checkHubDockColorBoundary() {
  for (const file of walk("Picky/Hub", (candidate) => candidate.endsWith(".swift"))) {
    const dockColors = usesDockColors(fs.readFileSync(file, "utf8"));
    if (hubDockColorAllowlist.has(rel(file))) {
      if (!dockColors) addError(`${rel(file)}: no longer draws a dock color; remove it from hubDockColorAllowlist.`);
      continue;
    }
    if (dockColors) {
      addError(
        `${rel(file)}: a Hub view draws a color of the dock's windows (DS.Colors, DS.GroupAccent, DS.Syntax); ` +
          "use PickyHubTheme.Colors so a theme can restyle the Hub by itself and its text stays in the Hub's readability checks.",
      );
    }
  }
  const blocked = ["Text(title).foregroundColor(DS.Colors.textSecondary)", "Circle().fill(DS.GroupAccent.teal)"];
  const allowed = [
    "Text(title).foregroundColor(PickyHubTheme.Colors.textSecondary)",
    ".padding(DS.Spacing.space3)",
    "// .foregroundColor(DS.Colors.textSecondary)",
    "RoundedRectangle(cornerRadius: DS.CornerRadius.control)",
  ];
  if (blocked.some((sample) => !usesDockColors(sample)) || allowed.some(usesDockColors)) {
    addError("Hub dock color boundary self-test failed.");
  }
}

// The system switch and check box turn gray while their window is not the key window, so an
// "on" switch in the HUD or in a Hub read beside another app looked off or disabled (2026-11).
// Picky draws its own; the system styles stay only as the VoiceOver stand-in inside the owner.
const toggleStyleOwner = "Picky/PickyToggleStyles.swift";

function hasSystemToggleStyle(source) {
  return /\.toggleStyle\(\s*(\.switch|\.checkbox|SwitchToggleStyle\(|CheckboxToggleStyle\()/.test(stripSwiftCommentsAndStrings(source));
}

function checkSystemToggleStyleBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    if (rel(file) === toggleStyleOwner) continue;
    if (hasSystemToggleStyle(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: the system switch and check box lose their color while Picky is not the active app; ` +
          `use .toggleStyle(.pickySwitch) or .toggleStyle(.pickyCheckbox) (see ${toggleStyleOwner}).`,
      );
    }
  }
  const blocked = [".toggleStyle(.switch)", ".labelsHidden().toggleStyle(.checkbox).tint(color)", ".toggleStyle(SwitchToggleStyle())"];
  const allowed = [".toggleStyle(.pickySwitch(.hub))", ".toggleStyle(.pickyCheckbox)", "// .toggleStyle(.switch)", ".toggleStyle(PickyHubCheckboxToggleStyle())"];
  if (blocked.some((sample) => !hasSystemToggleStyle(sample)) || allowed.some(hasSystemToggleStyle)) {
    addError("System toggle style boundary self-test failed.");
  }
}

// The system time field (a DatePicker showing hour and minute, or any DatePicker
// left on its default style, which is the stepper field on macOS) does not take the
// Hub's control chrome: it drew a bare text box and a loose stepper next to Picky's
// own buttons in the meeting time editor (2026-11-06). Pick times from a menu of
// choices drawn with Picky's controls; a DatePicker may only show the graphical
// calendar for a day.
function timeStepperUses(source) {
  const code = stripSwiftCommentsAndStrings(source);
  const problems = [];
  if (/\.hourAndMinute\b/.test(code)) problems.push("shows hour and minute");
  if (/\b(stepperField|StepperFieldDatePickerStyle|FieldDatePickerStyle|CompactDatePickerStyle)\b|datePickerStyle\s*\(\s*\.(field|compact)\b/.test(code)) problems.push("uses the field or stepper style");
  if (/\bNSDatePicker\b/.test(code)) problems.push("uses NSDatePicker");
  const pickers = (code.match(/\bDatePicker\s*\(/g) ?? []).length;
  const graphical = (code.match(/datePickerStyle\s*\(\s*\.graphical\s*\)/g) ?? []).length;
  if (pickers > graphical) problems.push("leaves a DatePicker on its default stepper style");
  return problems;
}

function checkTimeStepperBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    const problems = timeStepperUses(fs.readFileSync(file, "utf8"));
    if (problems.length > 0) {
      addError(
        `${rel(file)}: the system time field and stepper are not used in Picky (${problems.join(", ")}). ` +
          "Offer times as a menu of choices drawn with Hub controls (see PickyHubMeetingTimeEditor), and keep DatePicker to .datePickerStyle(.graphical) for a day.",
      );
    }
  }
  const blocked = [
    'DatePicker("", selection: $start, displayedComponents: [.hourAndMinute]).datePickerStyle(.stepperField)',
    'DatePicker("", selection: $day)',
    "let picker = NSDatePicker()",
    ".datePickerStyle(.compact)",
  ];
  const allowed = ['DatePicker("", selection: $day, displayedComponents: [.date]).datePickerStyle(.graphical)', "// .hourAndMinute", 'Text("DatePicker(")'];
  if (blocked.some((sample) => timeStepperUses(sample).length === 0) || allowed.some((sample) => timeStepperUses(sample).length > 0)) {
    addError("time stepper boundary self-test failed.");
  }
}

// A text field that grows with its text (`TextField(axis: .vertical)`) is an
// NSTextField: every time SwiftUI asks its size it typesets its whole string, and
// it is asked three to nine times for one key. With 1,918 pasted characters each
// key froze the virtual meeting sheet for seconds (2026-11-30, macOS 26). A box
// that grows is where long text is pasted, so it is a text view:
// PickyGrowingTextEditor, or PickyHubTextArea in the Hub's input chrome.
const growingTextEditorOwner = "Picky/Companion/Input/PickyGrowingTextEditor.swift";

function hasVerticalTextField(source) {
  return /\baxis\s*:\s*(Axis)?\.vertical\b/.test(stripSwiftCommentsAndStrings(source));
}

function checkVerticalTextFieldBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    if (hasVerticalTextField(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: a text field that grows with its text typesets all of it for every key; ` +
          `use PickyHubTextArea in the Hub or PickyGrowingTextEditor elsewhere (see ${growingTextEditorOwner}).`,
      );
    }
  }
  const blocked = [
    'TextField("", text: $draft, axis: .vertical).lineLimit(2...6)',
    'TextField(\n    L10n.t("title"),\n    text: $title,\n    axis: .vertical\n)',
    'SecureField("", text: $draft, axis:Axis.vertical)',
  ];
  const allowed = [
    'TextField("", text: $draft)',
    "// TextField(axis: .vertical) typesets its whole string",
    "ViewThatFits(in: .vertical) { content }",
    "ScrollView(.vertical) { content }",
    'Text("axis: .vertical")',
  ];
  if (blocked.some((sample) => !hasVerticalTextField(sample)) || allowed.some(hasVerticalTextField)) {
    addError("vertical text field boundary self-test failed.");
  }
}

// A cursor rect alone loses to NSHostingView: SwiftUI answers cursorUpdate for
// its whole tree with the arrow, and it gets one whenever a hover state change
// reinstalls its tracking areas. The review window's resize handles showed their
// cursor for a moment and then the arrow (2026-10). PickyCursorOwningView also
// owns a cursor-update tracking area and is the only place cursor rects are set.
const cursorRectOwner = "Picky/App/PickyCursorOwningView.swift";

function hasCursorRect(source) {
  return /\baddCursorRect\s*\(|\bresetCursorRects\b/.test(stripSwiftCommentsAndStrings(source));
}

function checkCursorRectBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    if (rel(file) === cursorRectOwner) continue;
    if (hasCursorRect(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: a cursor rect alone is overridden by SwiftUI's cursorUpdate (the cursor shows, then turns ` +
          `into the arrow); subclass PickyCursorOwningView and set defaultCursor or cursorOverride (see ${cursorRectOwner}).`,
      );
    }
  }
  const blocked = [
    "override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }",
    "view.addCursorRect(rect, cursor: .iBeam)",
  ];
  const allowed = ["// addCursorRect(bounds, cursor: .openHand)", 'Text("resetCursorRects")', "override class var defaultCursor: NSCursor? { .openHand }"];
  if (blocked.some((sample) => !hasCursorRect(sample)) || allowed.some(hasCursorRect)) {
    addError("cursor rect boundary self-test failed.");
  }
}

// A view-based NSTableView animates noteHeightOfRows. A cell reloaded during
// that animation already has its new height, and the row view's shrink is
// applied to it again, leaving it with none: with wrapped lines the review
// window opened showing only its short lines until a scroll (2026-11). The
// table kit's helper turns the animation off and is the only caller.
const rowHeightNoteOwner = "Picky/HUD/Review/PickyReviewTableKit.swift";

function hasRowHeightNote(source) {
  return /\bnoteHeightOfRows\s*\(/.test(stripSwiftCommentsAndStrings(source));
}

function checkRowHeightNoteBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    if (rel(file) === rowHeightNoteOwner) continue;
    if (hasRowHeightNote(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: noteHeightOfRows animates, and a row reloaded mid-animation ends up with a zero-height cell; ` +
          `call pickyReviewNoteHeightsChanged (see ${rowHeightNoteOwner}).`,
      );
    }
  }
  const blocked = [
    "tableView.noteHeightOfRows(withIndexesChanged: rows)",
    "self.tableView.noteHeightOfRows (withIndexesChanged: IndexSet(integer: row))",
  ];
  const allowed = ["// noteHeightOfRows(withIndexesChanged:)", 'Text("noteHeightOfRows(")', "tableView.pickyReviewNoteHeightsChanged(rows)"];
  if (blocked.some((sample) => !hasRowHeightNote(sample)) || allowed.some(hasRowHeightNote)) {
    addError("row height note boundary self-test failed.");
  }
}

// A view that draws its own controls has no subviews for AppKit to hit-test: it
// records where each control is and looks the pointer up itself. The review
// window's comment card recorded the whole card (a double-click edits) after
// its Edit and Delete buttons and took the region recorded last, so one click
// on either button did nothing (2026-12). PickyDrawnHitRegions gives the click
// to the smallest region under the pointer, whatever the order, and names the
// regions no click can reach. Three things keep that true for new views:
// a view that draws and takes mouse-down or mouse-up uses the type; nothing
// picks "the first or last recorded rect under the point" by hand; and every
// view that records drawn regions is drawn in the test that checks each of its
// controls can be clicked.
const drawnHitRegionsOwner = "Picky/App/PickyDrawnHitRegions.swift";
const drawnHitRegionsTest = "PickyTests/PickyDrawnHitRegionsTests.swift";

function drawsAndTakesClicksWithoutHitRegions(source) {
  const stripped = stripSwiftCommentsAndStrings(source);
  return (
    /\boverride\s+func\s+draw\s*\(/.test(stripped) &&
    /\boverride\s+func\s+mouse(?:Down|Up)\s*\(/.test(stripped) &&
    !/\bPickyDrawnHitRegions\b/.test(stripped)
  );
}

function orderedRectLookups(source) {
  const stripped = stripSwiftCommentsAndStrings(source);
  const pattern = /\.(?:first|last)(?:Index)?\s*(?:\(\s*where\s*:\s*)?\{[^{}]*\.rect\.contains\s*\(/g;
  return [...stripped.matchAll(pattern)].map((match) => stripped.slice(0, match.index).split("\n").length);
}

// Classes that record drawn regions: one that holds a PickyDrawnHitRegions, and
// every class that inherits from such a class, in any file.
function drawnHitRegionHosts(sources) {
  const classes = [];
  for (const source of sources) {
    const stripped = stripSwiftCommentsAndStrings(source);
    const declarations = [...stripped.matchAll(/\bclass\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>{]*>)?\s*(?::\s*([^{]*))?\{/g)];
    declarations.forEach((match, index) => {
      const end = index + 1 < declarations.length ? declarations[index + 1].index : stripped.length;
      const supertypes = (match[2] || "").split(",").map((entry) => entry.trim().replace(/<.*$/s, "").trim());
      classes.push({ name: match[1], supertypes, holds: /\bPickyDrawnHitRegions\s*</.test(stripped.slice(match.index, end)) });
    });
  }
  const hosts = new Set(classes.filter((entry) => entry.holds).map((entry) => entry.name));
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of classes) {
      if (!hosts.has(entry.name) && entry.supertypes.some((name) => hosts.has(name))) {
        hosts.add(entry.name);
        grew = true;
      }
    }
  }
  return [...hosts].sort();
}

function checkDrawnHitRegionBoundary() {
  const files = walk("Picky", (candidate) => candidate.endsWith(".swift"));
  const sources = [];
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    sources.push(source);
    if (rel(file) === drawnHitRegionsOwner) continue;
    if (drawsAndTakesClicksWithoutHitRegions(source)) {
      addError(
        `${rel(file)}: a view that draws itself and takes mouse-down or mouse-up finds its click targets through ` +
          `PickyDrawnHitRegions, so a control drawn on a larger clickable area still gets its click (see ${drawnHitRegionsOwner}).`,
      );
    }
    for (const line of orderedRectLookups(source)) {
      addError(
        `${rel(file)}:${line}: the first or last recorded rect under a point depends on the order of drawing, and a ` +
          `large region hides the controls on it; record the rects in PickyDrawnHitRegions and ask it (see ${drawnHitRegionsOwner}).`,
      );
    }
  }
  const test = exists(drawnHitRegionsTest) ? stripSwiftCommentsAndStrings(read(drawnHitRegionsTest)) : "";
  for (const host of drawnHitRegionHosts(sources)) {
    if (!new RegExp(`\\b${host}\\b`).test(test)) {
      addError(
        `${host} records drawn click regions but ${drawnHitRegionsTest} never draws it; add it there, so a control ` +
          `no click can reach fails a test (unreachableRegions).`,
      );
    }
  }

  const drawn = "final class Row: NSView { override func draw(_ dirtyRect: NSRect) {} override func mouseDown(with event: NSEvent) {} }";
  const blockedViews = [drawn, drawn.replace("mouseDown", "mouseUp")];
  const allowedViews = [
    drawn.replace("{ override func draw", "{ var regions = PickyDrawnHitRegions<Target>(); override func draw"),
    "final class Row: NSView { override func draw(_ dirtyRect: NSRect) {} }",
    "final class Row: NSView { override func mouseDown(with event: NSEvent) {} }",
    "// override func draw(_ dirtyRect: NSRect) {}\nfinal class Row: NSView { override func mouseDown(with event: NSEvent) {} }",
  ];
  const blockedLookups = [
    "regions.last { $0.rect.contains(point) }?.id",
    "let hit = targets.first(where: { $0.rect.contains(location) })",
    "buttons.firstIndex { button in button.rect.contains(point) }",
  ];
  const allowedLookups = [
    "NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) }",
    "// regions.last { $0.rect.contains(point) }",
    "hitRegions.id(at: point)",
    "for region in regions where region.rect.contains(point) { consider(region) }",
  ];
  const hosts = drawnHitRegionHosts([
    "class Base<Region: Hashable>: NSView { private var hitRegions = PickyDrawnHitRegions<Region>() }\nfinal class Plain: NSView {}",
    "final class Card: Base<CardRegion> {}\nfinal class Deeper: Other {}\nclass Other: Card {}\n// final class Ghost: Base<X> {}",
  ]);
  if (
    blockedViews.some((sample) => !drawsAndTakesClicksWithoutHitRegions(sample)) ||
    allowedViews.some(drawsAndTakesClicksWithoutHitRegions) ||
    blockedLookups.some((sample) => orderedRectLookups(sample).length === 0) ||
    allowedLookups.some((sample) => orderedRectLookups(sample).length > 0) ||
    hosts.join(",") !== "Base,Card,Deeper,Other"
  ) {
    addError("drawn hit region boundary self-test failed.");
  }
}

// A dashed stroke that takes part in hit testing turns every dash into a piece
// of the view's hit shape. In a window with a full-size content view (the Hub,
// the report and tool-history viewers) AppKit unions those pieces into the
// window's drag region on every scroll frame: 120 dashed outlines cost about
// 1,100 ms a pass against 1 ms with `.allowsHitTesting(false)`, and the Hub
// calendar's dashed chips made its week view stutter (docs/perf-profiling.md,
// 2026-11 calendar case). Solid strokes, fills, and Canvas drawing are cheap.
function balancedEnd(source, openIndex) {
  const open = source[openIndex];
  const close = open === "(" ? ")" : open === "{" ? "}" : "]";
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === open) depth += 1;
    else if (source[index] === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function dashedStrokesWithHitTesting(source) {
  const stripped = stripSwiftCommentsAndStrings(source);
  const lines = [];
  const call = /\.(?:stroke|strokeBorder)\s*\(/g;
  let match;
  while ((match = call.exec(stripped)) !== null) {
    const open = match.index + match[0].length - 1;
    const close = balancedEnd(stripped, open);
    if (close < 0) continue;
    const args = stripped.slice(open + 1, close);
    // `dash: []` alone is solid; GraphicsContext.stroke(_:with:style:) draws inside a Canvas and has no hit shape.
    if (!/\bdash\s*:/.test(args.replace(/\bdash\s*:\s*\[\s*\](?=\s*[,)]|\s*$)/g, ""))) continue;
    if (/\bwith\s*:/.test(args)) continue;
    let index = close + 1;
    let disabled = false;
    for (;;) {
      while (index < stripped.length && /\s/.test(stripped[index])) index += 1;
      const modifier = /^\.(\w+)\s*/.exec(stripped.slice(index));
      if (!modifier) break;
      index += modifier[0].length;
      if (stripped[index] === "(") {
        const end = balancedEnd(stripped, index);
        if (end < 0) break;
        if (modifier[1] === "allowsHitTesting" && /^\(\s*false\s*\)$/.test(stripped.slice(index, end + 1))) disabled = true;
        index = end + 1;
      }
      while (index < stripped.length && /[ \t]/.test(stripped[index])) index += 1;
      if (stripped[index] === "{") {
        const end = balancedEnd(stripped, index);
        if (end < 0) break;
        index = end + 1;
      }
    }
    if (!disabled) lines.push(stripped.slice(0, match.index).split("\n").length);
  }
  return lines;
}

function checkDashedStrokeHitTesting() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    for (const line of dashedStrokesWithHitTesting(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}:${line}: a dashed stroke must end its modifier chain with .allowsHitTesting(false); every dash ` +
          `otherwise joins the hit shape and the window's drag region, which stalls scrolling (docs/perf-profiling.md).`,
      );
    }
  }
  const blocked = [
    "shape.stroke(color, style: StrokeStyle(lineWidth: 1, dash: [2, 1.5]))",
    ".overlay { RoundedRectangle(cornerRadius: 4).stroke(c, style: StrokeStyle(lineWidth: 1, dash: on ? [3, 2] : [])) }.onHover { _ in }",
    ".strokeBorder(c, style: StrokeStyle(lineWidth: 1, dash: [3, 3]))\n    .padding(2)\n    .onHover { _ in }",
    "Circle().strokeBorder(c, style: StrokeStyle(lineWidth: 1, dash: pattern))",
  ];
  const allowed = [
    "shape.stroke(color, style: StrokeStyle(lineWidth: 1, dash: [2, 1.5])).allowsHitTesting(false)",
    ".strokeBorder(c, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))\n    .background(Color.clear)\n    .overlay { Text(\"x\") }\n    .padding(4)\n    .allowsHitTesting(false)",
    "shape.stroke(color, style: StrokeStyle(lineWidth: 1, dash: []))",
    "shape.stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .round))",
    "context.stroke(circle, with: .color(c), style: StrokeStyle(lineWidth: 1.5, dash: [2, 1.6]))",
    "// shape.stroke(c, style: StrokeStyle(dash: [2, 2]))",
  ];
  if (blocked.some((sample) => dashedStrokesWithHitTesting(sample).length === 0) || allowed.some((sample) => dashedStrokesWithHitTesting(sample).length > 0)) {
    addError("dashed stroke hit-testing self-test failed.");
  }
}

// Vision OCR reads the same offscreen render differently from run to run
// ("Read this first" became "Read this tirst" and blocked a release in
// 2026-10), so a test that asserts on recognized text is not deterministic.
// Tests assert on presentation values, view geometry, or localization keys;
// render galleries stay for human review.
function hasTextRecognition(source) {
  return /\bVNRecognizeTextRequest\b|\bVNRecognizedText(Observation)?\b|^\s*import\s+Vision\b/m.test(stripSwiftCommentsAndStrings(source));
}

function checkTestTextRecognitionBoundary() {
  for (const file of walk("PickyTests", (candidate) => candidate.endsWith(".swift"))) {
    if (hasTextRecognition(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: OCR on a render is not deterministic and fails runs at random; assert on the presentation ` +
          `values, view geometry, or localization keys instead (see checkTestTextRecognitionBoundary).`,
      );
    }
  }
  const blocked = ["let request = VNRecognizeTextRequest()", "import Vision", "for observation in results as [VNRecognizedTextObservation] {}"];
  const allowed = ["// VNRecognizeTextRequest", 'Text("import Vision")', "import VisionKitLike"];
  if (blocked.some((sample) => !hasTextRecognition(sample)) || allowed.some(hasTextRecognition)) {
    addError("test text recognition boundary self-test failed.");
  }
}

// A view reports a size or a position with a PreferenceKey, usually from a GeometryReader behind the content
// it measures. Content that holds a ForEach or an `if` takes part with the key's default after that report, so
// a `reduce` that is `value = nextValue()` hands the reader the default and the report never arrives. On
// macOS 27 that left the dock list without its scroll offset (a Pickle dropped after autoscroll landed where
// the pointer had been before the list moved), kept the Hub activity calendar from learning its width, and
// switched off the conversation list's pin checks. A `reduce` keeps what was reported:
// `value = nextValue() ?? value`, `if let next = nextValue() { value = next }`, `max`, or a merge.
// The files below keep the plain form because their reporter is an overlay of the content or the last
// child, which is combined after the default; the number is how many such keys each may hold.
const lastValueWinsReduceAllowed = new Map([
  ["Picky/Overlay/BubbleLayout.swift", 4],
  ["Picky/Hub/Pages/PickyHubConversationPage.swift", 1],
]);

function countLastValueWinsReduces(source) {
  const pattern = /\bfunc\s+reduce\s*\(\s*value\s*:\s*inout\b[^{}]*\{\s*value\s*=\s*nextValue\s*\(\s*\)\s*;?\s*\}/g;
  return (stripSwiftCommentsAndStrings(source).match(pattern) ?? []).length;
}

function checkPreferenceReduceBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    const count = countLastValueWinsReduces(fs.readFileSync(file, "utf8"));
    const allowed = lastValueWinsReduceAllowed.get(rel(file)) ?? 0;
    if (count > allowed) {
      addError(
        `${rel(file)}: a PreferenceKey reduce that is \`value = nextValue()\` loses the reported value to the default of ` +
          `any ForEach or \`if\` beside the reporter; keep what was reported, for example \`value = nextValue() ?? value\` ` +
          `with an optional value (see checkPreferenceReduceBoundary).`,
      );
    } else if (count < allowed) {
      addError(
        `${rel(file)}: holds ${count} plain \`value = nextValue()\` reduces, fewer than the ${allowed} allowed; ` +
          `lower its number in lastValueWinsReduceAllowed.`,
      );
    }
  }
  const blocked = [
    "static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }",
    "static func reduce(value: inout CGSize, nextValue: () -> CGSize) {\n        value = nextValue()\n    }",
  ];
  const allowed = [
    "static func reduce(value: inout CGFloat?, nextValue: () -> CGFloat?) { value = nextValue() ?? value }",
    "static func reduce(value: inout CGFloat?, nextValue: () -> CGFloat?) {\n        if let next = nextValue() { value = next }\n    }",
    "static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }",
    "static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) { value.merge(nextValue()) { _, new in new } }",
    "// static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }",
  ];
  if (blocked.some((sample) => countLastValueWinsReduces(sample) !== 1) || allowed.some((sample) => countLastValueWinsReduces(sample) !== 0)) {
    addError("preference reduce boundary self-test failed.");
  }
}

// While Picky is not the active app, a global NSEvent monitor that includes
// mouse-moved events delays or drops NSTrackingArea enter events for every
// Picky window until the pointer moves again. Dock rows lost or lagged their
// hover on about half of row changes (docs/perf-profiling.md). Observe global
// pointer movement with PickyHUDPointerMovementTap (a listen-only CGEventTap).
function globalMonitorMasks(source) {
  const stripped = stripSwiftCommentsAndStrings(source);
  const masks = [];
  const call = /\baddGlobalMonitorForEvents\s*\(\s*matching\s*:\s*/g;
  let match;
  while ((match = call.exec(stripped)) !== null) {
    let depth = 0;
    let end = match.index + match[0].length;
    for (; end < stripped.length; end += 1) {
      const character = stripped[end];
      if (character === "(" || character === "[") depth += 1;
      else if (character === ")" || character === "]") {
        if (depth === 0) break;
        depth -= 1;
      } else if (character === "," && depth === 0) break;
    }
    masks.push(stripped.slice(match.index + match[0].length, end).trim());
  }
  return { stripped, masks };
}

function includesMouseMovedMask(expression, stripped, seen = new Set()) {
  if (/\bmouseMoved\b|^\.any\b|\bEventTypeMask\.any\b/.test(expression)) return true;
  const identifier = expression.match(/^[A-Za-z_][A-Za-z0-9_]*$/)?.[0];
  if (!identifier || seen.has(identifier)) return false;
  seen.add(identifier);
  const declaration = stripped.match(
    new RegExp(String.raw`\b(?:let|var)\s+${identifier}\b[^=\n]*=\s*([^\n]+)`),
  );
  return declaration ? includesMouseMovedMask(declaration[1].trim(), stripped, seen) : false;
}

function hasGlobalMouseMovedMonitor(source) {
  const { stripped, masks } = globalMonitorMasks(source);
  return masks.some((mask) => includesMouseMovedMask(mask, stripped));
}

function checkGlobalPointerMonitorBoundary() {
  for (const file of walk("Picky", (candidate) => candidate.endsWith(".swift"))) {
    if (hasGlobalMouseMovedMonitor(fs.readFileSync(file, "utf8"))) {
      addError(
        `${rel(file)}: a global NSEvent monitor for mouse-moved events breaks NSTrackingArea hover while Picky is inactive; ` +
          "observe pointer movement with PickyHUDPointerMovementTap (listen-only CGEventTap).",
      );
    }
  }
  const blocked = [
    "NSEvent.addGlobalMonitorForEvents(matching: .mouseMoved) { _ in }",
    "NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDragged, .mouseMoved], handler: h)",
    "let mask: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged]\nNSEvent.addGlobalMonitorForEvents(matching: mask, handler: { _ in })",
    "NSEvent.addGlobalMonitorForEvents(matching: .any) { _ in }",
  ];
  const allowed = [
    "NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { _ in }",
    "let mask: NSEvent.EventTypeMask = [.mouseMoved]\nNSEvent.addLocalMonitorForEvents(matching: mask) { $0 }",
    "// NSEvent.addGlobalMonitorForEvents(matching: .mouseMoved)",
    "NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { _ in }",
  ];
  if (blocked.some((sample) => !hasGlobalMouseMovedMonitor(sample)) || allowed.some(hasGlobalMouseMovedMonitor)) {
    addError("Global pointer monitor boundary self-test failed.");
  }
}

// Helpers the rule modules under scripts/architecture-rules/ share with this file.
function ruleContext() {
  return { fs, rel, read, exists, walk, addError, addWarning, stripSwiftCommentsAndStrings, moduleSpecifiers, valueSpecifiers, startupImports, zodUnionTypeLiterals, featureSliceSchemaSources };
}

function main() {
  if (process.argv.includes("--print-platform-coupling")) {
    platformCoupling.printPlatformCoupling(ruleContext());
    return;
  }
  if (process.argv.includes("--self-test=platform-coupling")) {
    platformCoupling.checkPlatformCouplingFixtures(ruleContext());
    finish();
    return;
  }
  if (process.argv.includes("--self-test=web-packages")) {
    webPackages.checkWebPackagesFixtures(ruleContext());
    windowsShell.checkWindowsShellFixtures(ruleContext());
    finish();
    return;
  }
  if (process.argv.includes("--self-test=global-pointer-monitor")) {
    checkGlobalPointerMonitorBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=preference-reduce")) {
    checkPreferenceReduceBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=time-stepper")) {
    checkTimeStepperBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=vertical-text-field")) {
    checkVerticalTextFieldBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=repeat-forever")) {
    checkRepeatForeverBoundary();
    checkSystemToggleStyleBoundary();
    checkThemeColorCaptureBoundary();
    checkSystemTextColorBoundary();
    checkHubDockColorBoundary();
    checkMcpPrefixedToolNames();
    checkSystemPromptReplacers();
    checkLegacyContextHandlers();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=app-git")) {
    checkAppRunsNoGit();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=test-ocr")) {
    checkTestTextRecognitionBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=dashed-stroke")) {
    checkDashedStrokeHitTesting();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=cursor-rect")) {
    checkCursorRectBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=row-height-note")) {
    checkRowHeightNoteBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=drawn-hit-regions")) {
    checkDrawnHitRegionBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=app-storage")) {
    checkAppStorageBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=popover")) {
    checkInstantPopoverBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=hub-focus")) {
    checkHubSettingsMenuBoundary();
    finish();
    return;
  }
  if (process.argv.includes("--self-test=session-projection")) {
    checkSessionProjectionGuardFixtures();
    finish();
    return;
  }

  if (!exists("Picky/Protocol/PickyAgentProtocol.swift") || !exists("agentd/src/protocol.ts")) {
    addError("Run this script from the repository root.");
  } else {
    checkGuardPatternFixtures();
    checkSwiftTypeGroupRatchetFixtures();
    checkRatchetPinFixtures();
    // Self-verification runs with the normal gate too: the pre-push hook never
    // passes `--self-test`, so rename detection and baseline drift would
    // otherwise never be enforced automatically.
    checkSessionProjectionGuardFixtures();
    checkPermissionPromptAPIUsage();
    checkProtocolParity();
    checkProtocolMessageSetParityFixtures();
    checkProtocolMessageSetParity();
    checkSwiftDomainImports();
    checkAgentdDomainImports();
    checkPiSdkImportBoundaryFixtures();
    checkPiSdkImportBoundary();
    checkFeatureSliceSupervisorBoundaryFixtures();
    checkFeatureSliceSupervisorBoundary();
    checkHostImportBoundaryFixtures();
    checkHostImportBoundary();
    checkCliProtocolImportBoundaryFixtures();
    checkCliProtocolImportBoundary();
    checkInteractionReducerMutationBoundary();
    checkSecretCodingKeys();
    checkSessionProjectionRules();
    checkTestWindowReleasePolicy();
    checkHubSettingsMenuBoundary();
    checkInstantPopoverBoundary();
    checkAppStorageBoundary();
    checkRepeatForeverBoundary();
    checkSystemToggleStyleBoundary();
    checkThemeColorCaptureBoundary();
    checkSystemTextColorBoundary();
    checkHubDockColorBoundary();
    checkMcpPrefixedToolNames();
    checkSystemPromptReplacers();
    checkLegacyContextHandlers();
    checkTimeStepperBoundary();
    checkVerticalTextFieldBoundary();
    checkAppRunsNoGit();
    checkCursorRectBoundary();
    checkRowHeightNoteBoundary();
    checkDrawnHitRegionBoundary();
    checkDashedStrokeHitTesting();
    checkTestTextRecognitionBoundary();
    checkGlobalPointerMonitorBoundary();
    checkPreferenceReduceBoundary();
    checkFileSizeRatchet();
    // Step 0 of docs/multi-platform-plan.md: macOS coupling may shrink, not grow.
    platformCoupling.checkPlatformCouplingFixtures(ruleContext());
    platformCoupling.checkPlatformCoupling(ruleContext());
    webPackages.checkWebPackagesFixtures(ruleContext());
    windowsShell.checkWindowsShellFixtures(ruleContext());
    webPackages.checkWebPackages(ruleContext());
    windowsShell.checkWindowsShell(ruleContext());
  }

  finish();
}

main();
