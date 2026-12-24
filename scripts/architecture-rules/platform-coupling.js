/* eslint-disable no-console */
"use strict";

// Step 0 of docs/multi-platform-plan.md: Picky's macOS coupling may shrink but
// not grow while the platform-neutral core moves out of Picky.app.
//
// Each rule pins what exists today. Anything new fails until someone decides
// where it belongs: in agentd (preferred), or in an explicit exception below
// that names its owner and the plan stage that removes it. A pinned entry that
// disappears must be deleted from its baseline so the ratchet keeps shrinking.
//
// `node scripts/check-architecture-rules.js --print-platform-coupling` prints
// the sets the guard currently detects.

const PLAN = "docs/multi-platform-plan.md";
const GUARD_FILE = "scripts/architecture-rules/platform-coupling.js";

// ---------------------------------------------------------------------------
// 1. agentd must not grow new macOS assumptions outside its OS adapters.
// ---------------------------------------------------------------------------

const MAC_ONLY_COMMANDS = "launchctl|plutil|osascript|open|defaults|security|sw_vers|pbcopy|pbpaste|screencapture";
const AGENTD_MAC_ASSUMPTION_PATTERNS = [
  { pattern: /["'`]Application Support["'`]/, label: "the macOS Application Support folder" },
  { pattern: /["'`]LaunchAgents["'`]/, label: "a launchd LaunchAgents path" },
  { pattern: new RegExp(String.raw`["'\`](?:/usr)?/bin/(?:${MAC_ONLY_COMMANDS})["'\`]`), label: "a macOS-only system command" },
  { pattern: new RegExp(String.raw`\b(?:execFile|execFileSync|spawn|spawnSync|exec|execSync)\(\s*["'\`](?:${MAC_ONLY_COMMANDS})["'\`]`), label: "a macOS-only system command" },
  { pattern: /["'`]\/opt\/homebrew\b/, label: "a Homebrew install path" },
  { pattern: /\bprocess\.platform\s*[!=]==?\s*["'`]darwin["'`]/, label: "a darwin-only branch" },
];

// Files allowed to hold macOS specifics, with the reason. A trailing slash
// allows a whole folder.
const AGENTD_PLATFORM_ADAPTERS = new Map([
  ["agentd/src/platform/", "the OS adapter folder: per-OS paths are decided here"],
  ["agentd/src/application/cron-package-lifecycle.ts", "launchd adapter for the curated Cron extension, which installs a LaunchAgent (moves behind the OS capability ports in step 3)"],
  ["agentd/src/runtime/pi-sdk-runtime-helpers.ts", "fd lookup list; the Homebrew path is one candidate among other Unix paths"],
]);

function agentdMacAssumptions(text) {
  return AGENTD_MAC_ASSUMPTION_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ label }) => label);
}

function isAgentdPlatformAdapter(relative) {
  for (const allowed of AGENTD_PLATFORM_ADAPTERS.keys()) {
    if (allowed.endsWith("/") ? relative.startsWith(allowed) : relative === allowed) return true;
  }
  return false;
}

function checkAgentdMacAssumptions(ctx) {
  const files = ctx.walk("agentd/src", (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !ctx.rel(file).includes("/__tests__/"));
  for (const file of files) {
    const relative = ctx.rel(file);
    if (isAgentdPlatformAdapter(relative)) continue;
    const found = agentdMacAssumptions(ctx.fs.readFileSync(file, "utf8"));
    if (found.length > 0) {
      ctx.addError(
        `${relative} hard-codes ${[...new Set(found)].join(", ")}. agentd must also run where Picky.app does not; ` +
          `ask agentd/src/platform/ for the per-OS value instead (${PLAN} section 4.1).`,
      );
    }
  }
  for (const allowed of AGENTD_PLATFORM_ADAPTERS.keys()) {
    if (!ctx.exists(allowed.replace(/\/$/, ""))) ctx.addError(`${GUARD_FILE} allows macOS specifics in ${allowed}, which no longer exists; remove the entry.`);
  }
}

// Windows support is decided in the same place (docs/multi-platform-plan.md section 4.1): a win32 branch belongs in agentd/src/platform/,
// and its callers ask a helper there. These files had one before that rule. The list may shrink, not grow.
const AGENTD_WIN32_BRANCH_FOLDER = "agentd/src/platform/";
// Any comparison with the literal, whatever holds the platform (`process.platform`, `os.platform()`, an option), and a `case`. Passing
// "win32" on as an argument is not a branch.
const AGENTD_WIN32_BRANCH_PATTERN = /[!=]==?\s*["'`]win32["'`]|["'`]win32["'`]\s*[!=]==?|\bcase\s+["'`]win32["'`]/g;
const AGENTD_WIN32_BRANCH_EXCEPTIONS = new Map([
  ["agentd/src/host/repository/process-runner.ts", { branches: 1, reason: "starts git and gh in a process group, which Windows does not have; goes when it uses platform/process-tree.ts" }],
  ["agentd/src/host/github/gh-process.ts", { branches: 1, reason: "the same for `gh auth login`; goes when it uses platform/process-tree.ts" }],
  ["agentd/src/application/package-process-controller.ts", { branches: 1, reason: "the same for package commands; goes when it uses platform/process-tree.ts" }],
  ["agentd/src/application/npm-command-runner.ts", { branches: 1, reason: "the same for the npm runner's child; goes when it uses platform/process-tree.ts" }],
]);
// Lower-only: lower it when an entry above goes.
const AGENTD_WIN32_BRANCH_EXCEPTIONS_SIZE = 4;

function win32BranchCount(text) {
  return [...text.matchAll(AGENTD_WIN32_BRANCH_PATTERN)].length;
}

// The error for a file with `count` win32 branches, or undefined when that is what the list allows.
function win32BranchProblem(relative, count, exceptions) {
  if (relative.startsWith(AGENTD_WIN32_BRANCH_FOLDER)) return undefined;
  const allowed = exceptions.get(relative)?.branches ?? 0;
  if (count > allowed) {
    return `${relative} has ${count} win32 branch(es), ${allowed} allowed. Put the per-OS decision in ${AGENTD_WIN32_BRANCH_FOLDER} ` +
      `and call that helper (${PLAN} section 4.1).`;
  }
  if (count < allowed) {
    return `${relative} has ${count} win32 branch(es) but AGENTD_WIN32_BRANCH_EXCEPTIONS in ${GUARD_FILE} allows ${allowed}; lower or remove the entry so the ratchet keeps the gain.`;
  }
  return undefined;
}

function checkAgentdWin32Branches(ctx) {
  const files = ctx.walk("agentd/src", (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !ctx.rel(file).includes("/__tests__/"));
  for (const file of files) {
    const problem = win32BranchProblem(ctx.rel(file), win32BranchCount(ctx.fs.readFileSync(file, "utf8")), AGENTD_WIN32_BRANCH_EXCEPTIONS);
    if (problem) ctx.addError(problem);
  }
  for (const [relative, entry] of AGENTD_WIN32_BRANCH_EXCEPTIONS) {
    if (!ctx.exists(relative)) ctx.addError(`${GUARD_FILE} allows a win32 branch in ${relative}, which no longer exists; remove the entry.`);
    if (!entry.reason) ctx.addError(`AGENTD_WIN32_BRANCH_EXCEPTIONS "${relative}" needs a reason.`);
  }
  if (AGENTD_WIN32_BRANCH_EXCEPTIONS.size !== AGENTD_WIN32_BRANCH_EXCEPTIONS_SIZE) {
    ctx.addError(
      `AGENTD_WIN32_BRANCH_EXCEPTIONS has ${AGENTD_WIN32_BRANCH_EXCEPTIONS.size} files, AGENTD_WIN32_BRANCH_EXCEPTIONS_SIZE is ${AGENTD_WIN32_BRANCH_EXCEPTIONS_SIZE}. ` +
        `Lower the size when an entry goes; do not add entries, put the branch in ${AGENTD_WIN32_BRANCH_FOLDER}.`,
    );
  }
}

// ---------------------------------------------------------------------------
// 2. The daemon must not gain new ways to ask Picky.app for state or work.
//    Every such ask-back is something a Windows/Linux client, the phone, and
//    the CLI would also depend on Picky.app for.
// ---------------------------------------------------------------------------

// `registerAppCapabilities` values: the daemon finds "the app" by capability.
const APP_CAPABILITY_BASELINE = new Set([
  "externalEntry",
  "pushToTalkControl",
  "settingsControl",
  "debugControl",
  "sessionProjectionV2",
]);

// Commands with which the app answers a daemon request.
const APP_COMPLETION_COMMAND_BASELINE = new Set([
  "completeDebugApp",
  "completeExternalEntryRequest",
  "completePickySettingsRequest",
  "completePushToTalkControlRequest",
]);

// Reviewed additions that must stay app-owned for now:
// "<capability|command|operation>:<name>" -> "<reason and the stage that removes it>".
const APP_ASK_BACK_EXCEPTIONS = new Map([
  ["capability:deviceControl", "The device-control executor drives macOS Accessibility and the bundled Cua driver, so the Mac app owns it; another platform ships its own executor behind the same capability (docs/device-control-design.md section 8.2). No removal stage."],
  ["command:completeDeviceControl", "The Mac app's answer to `deviceControlRequested`, as above."],
  ["capability:feedback", "`picky feedback` stores a report in the Mac app's feedback outbox, which posts it with the Slack token bundled in Picky.app and attaches a diagnostics bundle built from macOS logs and crash reports. Moving it needs that delivery off the app (a Picky-run endpoint instead of the bundled token, docs/account-services-plan.md). No removal stage yet."],
  ["command:completeFeedbackSubmission", "The Mac app's answer to `feedbackSubmissionRequested`, as above."],
  ["capability:appControl", "`picky open`, `picky stop`, and `picky main-new` act on the desktop client's own surface: one of its windows, and the main conversation as its Stop and New conversation controls end it, which also settles its speech, cursor, and drawings. No other client needs that state from Picky.app: with no desktop client connected the daemon stops or resets the main agent itself (agentd/src/features/app-control/handlers.ts), and another desktop client answers the same capability with its own windows. No removal stage."],
  ["command:completeAppControl", "The desktop app's answer to `appControlRequested`, as above."],
]);

// Held by the Host, which is platform-neutral Node and not Picky.app (docs/multi-platform-plan.md steps 2f and 2g): the primary asks the
// Host's client link to create a Pickle in a child (`completePickleCreation`), and every daemon asks its Host link where a finished
// Pickle's completion goes (`completePickleCompletion`). No app serves either, so neither is an ask-back to the app and neither
// enters the baselines above. The app's `pickleBridge` capability and its one operation, `notifyMainOfPickleCompletion`, ended with 2g.
// The same link holds `pickleIdleRelease` on a child's connection: the child asks the Host whether it may release itself while its
// Pickle is quiet, and the Host answers with `completePickleIdleRelease`. Every link also holds `inboxRequests`: an agent's mailbox
// tool asks the Host, which keeps the mailbox (docs/inbox-plan.md), and the Host answers with `completeInboxRequest`.
// An agent's Vault tool asks the Host the same way (`vaultRequests`, answered with `completeVaultRequest`, docs/vault-implementation.md 7.2).
// A Pickle's pull request tool asks the Host the same way (`githubRequests`, answered with `completeGithubRequest`, docs/github-connector-plan.md 11.3).
const HOST_HELD_CAPABILITIES = new Set(["pickleCreation", "pickleCompletion", "pickleIdleRelease", "inboxRequests", "githubRequests", "vaultRequests"]);
const HOST_ANSWERED_COMMANDS = new Set(["completePickleCreation", "completePickleCompletion", "completePickleIdleRelease", "completeInboxRequest", "completeGithubRequest", "completeVaultRequest"]);

function zodEnumLiterals(body) {
  return new Set([...body.replace(/\/\/[^\n]*/g, "").matchAll(/"([A-Za-z0-9_]+)"/g)].map((match) => match[1]));
}

function appCapabilities(protocolSource) {
  const match = protocolSource.match(/export const PickyAppCapabilitySchema = z\.enum\(\[([\s\S]*?)\]\)/);
  return match ? zodEnumLiterals(match[1]) : undefined;
}

function appCompletionCommands(commandTypes) {
  return new Set([...commandTypes].filter((type) => /^complete[A-Z]/.test(type)));
}

function ratchetDiff(current, baseline, exceptions, kind) {
  const added = [...current].filter((name) => !baseline.has(name) && !exceptions.has(`${kind}:${name}`)).sort();
  const removed = [...baseline].filter((name) => !current.has(name)).sort();
  const staleExceptions = [...exceptions.keys()]
    .filter((key) => key.startsWith(`${kind}:`) && !current.has(key.slice(kind.length + 1)))
    .sort();
  return { added, removed, staleExceptions };
}

function reportAskBackDiff(ctx, kind, diff, baselineName, source) {
  for (const name of diff.added) {
    ctx.addError(
      `New app ask-back ${kind} "${name}" in ${source}: the daemon would depend on Picky.app for it, and so would every ` +
        `future client. Keep the state or work in agentd (${PLAN} section 4.2). If Picky.app must own it for now, add ` +
        `"${kind}:${name}" to APP_ASK_BACK_EXCEPTIONS in ${GUARD_FILE} with the stage that removes it.`,
    );
  }
  for (const name of diff.removed) {
    ctx.addError(`App ask-back ${kind} "${name}" no longer exists in ${source}; delete it from ${baselineName} in ${GUARD_FILE} so the ratchet keeps the gain.`);
  }
  for (const key of diff.staleExceptions) {
    ctx.addError(`APP_ASK_BACK_EXCEPTIONS lists "${key}", which no longer exists in ${source}; remove the exception.`);
  }
}

function checkAppAskBacks(ctx) {
  const protocolSource = ctx.read("agentd/src/protocol.ts");
  const capabilities = appCapabilities(protocolSource);
  const commandTypes = ctx.zodUnionTypeLiterals(protocolSource, "CommandEnvelopeSchema", ctx.featureSliceSchemaSources());
  if (!capabilities) ctx.addError(`${GUARD_FILE} could not read PickyAppCapabilitySchema from agentd/src/protocol.ts.`);
  if (!commandTypes) ctx.addError(`${GUARD_FILE} could not read CommandEnvelopeSchema from agentd/src/protocol.ts.`);
  if (!capabilities || !commandTypes) return;
  const appHeld = new Set([...capabilities].filter((name) => !HOST_HELD_CAPABILITIES.has(name)));
  const appAnswered = new Set([...appCompletionCommands(commandTypes)].filter((name) => !HOST_ANSWERED_COMMANDS.has(name)));
  reportAskBackDiff(ctx, "capability", ratchetDiff(appHeld, APP_CAPABILITY_BASELINE, APP_ASK_BACK_EXCEPTIONS, "capability"), "APP_CAPABILITY_BASELINE", "PickyAppCapabilitySchema");
  reportAskBackDiff(ctx, "command", ratchetDiff(appAnswered, APP_COMPLETION_COMMAND_BASELINE, APP_ASK_BACK_EXCEPTIONS, "command"), "APP_COMPLETION_COMMAND_BASELINE", "CommandEnvelopeSchema");
}

// ---------------------------------------------------------------------------
// 3. Picky.app must not start persisting new product state in Swift.
//    Settings and records other clients need belong to agentd; only
//    presentation state of this Mac (window frames, panel layout) stays here.
// ---------------------------------------------------------------------------

const SETTINGS_FILE = "Picky/App/Settings/PickySettings.swift";

// Top-level `PickySettings` CodingKeys (`settings.json`) at step 0, each with
// the owner it moves to (docs/multi-platform-plan.md section 5.1). Fields
// nested inside a value (for example `notifications`) are not pinned one by one.
// Step 1d moved the six API keys to the Keychain; checkSecretCodingKeys rejects
// secret-like CodingKeys in PickySettings.
const SETTINGS_KEY_OWNER_KINDS = new Map([
  ["core", "agentd owns it from step 1c: the daemon consumes it, or the CLI and other clients need it"],
  ["host", "moves with the Host in step 2: dock layout, recent folders, remote access"],
  ["launcher", "read when a daemon starts, never changed while it runs; the process owner keeps it (the Host in step 2)"],
  ["voice", "speech provider choice and parameters; moves behind the voice port in step 3"],
  ["mac-app", "this Mac app only: windows, panels, shortcuts, capture, updates, onboarding"],
  ["unused", "nothing outside the settings model and its store reads it; delete it in a cleanup"],
]);
const SETTINGS_KEY_OWNERS = new Map([
  ["defaultCwd", "core"],
  ["disabledBuiltinTools", "core"],
  ["mainAgentModelPattern", "core"],
  ["mainAgentThinkingLevel", "core"],
  ["mainAgentFastMode", "core"],
  ["pickleAgentModelPattern", "core"],
  ["pickleAgentThinkingLevel", "core"],
  ["taskModelPresets", "core"],
  ["mainAgentDisplayName", "core"],
  ["notifications", "core"],
  ["dockLayout", "host"],
  ["hudDockGroupsExpandedForListDock", "host"],
  ["recentPickleCwds", "host"],
  ["pinnedPickleCwds", "host"],
  ["remoteAccess", "host"],
  ["piBinaryPath", "launcher"],
  ["piCodingAgentDir", "launcher"],
  ["mainAgentCwd", "launcher"],
  ["archivedPickleAutoDeleteEnabled", "launcher"],
  ["sttProvider", "voice"],
  ["ttsProvider", "voice"],
  ["ttsEnabled", "voice"],
  ["edgeTTSVoice", "voice"],
  ["azureOpenAIEndpoint", "voice"],
  ["azureOpenAITTSEndpoint", "voice"],
  ["azureOpenAITTSVoice", "voice"],
  ["azureSTTPreferredLanguage", "voice"],
  ["openAITTSVoice", "voice"],
  ["openAITTSModel", "voice"],
  ["openAISTTModel", "voice"],
  ["openAISTTPreferredLanguage", "voice"],
  ["openAITTSBaseURL", "voice"],
  ["openAISTTBaseURL", "voice"],
  ["elevenLabsTTSVoiceID", "voice"],
  ["elevenLabsTTSModel", "voice"],
  ["elevenLabsTTSOutputFormat", "voice"],
  ["elevenLabsTTSBaseURL", "voice"],
  ["elevenLabsSTTModel", "voice"],
  ["elevenLabsSTTLanguage", "voice"],
  ["groqSTTModel", "voice"],
  ["groqSTTLanguage", "voice"],
  ["sttVocabulary", "voice"],
  ["sttIncludesContextTerms", "voice"],
  ["appearance", "mac-app"],
  ["cursor", "mac-app"],
  ["overlayBubbles", "mac-app"],
  ["fontScales", "mac-app"],
  ["screenContextScope", "mac-app"],
  ["armedPickleDispatchMode", "mac-app"],
  ["screenshotQuality", "mac-app"],
  ["attachScreenshotsOnlyWhenInked", "mac-app"],
  ["useConversationCard", "mac-app"],
  ["pushToTalkShortcut", "mac-app"],
  ["quickInputShortcut", "mac-app"],
  ["focusPickleShortcut", "mac-app"],
  ["hudDockPositions", "mac-app"],
  ["hudDockVisible", "mac-app"],
  ["hudDockVisibilityByDisplayID", "mac-app"],
  ["hudDockSizePreset", "mac-app"],
  ["hudDockSizePresetsByDisplayID", "mac-app"],
  ["hudDockGroupCollapseByDisplayID", "mac-app"],
  ["hudDockExpansionPinnedByDisplayID", "mac-app"],
  ["hudCardSizes", "mac-app"],
  ["updateChannel", "mac-app"],
  ["updatesAutomaticChecksEnabled", "mac-app"],
  ["shellCommandAutoInstallOptedOut", "mac-app"],
  ["mainThreadWatchdogEnabled", "mac-app"],
  ["loginItemChoiceRecorded", "mac-app"],
  ["loginItemFirstRunReviewPending", "mac-app"],
  ["appLanguage", "mac-app"],
  ["detachedPanelFrames", "mac-app"],
  ["reportViewerOutlinePresented", "mac-app"],
  ["reviewDiffLayout", "mac-app"],
  ["reviewSidebarWidth", "mac-app"],
  ["mainAgentNameSetupCompleted", "mac-app"],
  ["onboardingProgress", "mac-app"],
  ["worktreeParent", "unused"],
  ["preferredToolVisibility", "unused"],
  ["readOnlyInvestigationPreference", "unused"],
  ["daemonPath", "unused"],
  ["logPath", "unused"],
]);
// Lower-only. New keys go to SWIFT_STATE_EXCEPTIONS with a reason, not into
// SETTINGS_KEY_OWNERS; lower this when a key leaves settings.json.
const SETTINGS_KEY_BASELINE_SIZE = 81;

// Swift files that read or write UserDefaults at step 0. A new key inside one
// of these files is not caught; a new file is.
const USER_DEFAULTS_FILE_BASELINE = new Set([
  "Picky/App/Settings/PickyLegacyCursorPreferenceMigration.swift",
  "Picky/App/WindowPositionManager.swift",
  "Picky/Companion/PickyPermissionMonitor.swift",
  "Picky/Context/PickyAppSupport.swift",
  "Picky/HUD/Conversation/PickyComposerFastModeNotice.swift",
  "Picky/HUD/PickyDetachedPanelFrameAutosaver.swift",
  "Picky/HUD/PickyHUDUtilityPanel.swift",
  "Picky/HUD/PickyHUDView.swift",
  "Picky/HUD/Review/PickyReviewDraftPersistence.swift",
  "Picky/Hub/Plugins/PickyHubPluginCatalog.swift",
  "Picky/Hub/Statistics/PickyHubStatisticsStore.swift",
  "Picky/Localization/LocaleManager.swift",
  "Picky/Remote/PickyRemoteAccessController.swift",
  "Picky/Sessions/PickyComposerDraftStore.swift",
  "Picky/Sessions/PickySessionSelectionStore.swift",
  "Picky/Updates/PickyUpdaterController.swift",
  "Picky/UsageLimits/PickyUsageLimitsStore.swift",
]);

// Reviewed additions. Owner is "mac-app" (this Mac app only, such as window
// or panel state; stays in Swift) or "core-pending" (product state that moves
// to agentd; name the stage). Keys: "settings:<key>" or "userDefaults:<path>".
const SWIFT_STATE_EXCEPTIONS = new Map([
  ["userDefaults:Picky/Companion/Dictation/AppleSpeechDictationAvailability.swift", {
    owner: "mac-app",
    reason: "Remembers that this Mac's Apple Speech recognizer refused because macOS Dictation is off (kLSRErrorDomain 201), for the warning on the Mac's speech-recognition settings card. It describes a macOS setting of this Mac only.",
  }],
  ["settings:memoryCleanupModelPattern", {
    owner: "core-pending",
    reason: "Mirror of the core setting memory.cleanupModel, which the primary daemon already owns and memory cleanup reads (docs/memory-dreaming.md). The settings.json copy goes with the other core mirrors (taskModelPresets) when step 1c drops them.",
  }],
  ["settings:meetingNotesModelPattern", {
    owner: "core-pending",
    reason: "Mirror of the core setting meetingNotes.model, which the primary daemon already owns and meeting notes read (docs/meeting-mode-plan.md). The settings.json copy goes with the other core mirrors (taskModelPresets) when step 1c drops them.",
  }],
  ["settings:showOverlayInScreenRecordings", {
    owner: "mac-app",
    reason: "Whether this Mac's overlay windows (cursor, bubbles, pills) use sharingType .readOnly so other apps' screen recordings show them; only the Mac app draws those windows.",
  }],
  ["settings:loginItemDefaultRegistrationPending", {
    owner: "mac-app",
    reason: "Whether a fresh install still owes its default open-at-login registration (SMAppService on this Mac), applied when the switch is first shown; it belongs with loginItemChoiceRecorded.",
  }],
  ["settings:backgroundHost", {
    owner: "mac-app",
    reason: "Whether this Mac's app registers the Host's LaunchAgent with SMAppService so the Host outlives the app (docs/host-background-mode.md, U3); only the Mac app can register it, and the Host itself never reads it.",
  }],
  ["settings:pickleAutoNameEnabled", {
    owner: "core-pending",
    reason: "Mirror of the core setting pickleAgent.autoName, which the primary daemon owns and reads when a Pickle asks for a name. The settings.json copy goes with the other core mirrors (taskModelPresets) when step 1c drops them.",
  }],
  ["settings:pickleAutoRouteEnabled", {
    owner: "core-pending",
    reason: "Mirror of the core setting pickleAgent.autoRoute, which the primary daemon owns and reads when a Pickle's daemon asks how to deliver a message. The settings.json copy goes with the other core mirrors (taskModelPresets) when step 1c drops them.",
  }],
  ["settings:pickleAutoRouteModelPattern", {
    owner: "core-pending",
    reason: "Mirror of the core setting pickleAgent.autoRouteModel, which the primary daemon owns and the auto delivery service reads. The settings.json copy goes with the other core mirrors (taskModelPresets) when step 1c drops them.",
  }],
  ["settings:pickleAutoNameModelPattern", {
    owner: "core-pending",
    reason: "Mirror of the core setting pickleAgent.autoNameModel, which the primary daemon owns and the Pickle naming service reads. The settings.json copy goes with the other core mirrors (taskModelPresets) when step 1c drops them.",
  }],
  ["settings:virtualMeetingModelPattern", {
    owner: "core-pending",
    reason: "Mirror of the core setting virtualMeeting.model, which the primary daemon owns and the virtual meeting's conversation reads (docs/virtual-meeting-implementation.md). The settings.json copy goes with the other core mirrors (taskModelPresets) when step 1c drops them.",
  }],
  ["settings:deviceControlBlockedBundleIDs", {
    owner: "mac-app",
    reason: "Apps this Mac's user never wants operated; bundle identifiers that only the Mac app's device control executor reads.",
  }],
  ["settings:chromeAutoAllow", {
    owner: "mac-app",
    reason: "Whether this Mac's app presses Allow or Cancel in Chrome's remote debugging dialog while picky chrome connects; only the Mac app's accessibility code can see that dialog.",
  }],
  ["settings:deviceControlActionSpeed", {
    owner: "mac-app",
    reason: "How long the Mac app's device control executor waits for the mascot on screen before it sends an input; only the Mac app's presenter reads it.",
  }],
  ["settings:deviceControlAwayDelay", {
    owner: "mac-app",
    reason: "How long without input on this Mac counts as its user being away; only the Mac app's device control executor reads it, against this Mac's own input idle time.",
  }],
  ["settings:deviceControlIgnoresKeepAwakeTools", {
    owner: "mac-app",
    reason: "Whether a keep-awake tool's display assertion on this Mac stops counting as its user being there; only the Mac app's device control executor reads it, against this Mac's power assertions.",
  }],
  ["settings:ttsSkipWhileMuted", {
    owner: "mac-app",
    reason: "Skips desktop speech synthesis while this Mac's audio output is muted; only the Mac app's speech playback reads it, and remote clients never trigger desktop voice.",
  }],
  ["settings:reviewTimelineHeight", {
    owner: "mac-app",
    reason: "Height of the review window's commit area on this Mac, like reviewSidebarWidth.",
  }],
  ["settings:reviewWrapsLines", {
    owner: "mac-app",
    reason: "Whether this Mac's review window wraps long lines instead of scrolling them sideways, like reviewDiffLayout.",
  }],
  ["settings:uiTheme", {
    owner: "mac-app",
    reason: "The colors this Mac's app draws its windows with (picky ui-theme-apply, docs/ui-customization-plan.md). Only the Mac app draws SwiftUI and AppKit surfaces; the phone web app keeps its own stylesheet.",
  }],
  ["settings:virtualMeeting", {
    owner: "mac-app",
    reason: "The persona and way of talking this Mac's Hub start sheet opens on (the ones used last). Only the sheet reads it; the Host keeps the personas and the meetings, and the CLI names its own.",
  }],
  ["settings:inbox", {
    owner: "mac-app",
    reason: "Whether an arriving inbox item shows in this Mac's dock or as a macOS banner (inbox.arrivalNotices). Only the Mac app draws those notices; the Host keeps the items and the menu bar count does not depend on it.",
  }],
  ["settings:backgroundHost", {
    owner: "mac-app",
    reason: "Whether this Mac's app starts the Host as its child or attaches to one that keeps running on its own (backgroundHost.enabled, docs/host-background-mode.md). Only the Mac app launches or attaches to the Host; the Host itself does not read it.",
  }],
  ["userDefaults:Picky/Hub/Statistics/PickyHubActivityLedger.swift", {
    owner: "mac-app",
    reason: "Daily counts of this Mac's own Picky activity (voice, Quick Input, overlays, spoken replies) behind the Hub badges, next to the earned medals PickyHubStatisticsStore already keeps.",
  }],
  ["userDefaults:Picky/HUD/Review/PickyReviewBranchPinPersistence.swift", {
    owner: "mac-app",
    reason: "Branches pinned in this Mac's review branch picker; a presentation preference with no other client.",
  }],
  ["userDefaults:Picky/Sessions/PickyConversationReadPositionStore.swift", {
    owner: "mac-app",
    reason: "Where this Mac's Pickle card was last scrolled to the end, so reopening resumes at the first unread message. A per-device reading position: the phone keeps its own scroll.",
  }],
  ["userDefaults:Picky/App/PickySkillInstaller+Launch.swift", {
    owner: "mac-app",
    reason: "Last Mac app build checked for bundled skill updates in this Pi directory. Only this app ships these resources and runs the launch check.",
  }],
  ["userDefaults:Picky/Hub/Plugins/PickyHubConnectorStatusCache.swift", {
    owner: "mac-app",
    reason: "Display cache of the last connector list the daemon sent, so Hub > Integrations draws the service cards at once while it asks again. The daemon keeps the real state; nothing reads this cache but that page.",
  }],
]);
const SWIFT_STATE_OWNERS = new Set(["mac-app", "core-pending"]);

// Brace-matched body of the first `enum CodingKeys: String, CodingKey` declared
// after `struct PickySettings`. Positions come from the comment/string-stripped
// source, which keeps every offset, and raw values from the original text.
function pickySettingsCodingKeys(source, stripSwiftCommentsAndStrings) {
  const code = stripSwiftCommentsAndStrings(source);
  const struct = code.search(/\bstruct\s+PickySettings\b[^{]*\{/);
  if (struct === -1) return undefined;
  const enumMatch = /\benum\s+CodingKeys\s*:\s*String\s*,\s*CodingKey\s*\{/g;
  enumMatch.lastIndex = struct;
  const header = enumMatch.exec(code);
  if (!header) return undefined;
  const open = header.index + header[0].length - 1;
  let depth = 0;
  let close = open;
  for (; close < code.length; close += 1) {
    if (code[close] === "{") depth += 1;
    else if (code[close] === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const bodyCode = code.slice(open + 1, close);
  const bodySource = source.slice(open + 1, close);
  const keys = new Set();
  let offset = 0;
  for (const line of bodyCode.split("\n")) {
    const caseLine = line.match(/^\s*case\s+(.+)$/);
    if (caseLine) {
      const originalLine = bodySource.slice(offset, offset + line.length);
      for (const entry of caseLine[1].split(",")) {
        const name = entry.trim().match(/^([A-Za-z0-9_]+)(\s*=)?/);
        if (!name) continue;
        if (name[2]) {
          const raw = originalLine.match(new RegExp(String.raw`\b${name[1]}\s*=\s*"([^"]+)"`));
          keys.add(raw ? raw[1] : name[1]);
        } else {
          keys.add(name[1]);
        }
      }
    }
    offset += line.length + 1;
  }
  return keys;
}

function usesUserDefaults(source, stripSwiftCommentsAndStrings) {
  return /\bUserDefaults\b|\bPickyRuntimeEnvironment\s*\.\s*userDefaults\b/.test(stripSwiftCommentsAndStrings(source));
}

function userDefaultsFiles(ctx) {
  return new Set(
    ctx.walk("Picky", (file) => file.endsWith(".swift"))
      .filter((file) => usesUserDefaults(ctx.fs.readFileSync(file, "utf8"), ctx.stripSwiftCommentsAndStrings))
      .map((file) => ctx.rel(file)),
  );
}

function reportSwiftStateDiff(ctx, kind, diff, baselineName, what, removalHint = "") {
  for (const name of diff.added) {
    ctx.addError(
      `New Swift-persisted state: ${what} "${name}". Product state that the CLI, the phone, or a future Windows/Linux ` +
        `client needs belongs in agentd (${PLAN} section 4.2). If this is presentation state of this Mac only, or must stay ` +
        `in Swift until a later stage, add "${kind}:${name}" to SWIFT_STATE_EXCEPTIONS in ${GUARD_FILE} as ` +
        `"mac-app" or "core-pending".`,
    );
  }
  for (const name of diff.removed) {
    ctx.addError(`${what} "${name}" is no longer persisted in Swift; delete it from ${baselineName} in ${GUARD_FILE}${removalHint}.`);
  }
  for (const key of diff.staleExceptions) {
    ctx.addError(`SWIFT_STATE_EXCEPTIONS lists "${key}", which is no longer persisted in Swift; remove the exception.`);
  }
}

function checkSwiftStateExceptions(ctx) {
  for (const [key, entry] of SWIFT_STATE_EXCEPTIONS) {
    if (!/^(?:settings|userDefaults):\S+$/.test(key)) ctx.addError(`SWIFT_STATE_EXCEPTIONS key "${key}" must look like "settings:<key>" or "userDefaults:<path>".`);
    if (!entry || !SWIFT_STATE_OWNERS.has(entry.owner) || !entry.reason) {
      ctx.addError(`SWIFT_STATE_EXCEPTIONS "${key}" needs { owner: "mac-app" | "core-pending", reason }.`);
    }
  }
}

function checkSettingsKeyOwners(ctx) {
  for (const [key, owner] of SETTINGS_KEY_OWNERS) {
    if (!SETTINGS_KEY_OWNER_KINDS.has(owner)) ctx.addError(`SETTINGS_KEY_OWNERS gives "${key}" the unknown owner "${owner}"; use one of ${[...SETTINGS_KEY_OWNER_KINDS.keys()].join(", ")}.`);
  }
  if (SETTINGS_KEY_OWNERS.size > SETTINGS_KEY_BASELINE_SIZE) {
    ctx.addError(`SETTINGS_KEY_OWNERS grew to ${SETTINGS_KEY_OWNERS.size} keys, above SETTINGS_KEY_BASELINE_SIZE ${SETTINGS_KEY_BASELINE_SIZE}. Add a new settings.json key to SWIFT_STATE_EXCEPTIONS with its reason instead.`);
  } else if (SETTINGS_KEY_OWNERS.size < SETTINGS_KEY_BASELINE_SIZE) {
    ctx.addError(`SETTINGS_KEY_OWNERS has ${SETTINGS_KEY_OWNERS.size} keys; lower SETTINGS_KEY_BASELINE_SIZE to ${SETTINGS_KEY_OWNERS.size} so the ratchet keeps the gain.`);
  }
}

// The settings model and its store decode, default, and validate every key, so
// they do not count as readers of an "unused" key.
const SETTINGS_MODEL_FILES = new Set([SETTINGS_FILE, "Picky/App/Settings/PickySettingsStore.swift"]);

// Member accesses (`settings.key`, `\.key`) of "unused" keys outside the
// settings model. An "unused" classification is only true while there are none.
function unusedSettingsKeyReadersIn(code, unusedKeys) {
  if (unusedKeys.length === 0) return [];
  return [...code.matchAll(new RegExp(String.raw`\.\s*(${unusedKeys.join("|")})\b`, "g"))].map((match) => match[1]);
}

function unusedSettingsKeyReaders(ctx) {
  const unused = [...SETTINGS_KEY_OWNERS].filter(([, owner]) => owner === "unused").map(([key]) => key);
  if (unused.length === 0) return [];
  const readers = [];
  for (const file of ctx.walk("Picky", (candidate) => candidate.endsWith(".swift") && !SETTINGS_MODEL_FILES.has(ctx.rel(candidate)))) {
    const code = ctx.stripSwiftCommentsAndStrings(ctx.fs.readFileSync(file, "utf8"));
    for (const key of unusedSettingsKeyReadersIn(code, unused)) readers.push({ key, file: ctx.rel(file) });
  }
  return readers;
}

function checkSwiftPersistedState(ctx) {
  checkSwiftStateExceptions(ctx);
  checkSettingsKeyOwners(ctx);
  for (const { key, file } of unusedSettingsKeyReaders(ctx)) {
    ctx.addError(`settings.json key "${key}" is classified "unused" in ${GUARD_FILE}, but ${file} now reads it. Give it its real owner in SETTINGS_KEY_OWNERS.`);
  }
  const settingsKeys = pickySettingsCodingKeys(ctx.read(SETTINGS_FILE), ctx.stripSwiftCommentsAndStrings);
  if (!settingsKeys) ctx.addError(`${GUARD_FILE} could not read the PickySettings CodingKeys in ${SETTINGS_FILE}.`);
  else reportSwiftStateDiff(ctx, "settings", ratchetDiff(settingsKeys, new Set(SETTINGS_KEY_OWNERS.keys()), SWIFT_STATE_EXCEPTIONS, "settings"), "SETTINGS_KEY_OWNERS", "settings.json key");
  reportSwiftStateDiff(ctx, "userDefaults", ratchetDiff(userDefaultsFiles(ctx), USER_DEFAULTS_FILE_BASELINE, SWIFT_STATE_EXCEPTIONS, "userDefaults"), "USER_DEFAULTS_FILE_BASELINE", "UserDefaults file", " (if the file was renamed, move its entry)");
}

// ---------------------------------------------------------------------------
// Self-tests: the parsers and patterns must keep matching what they claim to.
// ---------------------------------------------------------------------------

function checkPlatformCouplingFixtures(ctx) {
  const fail = (message) => ctx.addError(`Platform coupling guard self-test: ${message}`);

  const blocked = [
    'join(homedir(), "Library", "Application Support", "Picky")',
    "join(home, 'Library', 'LaunchAgents', label)",
    'execFile("/bin/launchctl", ["print"])',
    'await execFileAsync("/usr/bin/plutil", args)',
    'spawn("osascript", ["-e", script])',
    'execFile("open", [path])',
    'const brew = "/opt/homebrew/bin/node";',
    'if (process.platform === "darwin") {',
    "if (process.platform !== 'darwin') return;",
  ];
  const allowed = [
    "// Picky keeps data in ~/Library/Application Support/Picky on macOS.",
    'socket.on("open", () => announce());',
    'const label = "Application Support folder";',
    'if (process.platform === "win32") {',
    'execFile("git", ["status"])',
    'join(home, ".local", "share", "Picky")',
  ];
  for (const sample of blocked) if (agentdMacAssumptions(sample).length === 0) fail(`failed to block: ${sample}`);
  for (const sample of allowed) if (agentdMacAssumptions(sample).length > 0) fail(`incorrectly blocked: ${sample}`);
  if (!isAgentdPlatformAdapter("agentd/src/platform/app-support-dir.ts") || isAgentdPlatformAdapter("agentd/src/platformish.ts")) {
    fail("adapter allowlist matching drifted.");
  }

  const win32Branches = ['if (process.platform === "win32") {', "const grouped = process.platform !== 'win32';", 'if ("win32" === process.platform) return;',
    'if (platform === "win32") return [];', 'return (options.platform ?? process.platform) === "win32";', 'if (os.platform() === "win32") {',
    'switch (process.platform) { case "win32": return 1; }'];
  const notWin32Branches = ['if (process.platform === "linux") {', 'killProcessTree(pid, { platform: "win32" });'];
  for (const sample of win32Branches) if (win32BranchCount(sample) !== 1) fail(`failed to detect a win32 branch in: ${sample}`);
  for (const sample of notWin32Branches) if (win32BranchCount(sample) !== 0) fail(`incorrectly detected a win32 branch in: ${sample}`);
  const pinned = new Map([["agentd/src/old.ts", { branches: 1, reason: "x" }]]);
  if (!win32BranchProblem("agentd/src/new.ts", 1, pinned) || !win32BranchProblem("agentd/src/old.ts", 2, pinned) || !win32BranchProblem("agentd/src/old.ts", 0, pinned)) {
    fail("a new, an extra, or a stale win32 branch passed.");
  }
  if (win32BranchProblem("agentd/src/old.ts", 1, pinned) || win32BranchProblem("agentd/src/platform/spawn.ts", 3, pinned)) fail("an allowed win32 branch was blocked.");

  const protocolSample = [
    "export const PickyAppCapabilitySchema = z.enum([",
    '  "alpha",',
    '  // The app answers "commentOnly" requests.',
    '  "beta",',
    "]);",
  ].join("\n");
  if ([...(appCapabilities(protocolSample) ?? [])].sort().join(",") !== "alpha,beta") fail("capability extraction drifted.");
  if ([...appCompletionCommands(new Set(["completeFoo", "complete", "completedTask", "steer"]))].join(",") !== "completeFoo") {
    fail("completion command filter drifted.");
  }

  const diff = ratchetDiff(new Set(["kept", "added", "excepted"]), new Set(["kept", "gone"]), new Map([["k:excepted", "x"], ["k:stale", "y"], ["other:added", "z"]]), "k");
  if (diff.added.join(",") !== "added" || diff.removed.join(",") !== "gone" || diff.staleExceptions.join(",") !== "k:stale") {
    fail("ratchet comparison drifted.");
  }

  const swiftSample = [
    "enum CodingKeys: String, CodingKey { case beforeStruct }",
    "struct PickySettings: Codable, Equatable {",
    "    struct Nested { var label = \"enum CodingKeys: String, CodingKey { case fake }\" }",
    "    // enum CodingKeys: String, CodingKey { case commented }",
    "    enum CodingKeys: String, CodingKey {",
    "        case alpha",
    "        case beta, gamma",
    "        case delta = \"deltaRaw\"",
    "        // case notAKey",
    "    }",
    "    enum OtherKeys: String, CodingKey { case other }",
    "}",
  ].join("\n");
  const keys = pickySettingsCodingKeys(swiftSample, ctx.stripSwiftCommentsAndStrings);
  if ([...(keys ?? [])].sort().join(",") !== "alpha,beta,deltaRaw,gamma") fail("PickySettings CodingKeys extraction drifted.");

  const defaultsBlocked = ["let d = UserDefaults.standard", "init(defaults: UserDefaults = .standard)", "let d = PickyRuntimeEnvironment.userDefaults"];
  const defaultsAllowed = ["// UserDefaults is avoided here", 'let key = "UserDefaults"', "PickyUserDefaultsSessionSelectionStore.shared", "let userDefaults = store"];
  for (const sample of defaultsBlocked) if (!usesUserDefaults(sample, ctx.stripSwiftCommentsAndStrings)) fail(`failed to detect UserDefaults in: ${sample}`);
  for (const sample of defaultsAllowed) if (usesUserDefaults(sample, ctx.stripSwiftCommentsAndStrings)) fail(`incorrectly detected UserDefaults in: ${sample}`);

  const unusedSample = ctx.stripSwiftCommentsAndStrings([
    "let path = settings.logPath",
    "let keyPath = \\PickySettings.daemonPath",
    "let logPath = launcher.resolveLogPath()",
    "// settings.daemonPath used to be read here",
    'let label = "settings.logPath"',
    "settings.logPathOverride = nil",
  ].join("\n"));
  if (unusedSettingsKeyReadersIn(unusedSample, ["logPath", "daemonPath"]).join(",") !== "logPath,daemonPath") {
    fail("unused settings key reader detection drifted.");
  }
  for (const owner of SETTINGS_KEY_OWNERS.values()) {
    if (!SETTINGS_KEY_OWNER_KINDS.has(owner)) fail(`unknown settings owner "${owner}".`);
  }
}

function checkPlatformCoupling(ctx) {
  checkAgentdMacAssumptions(ctx);
  checkAgentdWin32Branches(ctx);
  checkAppAskBacks(ctx);
  checkSwiftPersistedState(ctx);
}

function printPlatformCoupling(ctx) {
  const protocolSource = ctx.read("agentd/src/protocol.ts");
  const commandTypes = ctx.zodUnionTypeLiterals(protocolSource, "CommandEnvelopeSchema", ctx.featureSliceSchemaSources()) ?? new Set();
  const sorted = (set) => [...(set ?? [])].sort();
  console.log(JSON.stringify({
    appCapabilities: sorted(appCapabilities(protocolSource)),
    appCompletionCommands: sorted(appCompletionCommands(commandTypes)),
    settingsKeys: sorted(pickySettingsCodingKeys(ctx.read(SETTINGS_FILE), ctx.stripSwiftCommentsAndStrings)),
    settingsKeysByOwner: Object.fromEntries([...SETTINGS_KEY_OWNER_KINDS.keys()].map((owner) => [
      owner,
      [...SETTINGS_KEY_OWNERS].filter(([, keyOwner]) => keyOwner === owner).map(([key]) => key),
    ])),
    userDefaultsFiles: sorted(userDefaultsFiles(ctx)),
  }, null, 2));
}

// SETTINGS_KEY_OWNERS and SWIFT_STATE_EXCEPTIONS are also read by scripts/extract-app-settings.mjs, which writes agentd's settings catalog.
module.exports = { checkPlatformCoupling, checkPlatformCouplingFixtures, printPlatformCoupling, SETTINGS_KEY_OWNERS, SWIFT_STATE_EXCEPTIONS };
