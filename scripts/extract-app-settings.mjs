#!/usr/bin/env node
/**
 * Generates agentd's catalog of the Mac app's `Settings/settings.json` (agentd/src/features/app-settings/) from the Swift sources, so the
 * settings service a client without the Mac app uses has the Mac's keys, value types, defaults, and `picky settings` entries. Reads text
 * only; no Xcode.
 *
 *   node scripts/extract-app-settings.mjs                write the generated files
 *   node scripts/extract-app-settings.mjs --check        exit 1 when one of them differs from the sources
 *   node scripts/extract-app-settings.mjs --accept-rules after a rule below changed in Swift and its TypeScript was brought in line:
 *                                                        record the Swift it now matches, then write
 *
 * What a script cannot read reliably (decoding with fallbacks, normalization, nested structs) is written by hand in TypeScript. RULES
 * names the Swift each of those rules was written from; `rule-sources.json` keeps a hash of it, so a change in Swift fails both modes
 * until someone has looked at the TypeScript. A key, type, or default this script does not understand fails too; nothing is skipped.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { SETTINGS_KEY_OWNERS, SWIFT_STATE_EXCEPTIONS } = createRequire(import.meta.url)("./architecture-rules/platform-coupling.js");

const SETTINGS = "Picky/App/Settings/PickySettings.swift";
const STORE = "Picky/App/Settings/PickySettingsStore.swift";
const CLI = "Picky/App/Settings/PickySettingsCLIExposure.swift";
const SECRETS = "Picky/App/Settings/PickySecretStore.swift";
const VOICE_SECRETS = "Picky/App/Settings/PickyVoiceSecrets.swift";
const OVERLAY = "Picky/App/Settings/PickyOverlayPreferences.swift";
const REMOTE = "Picky/App/Settings/PickyRemoteAccessSettings.swift";
const BACKGROUND = "Picky/App/Settings/PickyBackgroundHostSettings.swift";
const INBOX = "Picky/App/Settings/PickyInboxSettings.swift";
const SHORTCUT = "Picky/Shortcuts/PickyShortcutSpec.swift";
const THEME = "Picky/Theme/PickyThemeDocument.swift";
const THEME_SETTINGS = "Picky/Theme/PickyThemeSettings.swift";
const IMAGE_SLOT = "Picky/Theme/PickyImageSlot.swift";
const VIRTUAL_MEETING = "Picky/Hub/Meetings/PickyHubVirtualMeetingSettings.swift";
const ONBOARDING = "Picky/Onboarding/PickyOnboardingProgress.swift";
const VOCABULARY = "Picky/Companion/Dictation/PickyTranscriptionVocabulary.swift";
const PI = "Picky/App/PickyPiInstallation.swift";

const OUTPUT_FOLDER = "agentd/src/features/app-settings";
const ENUMS_OUTPUT = `${OUTPUT_FOLDER}/swift-enums.generated.ts`;
const CATALOG_OUTPUT = `${OUTPUT_FOLDER}/catalog.generated.ts`;
const RULE_SOURCES = `${OUTPUT_FOLDER}/rule-sources.json`;

/** Every enum the settings use, by the file that declares it. */
const ENUMS = {
  PickyVoiceProviderSelection: SETTINGS,
  PickyScreenContextScope: SETTINGS,
  PickyArmedPickleDispatchMode: SETTINGS,
  PickyScreenshotQuality: SETTINGS,
  PickyHUDDockSide: SETTINGS,
  PickyHUDDockSizePreset: SETTINGS,
  PickyAppearanceMode: "Picky/App/Settings/PickyAppearanceMode.swift",
  PickyCursorBubbleTextSize: OVERLAY,
  PickyChromeAutoAllowMode: "Picky/DeviceControl/PickyChromeAutoAllow.swift",
  PickyDeviceControlActionSpeed: "Picky/DeviceControl/PickyDeviceControlPacing.swift",
  PickyDeviceControlAwayDelay: "Picky/DeviceControl/PickyDeviceControlSettings.swift",
  PickyLanguage: "Picky/Localization/PickyLanguage.swift",
  PickyReviewDiffLayout: "Picky/HUD/Review/PickyReviewModels.swift",
  PickyRemoteEntrance: REMOTE,
  PickyRemoteCloudflareMode: REMOTE,
  PickyRemoteNotificationChannel: REMOTE,
  PickyMeetingTalkMode: "Picky/Protocol/PickyMeetingVirtualProtocol.swift",
  PickyPhysicalModifierKey: SHORTCUT,
  PickyImageSlot: IMAGE_SLOT,
  PickySecretAccount: SECRETS,
};

/** Swift structs whose shape is written by hand in shapes.ts, by the schema that carries them. */
const STRUCT_SCHEMAS = {
  PickyNotificationPreferences: "NotificationsSchema",
  PickyCursorPreferences: "CursorSchema",
  PickyOverlayBubblePreferences: "OverlayBubblesSchema",
  PickyFontScales: "FontScalesSchema",
  PickyThemeDocument: "ThemeDocumentSchema",
  PickyShortcutSpec: "ShortcutSchema",
  PickyHUDDockPosition: "DockPositionSchema",
  PickyHUDCardSize: "CardSizeSchema",
  PickyDetachedPanelFrame: "PanelFrameSchema",
  PickyRemoteAccessSettings: "RemoteAccessSchema",
  PickyInboxSettings: "InboxSchema",
  PickyVirtualMeetingSettings: "VirtualMeetingSchema",
  PickyBackgroundHostSettings: "BackgroundHostSchema",
  PickyOnboardingProgress: "OnboardingProgressSchema",
};

/** Keys about macOS itself or a part of the Mac app no other client has. They keep their value in the file and are not offered. */
const MAC_ONLY = {
  updateChannel: "Sparkle's old channel choice; the build decides since docs/auto-update.md.",
  shellCommandAutoInstallOptedOut: "The /usr/local/bin/picky wrapper the Mac app installs.",
  mainThreadWatchdogEnabled: "The AppKit main-thread watchdog.",
  loginItemChoiceRecorded: "macOS login item (SMAppService).",
  loginItemFirstRunReviewPending: "macOS login item (SMAppService).",
  loginItemDefaultRegistrationPending: "macOS login item (SMAppService).",
  deviceControlBlockedBundleIDs: "macOS bundle identifiers.",
};

/** Keys whose value the Host keeps in a document of its own; `settings.json` holds the copy the Mac app handed over. */
const HOST_DOCUMENTS = {
  dockLayout: "Host/dock-layout.json (dock-layout-store.ts).",
  hudDockGroupsExpandedForListDock: "One-time migration of the Mac's dock layout copy.",
  recentPickleCwds: "Host/pickle-folders.json (pickle-folders-store.ts).",
  pinnedPickleCwds: "Host/pickle-folders.json (pickle-folders-store.ts).",
};

/** A core key that also carries settings of the desktop client itself: only those parts are offered (docs/multi-platform-plan.md 5.1). */
const PARTLY_CORE = new Set(["notifications"]);

/** The Swift each hand-written rule follows. `within` narrows the search to a type. */
const RULES = [
  { id: "read", swift: SETTINGS, within: "struct PickySettings:", declaration: "init(from decoder: Decoder) throws", typescript: "read-settings.ts" },
  { id: "normalize", swift: SETTINGS, within: "struct PickySettings:", declaration: "func normalizedPaths() -> PickySettings", typescript: "change-rules.ts" },
  { id: "dockAnchorClamp", swift: SETTINGS, within: "struct PickySettings:", declaration: "static func clampedDockTopAnchorPercent", typescript: "read-settings.ts" },
  { id: "voiceProviderChoices", swift: SETTINGS, declaration: "enum PickyVoiceProviderSelection", typescript: "read-settings.ts, change-rules.ts" },
  { id: "dockPosition", swift: SETTINGS, declaration: "struct PickyHUDDockPosition", typescript: "shapes.ts, read-settings.ts" },
  { id: "cardSize", swift: SETTINGS, declaration: "struct PickyHUDCardSize", typescript: "shapes.ts" },
  { id: "panelFrame", swift: SETTINGS, declaration: "struct PickyDetachedPanelFrame", typescript: "shapes.ts" },
  { id: "fontScales", swift: SETTINGS, declaration: "struct PickyFontScales", typescript: "shapes.ts" },
  { id: "notifications", swift: SETTINGS, declaration: "struct PickyNotificationPreferences", typescript: "shapes.ts, read-settings.ts" },
  { id: "validate", swift: STORE, declaration: "func validate(_ settings: PickySettings) throws", typescript: "change-rules.ts" },
  { id: "cursor", swift: OVERLAY, declaration: "struct PickyCursorPreferences", typescript: "shapes.ts" },
  { id: "overlayBubbles", swift: OVERLAY, declaration: "struct PickyOverlayBubblePreferences", typescript: "shapes.ts" },
  { id: "messenger", swift: REMOTE, declaration: "struct PickyRemoteMessengerSettings", typescript: "shapes.ts" },
  { id: "remoteAccess", swift: REMOTE, within: "struct PickyRemoteAccessSettings", declaration: "init(from decoder: Decoder) throws", typescript: "shapes.ts" },
  { id: "remoteAccessPort", swift: REMOTE, declaration: "static func clampedPort", typescript: "shapes.ts" },
  { id: "backgroundHost", swift: BACKGROUND, declaration: "struct PickyBackgroundHostSettings", typescript: "shapes.ts, change-rules.ts" },
  { id: "inbox", swift: INBOX, declaration: "struct PickyInboxSettings", typescript: "shapes.ts, read-settings.ts" },
  { id: "virtualMeeting", swift: VIRTUAL_MEETING, declaration: "struct PickyVirtualMeetingSettings", typescript: "shapes.ts" },
  { id: "onboarding", swift: ONBOARDING, declaration: "struct PickyOnboardingProgress", typescript: "shapes.ts, read-settings.ts" },
  { id: "shortcutValues", swift: SHORTCUT, declaration: "enum PickyShortcutSpec", typescript: "shapes.ts" },
  { id: "shortcutSingleModifier", swift: SHORTCUT, declaration: "static func singleModifierFlag", typescript: "shapes.ts" },
  { id: "themeColor", swift: THEME, declaration: "enum PickyThemeColorEntry", typescript: "shapes.ts" },
  { id: "themeDocument", swift: THEME, declaration: "struct PickyThemeDocument", typescript: "shapes.ts" },
  { id: "themeImage", swift: IMAGE_SLOT, declaration: "struct PickyThemeImageSource", typescript: "shapes.ts" },
  { id: "themeWords", swift: THEME_SETTINGS, declaration: "static func document(from value: JSONValue)", typescript: "cli-exposure.ts" },
  { id: "vocabularyDefault", swift: VOCABULARY, declaration: "static var defaultTermsText", typescript: "read-settings.ts" },
  { id: "piPath", swift: PI, declaration: "static func normalizedPath", typescript: "change-rules.ts" },
  { id: "cliAccess", swift: CLI, declaration: "static func validateAccess", typescript: "cli-exposure.ts" },
  { id: "cliRead", swift: CLI, declaration: "static func currentValue", typescript: "cli-exposure.ts" },
  { id: "cliApply", swift: CLI, declaration: "static func apply(", typescript: "cli-exposure.ts" },
  { id: "legacyVoiceKeys", swift: VOICE_SECRETS, declaration: "static let legacySettingsKeys", typescript: "app-settings-store.ts" },
];

const problems = [];
const problem = (message) => problems.push(message);

// ---------------------------------------------------------------- Swift text

const sources = new Map();
/** The file without comments; string literals stay. */
function swift(relative) {
  let code = sources.get(relative);
  if (code === undefined) {
    code = stripComments(readFileSync(path.join(root, relative), "utf8").replaceAll("\r\n", "\n"));
    sources.set(relative, code);
  }
  return code;
}

function stripComments(source) {
  let out = "";
  let inString = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (inString) {
      out += character;
      if (character === "\\") out += source[(index += 1)] ?? "";
      else if (character === '"' || character === "\n") inString = false;
    } else if (source.startsWith("//", index)) {
      const end = source.indexOf("\n", index);
      if (end === -1) break;
      index = end - 1;
    } else if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index);
      if (end === -1) break;
      index = end + 1;
    } else {
      if (character === '"') inString = true;
      out += character;
    }
  }
  return out;
}

/** The text from `open` (an opening bracket) through its match. */
function balanced(code, open) {
  const closing = { "{": "}", "(": ")", "[": "]" };
  const stack = [];
  let inString = false;
  for (let index = open; index < code.length; index += 1) {
    const character = code[index];
    if (inString) {
      if (character === "\\") index += 1;
      else if (character === '"') inString = false;
    } else if (character === '"') inString = true;
    else if (closing[character]) stack.push(closing[character]);
    else if (character === stack.at(-1)) {
      stack.pop();
      if (stack.length === 0) return code.slice(open, index + 1);
    }
  }
  return undefined;
}

/** A declaration with its body: a type, a function, or a `static let x: T = [...]`. */
function declaration(relative, text, within) {
  let code = swift(relative);
  if (within) {
    const outer = code.indexOf(within);
    if (outer === -1) return undefined;
    code = code.slice(outer);
  }
  const start = code.indexOf(text);
  if (start === -1) return undefined;
  const literal = /^static let/.test(text);
  let open = start + text.length;
  // The parameter list may still be open at the end of `text`, or hold brackets of its own.
  if (text.endsWith("(")) open = start + text.length - 1 + (balanced(code, start + text.length - 1)?.length ?? 0);
  while (open < code.length && code[open] !== "{" && !(literal && code[open] === "=")) {
    open += code[open] === "(" ? (balanced(code, open)?.length ?? 1) : 1;
  }
  if (literal) open = code.indexOf("[", open);
  const body = balanced(code, open);
  return body && code.slice(start, open) + body;
}

function body(relative, text, within) {
  const found = declaration(relative, text, within);
  if (!found) problem(`${relative}: could not find \`${text}\`.`);
  return found ?? "";
}

/** Splits `a: x, b: f(1, 2)` at its top-level commas. */
function splitArguments(text) {
  const parts = [];
  let depth = 0;
  let inString = false;
  let current = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (character === "\\") { current += character + (text[(index += 1)] ?? ""); continue; }
      if (character === '"') inString = false;
    } else if (character === '"') inString = true;
    else if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) depth -= 1;
    else if (character === "," && depth === 0) { parts.push(current.trim()); current = ""; continue; }
    current += character;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** `name: value` pairs of an argument list. */
function labelled(text) {
  return new Map(splitArguments(text).map((part) => {
    const at = part.indexOf(":");
    return [part.slice(0, at).trim(), part.slice(at + 1).trim()];
  }));
}

function inner(text) {
  return text.slice(1, -1);
}

// ---------------------------------------------------------------- the settings model

function readEnum(name, relative) {
  const code = body(relative, `enum ${name}:`);
  const kind = /^enum \w+:\s*(\w+)/.exec(code)?.[1];
  const cases = new Map();
  for (const line of code.split("\n")) {
    // `case .x:` and `case "x":` belong to a switch.
    const match = /^\s*case ([a-zA-Z_][^:{(]*)$/.exec(line);
    if (!match) continue;
    for (const part of match[1].split(",")) {
      const [caseName, raw] = part.split("=").map((text) => text.trim());
      cases.set(caseName, raw === undefined ? caseName : JSON.parse(raw));
    }
  }
  for (const match of code.matchAll(/static let (\w+):\s*\w+\s*=\s*\.(\w+)/g)) {
    if (cases.has(match[2])) cases.set(`static ${match[1]}`, cases.get(match[2]));
  }
  const values = [...cases].filter(([caseName]) => !caseName.startsWith("static ")).map(([, value]) => value);
  if (values.length === 0 || !["String", "Int"].includes(kind) || values.some((value) => typeof value !== (kind === "Int" ? "number" : "string"))) {
    problem(`${relative}: could not read the values of enum ${name}.`);
  }
  return { cases, values };
}

const enums = Object.fromEntries(Object.entries(ENUMS).map(([name, relative]) => [name, readEnum(name, relative)]));

const model = body(SETTINGS, "struct PickySettings:");

function codingKeys() {
  const code = body(SETTINGS, "enum CodingKeys: String, CodingKey", "struct PickySettings:");
  return [...code.matchAll(/^\s*case (\w+)$/gm)].map((match) => match[1]);
}

function propertyTypes() {
  const types = new Map();
  for (const match of model.matchAll(/^ {4}var (\w+)(?::\s*([^={\n]+?))?\s*(?:=\s*(\w+)\.\w+)?\s*$/gm)) types.set(match[1], (match[2] ?? match[3])?.trim());
  return types;
}

/** What `PickySettings.defaults` (a fresh install) gives each key: its argument, else the initializer's default. */
function defaultExpressions() {
  const parameters = new Map([...labelled(inner(balanced(model, model.indexOf("init(\n") + 4) ?? "()"))].map(([name, text]) => [name, text.split(/\s=\s/)[1]?.trim()]));
  const call = body(SETTINGS, "static func defaults(\n", "struct PickySettings:");
  const at = call.indexOf("return PickySettings(");
  const passed = labelled(inner(balanced(call, at + "return PickySettings".length) ?? "()"));
  const properties = new Map([...model.matchAll(/^ {4}var (\w+) = (.+)$/gm)].map((match) => [match[1], match[2].trim()]));
  return (key) => passed.get(key) ?? parameters.get(key) ?? properties.get(key);
}

/** A literal default as JSON; undefined when it is computed and read-settings.ts states it. */
function literalDefault(expression, type) {
  if (expression === undefined) return undefined;
  if (/^(true|false|null)$/.test(expression) || /^-?\d+(\.\d+)?$/.test(expression) || /^"[^"\\]*"$/.test(expression)) return JSON.parse(expression);
  if (expression === "nil") return null;
  if (expression === "[]") return [];
  if (expression === "[:]") return {};
  const name = /^\.(\w+)$/.exec(expression)?.[1];
  const values = enums[type]?.cases;
  return name && values ? values.get(name) ?? values.get(`static ${name}`) : undefined;
}

/** The zod expression for a Swift type. */
function schemaFor(type) {
  if (type.endsWith("?")) return `${schemaFor(type.slice(0, -1))}.nullable()`;
  if (type === "Bool") return "z.boolean()";
  if (type === "String") return "z.string()";
  if (type === "Double") return "z.number()";
  if (enums[type]) return typeof enums[type].values[0] === "number" ? `z.literal(swiftEnums.${type})` : `z.enum(swiftEnums.${type})`;
  if (STRUCT_SCHEMAS[type]) return `shapes.${STRUCT_SCHEMAS[type]}`;
  const list = /^\[([^:]+)\]$/.exec(type);
  if (list) return `z.array(${schemaFor(list[1])})`;
  const map = /^\[String:\s*(.+)\]$/.exec(type);
  if (map) return `z.record(z.string(), ${schemaFor(map[1])})`;
  problem(`${SETTINGS}: no schema for the type ${type}. Add it to ENUMS or STRUCT_SCHEMAS in scripts/extract-app-settings.mjs.`);
  return "z.unknown()";
}

function ownerOf(key) {
  const exception = SWIFT_STATE_EXCEPTIONS.get(`settings:${key}`);
  return SETTINGS_KEY_OWNERS.get(key) ?? (exception?.owner === "core-pending" ? "core" : exception?.owner);
}

/** Who answers for a key when the Host owns the file: `service` is offered, everything else only stays in the file. */
function servedBy(key, owner) {
  if (MAC_ONLY[key]) return { servedBy: "macOnly", reason: MAC_ONLY[key] };
  if (HOST_DOCUMENTS[key]) return { servedBy: "hostDocument", reason: HOST_DOCUMENTS[key] };
  if (owner === "core" && !PARTLY_CORE.has(key)) return { servedBy: "core", reason: "The primary daemon's core settings." };
  if (owner === "unused") return { servedBy: "unused", reason: "Nothing reads it." };
  return { servedBy: "service" };
}

function readCatalog() {
  const types = propertyTypes();
  const defaultOf = defaultExpressions();
  const trimmed = new Set([...body(SETTINGS, "func normalizedPaths() -> PickySettings", "struct PickySettings:").matchAll(/copy\.(\w+) = (\w+)\.trimmingCharacters/g)].map((match) => match[1]));
  const keys = codingKeys();
  if (keys.length === 0) problem(`${SETTINGS}: could not read PickySettings.CodingKeys.`);
  for (const key of [...Object.keys(MAC_ONLY), ...Object.keys(HOST_DOCUMENTS)]) if (!keys.includes(key)) problem(`scripts/extract-app-settings.mjs names ${key}, which settings.json no longer has; remove it.`);
  return keys.map((key) => {
    const type = types.get(key);
    const owner = ownerOf(key);
    if (!type) problem(`${SETTINGS}: could not read the type of ${key}.`);
    if (!owner) problem(`${key} has no owner in scripts/architecture-rules/platform-coupling.js.`);
    const expression = defaultOf(key);
    if (expression === undefined) problem(`${SETTINGS}: could not read the default of ${key}.`);
    const value = literalDefault(expression, type);
    return { key, type: type ?? "?", owner, ...servedBy(key, owner), trimmed: trimmed.has(key), default: value, expression };
  });
}

function readCliEntries() {
  const code = swift(CLI);
  const constants = new Map([...code.matchAll(/static let (\w+) = ("[^"]*"|\[[^\]]*\])/g)].map((match) => [match[1], JSON.parse(match[2])]));
  constants.set("PickyThemeSettings.key", JSON.parse(/static let key = ("[^"]*")/.exec(swift(THEME_SETTINGS))?.[1] ?? "null"));
  const list = body(CLI, "static let entries: [PickySettingsCLIEntry]");
  const entries = splitArguments(inner(list.slice(list.lastIndexOf("= [") + 2))).map((entry) => {
    const fields = labelled(inner(entry.slice(".init".length)));
    const choices = fields.get("choices");
    const allCases = /^(\w+)\.allCases\.map\(\\\.rawValue\)$/.exec(choices)?.[1];
    // `PickyAppearanceMode.cliChoices` puts light first, as the Hub's menu does.
    const ordered = choices === "PickyAppearanceMode.cliChoices" ? [...enums.PickyAppearanceMode.values].reverse() : undefined;
    return {
      key: fields.get("key")?.startsWith('"') ? JSON.parse(fields.get("key")) : constants.get(fields.get("key")),
      type: fields.get("type")?.replace(/[.`]/g, ""),
      choices: choices === "nil" ? undefined : allCases ? enums[allCases]?.values : ordered ?? constants.get(choices),
      hasChoices: choices !== "nil",
      ...Object.fromEntries(["writable", "mainAgentAllowed", "supportsToggle", "restartRequired"].map((name) => [name, fields.get(name) === "true"])),
      description: JSON.parse(fields.get("description") ?? '""'),
    };
  });
  for (const entry of entries) {
    if (!entry.key || !["bool", "string", "enum", "json"].includes(entry.type) || !entry.description || (entry.hasChoices && !entry.choices)) problem(`${CLI}: could not read the entry ${entry.key ?? "?"}.`);
  }
  if (!/cliChoices = \[PickyAppearanceMode\.light\.rawValue, PickyAppearanceMode\.dark\.rawValue\]/.test(swift(ENUMS.PickyAppearanceMode))) problem("PickyAppearanceMode.cliChoices changed; update readCliEntries.");
  return entries.map(({ hasChoices: _hasChoices, ...entry }) => entry);
}

function readLegacySecretKeys() {
  return [...body(VOICE_SECRETS, "static let legacySettingsKeys").matchAll(/\.(\w+): "(\w+)"/g)].map((match) => match[2]);
}

// ---------------------------------------------------------------- output

const HEADER = `/* GENERATED by scripts/extract-app-settings.mjs from the Mac app's Swift sources. Do not edit by hand.
 * Regenerate: node scripts/extract-app-settings.mjs   Verify: node scripts/extract-app-settings.mjs --check
 */
`;

function renderEnums() {
  const lines = Object.entries(enums).map(([name, { values }]) => `export const ${name} = ${JSON.stringify(values).replaceAll(",", ", ")} as const;`);
  return `${HEADER}\n/** The stored values of the Swift enums the settings use. */\n${lines.join("\n")}\n`;
}

function renderCatalog() {
  const catalog = readCatalog();
  const served = catalog.filter((entry) => entry.servedBy === "service");
  const entryLine = (entry) => {
    const fields = [`swiftType: ${JSON.stringify(entry.type)}`, `owner: ${JSON.stringify(entry.owner)}`, `servedBy: ${JSON.stringify(entry.servedBy)}`];
    if (entry.trimmed) fields.push("trimmed: true");
    if (entry.reason) fields.push(`reason: ${JSON.stringify(entry.reason)}`);
    return `  ${entry.key}: { ${fields.join(", ")} },`;
  };
  const cli = readCliEntries().map((entry) => `  ${JSON.stringify(entry)},`);
  return `${HEADER}
import { z } from "zod";
import * as shapes from "./shapes.js";
import * as swiftEnums from "./swift-enums.generated.js";

export interface AppSettingCatalogEntry {
  swiftType: string;
  /** Who owns the key on macOS (SETTINGS_KEY_OWNERS in scripts/architecture-rules/platform-coupling.js). */
  owner: string;
  /** Who answers for it when the Host owns the file. Only \`service\` keys are offered; the others keep their value in the file. */
  servedBy: "service" | "core" | "hostDocument" | "macOnly" | "unused";
  /** Saved without white space at its ends. */
  trimmed?: true;
  reason?: string;
}

/** Every top-level key of \`settings.json\`. */
export const APP_SETTINGS_CATALOG: Readonly<Record<string, AppSettingCatalogEntry>> = {
${catalog.map(entryLine).join("\n")}
};

/** The settings the service offers, each as it is stored; \`null\` is a key the file leaves out. */
export const AppSettingsSchema = z.object({
${served.map((entry) => `  ${entry.key}: ${schemaFor(entry.type)},`).join("\n")}
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;
export type AppSettingKey = keyof AppSettings;

/** The defaults Swift states as literals; the others are computed in read-settings.ts. */
export const LITERAL_DEFAULTS = {
${served.filter((entry) => entry.default !== undefined).map((entry) => `  ${entry.key}: ${JSON.stringify(entry.default)},`).join("\n")}
} as const satisfies Partial<AppSettings>;

export interface AppSettingCliEntry {
  key: string;
  type: "bool" | "string" | "enum" | "json";
  choices?: readonly string[];
  writable: boolean;
  mainAgentAllowed: boolean;
  supportsToggle: boolean;
  restartRequired: boolean;
  description: string;
}

/** \`picky settings\`, as \`PickySettingsCLIExposure.entries\` lists it. */
export const APP_SETTING_CLI_ENTRIES: readonly AppSettingCliEntry[] = [
${cli.join("\n")}
];

/** Keys that held a voice API key before 0.18.0 (\`PickyVoiceSecrets.legacySettingsKeys\`). */
export const LEGACY_SECRET_SETTINGS_KEYS: readonly string[] = ${JSON.stringify(readLegacySecretKeys()).replaceAll(",", ", ")};
`;
}

function ruleHashes() {
  return Object.fromEntries(RULES.map((rule) => {
    const code = body(rule.swift, rule.declaration, rule.within);
    return [rule.id, createHash("sha256").update(code.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 16)];
  }));
}

function checkRules(accept) {
  const file = path.join(root, RULE_SOURCES);
  const hashes = ruleHashes();
  if (problems.length > 0) return;
  if (accept) {
    writeFileSync(file, `${JSON.stringify(hashes, null, 2)}\n`);
    return;
  }
  const recorded = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  for (const rule of RULES) {
    if (recorded[rule.id] === hashes[rule.id]) continue;
    problem(`${rule.swift}: \`${rule.declaration}\` changed. Bring ${OUTPUT_FOLDER}/${rule.typescript} in line with it (and its tests), then run node scripts/extract-app-settings.mjs --accept-rules.`);
  }
  for (const id of Object.keys(recorded)) if (!(id in hashes)) problem(`${RULE_SOURCES} names the rule ${id}, which scripts/extract-app-settings.mjs no longer has.`);
}

function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || (mode !== undefined && mode !== "--check" && mode !== "--accept-rules")) {
    console.error("Usage: node scripts/extract-app-settings.mjs [--check | --accept-rules]");
    return 64;
  }
  const outputs = { [ENUMS_OUTPUT]: renderEnums(), [CATALOG_OUTPUT]: renderCatalog() };
  checkRules(mode === "--accept-rules");
  if (problems.length > 0) {
    for (const message of problems) console.error(`error: ${message}`);
    return 1;
  }
  let stale = 0;
  for (const [relative, content] of Object.entries(outputs)) {
    const target = path.join(root, relative);
    const current = existsSync(target) ? readFileSync(target, "utf8").replaceAll("\r\n", "\n") : undefined;
    if (current === content) continue;
    if (mode === "--check") {
      console.error(`${relative} is out of date with the Mac app's settings. Run: node scripts/extract-app-settings.mjs`);
      stale += 1;
    } else {
      writeFileSync(target, content);
      console.log(`wrote ${relative}`);
    }
  }
  if (stale === 0) console.log("The app settings catalog matches the Mac app's settings.");
  return stale === 0 ? 0 : 1;
}

process.exitCode = main();
