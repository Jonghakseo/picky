/**
 * Log fields for every protocol command and event. The daemon logs metadata
 * only: ids, types, counts, and lengths, never message text. Moved out of
 * server.ts unchanged so the transport file keeps room under its size limit.
 */
import { runtimeControlCommandLogFields } from "./domain/runtime-control-log-fields.js";
import { pluginResourceEventLogFields } from "./features/package/log-fields.js";
import { connectorEventLogFields } from "./features/connectors/log-fields.js";
import { appControlCommandLogFields, appControlEventLogFields } from "./features/app-control/log-fields.js";
import { feedbackEventLogFields } from "./features/feedback/log-fields.js";
import { memoryEventLogFields } from "./features/memory/log-fields.js";
import { memoryDreamingEventLogFields } from "./features/memory-dreaming/log-fields.js";
import { meetingNotesEventLogFields } from "./features/meeting-notes/log-fields.js";
import { pickleTitlesEventLogFields } from "./features/pickle-titles/log-fields.js";
import { pickleInputRoutesEventLogFields } from "./features/pickle-input-routes/log-fields.js";
import { virtualMeetingCommandLogFields, virtualMeetingEventLogFields } from "./features/virtual-meeting/log-fields.js";
import type { EventEnvelope, parseCommand } from "./protocol.js";

// eslint-disable-next-line complexity, max-lines-per-function -- This exhaustive protocol projection intentionally mirrors every command variant without executing behavior.
export function commandLogFields(command: ReturnType<typeof parseCommand>): Record<string, string | number | undefined> {
  switch (command.type) {
    case "getAsyncControlContext": return { commandId: command.id, type: command.type, sessionId: command.sessionId };
    case "asyncTaskCommand": return { commandId: command.id, type: command.type, sessionId: command.command.sessionId, requestId: command.command.requestId };
    case "routeTask":
    case "createTask":
    case "createEmptyPickleSession":
    case "pinPickleSession":
      return { commandId: command.id, type: command.type, contextId: command.context.id, source: command.context.source, transcriptChars: command.context.transcript?.length, screenshots: command.context.screenshots.length };
    case "createPickleFromHandoff":
      return { commandId: command.id, type: command.type, contextId: command.context.id, source: command.context.source, titleChars: command.title.length, instructionChars: command.instructions.length, cwd: command.cwd };
    case "completePickleCreation":
      return { commandId: command.id, type: command.type, requestId: command.requestId, sessionId: command.createdSessionId, errorChars: command.errorMessage?.length };
    case "registerAppCapabilities": return { commandId: command.id, type: command.type, capabilities: command.capabilities.join(",") };
    case "listPickySettings": return { commandId: command.id, type: command.type, caller: command.caller };
    case "getCoreSettings": return { commandId: command.id, type: command.type };
    case "seedCoreSettings": case "updateCoreSettings": return { commandId: command.id, type: command.type, keys: Object.keys(command.value).sort().join(",") };
    case "getPickySettings":
      return { commandId: command.id, type: command.type, key: command.key, caller: command.caller };
    case "setPickySettings":
      return { commandId: command.id, type: command.type, key: command.key, toggle: command.toggle ? 1 : 0, displayId: command.displayId, caller: command.caller };
    case "completePickySettingsRequest":
      return { commandId: command.id, type: command.type, requestId: command.requestId, errorCode: command.errorCode, errorChars: command.errorMessage?.length };
    case "submitFeedback":
      return { commandId: command.id, type: command.type, category: command.category, diagnostics: command.diagnostics, messageChars: command.message.length, attachments: command.attachmentPaths?.length ?? 0, caller: command.caller };
    case "completeFeedbackSubmission":
      return { commandId: command.id, type: command.type, requestId: command.requestId, feedbackId: command.feedbackId, errorCode: command.errorCode, errorChars: command.errorMessage?.length };
    // Debug commands log shape only: the injected text itself never reaches the log.
    case "debugApp":
      return { commandId: command.id, type: command.type, action: command.action, textChars: command.text?.length };
    case "completeDebugApp":
      return { commandId: command.id, type: command.type, requestId: command.requestId, errorCode: command.errorCode, errorChars: command.errorMessage?.length };
    case "publishDebugTrace":
      return { commandId: command.id, type: command.type, records: command.records.length };
    // Device control logs shape only: typed text and element names never reach the log.
    case "runDeviceControl":
      return { commandId: command.id, type: command.type, steps: command.request.steps.length, callerContext: command.callerContext ? 1 : 0, caller: command.caller };
    case "getDeviceControlStatus":
      return { commandId: command.id, type: command.type };
    case "completeDeviceControl":
      return { commandId: command.id, type: command.type, requestId: command.requestId };
    case "askMainQuestion":
      return { commandId: command.id, type: command.type, requestId: command.request.id, questions: command.request.questions?.length };
    case "withdrawMainQuestion":
      return { commandId: command.id, type: command.type, requestId: command.requestId };
    case "readDebugTrace":
      return { commandId: command.id, type: command.type, afterSequence: command.afterSequence, limit: command.limit };
    case "whoami": case "validateCliCaller":
      return { commandId: command.id, type: command.type, sessionId: command.callerContext.sessionId };
    case "renamePickle": case "renameSession":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, titleChars: command.title.length };
    case "completePickleCompletion":
      return { commandId: command.id, type: command.type, requestId: command.requestId, errorChars: command.errorMessage?.length };
    case "completeInboxRequest":
      return { commandId: command.id, type: command.type, requestId: command.requestId, errorCode: command.errorCode };
    case "completeGithubRequest":
      return { commandId: command.id, type: command.type, requestId: command.requestId, errorCode: command.errorCode };
    case "completeVaultRequest":
      // Never the result: it holds a response body, which an API may have filled with anything.
      return { commandId: command.id, type: command.type, requestId: command.requestId, errorCode: command.errorCode };
    case "recordSystemNote":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, textChars: command.text.length };
    case "completePickleIdleRelease":
      return { commandId: command.id, type: command.type, requestId: command.requestId, approved: command.approved ? 1 : 0 };
    case "submitMainFromExternal":
      return { commandId: command.id, type: command.type, textChars: command.text.length, captureContext: command.captureContext ? 1 : 0, cwd: command.cwd };
    case "createPickleFromExternal":
      return { commandId: command.id, type: command.type, titleChars: command.title.length, instructionChars: command.instructions.length, empty: command.empty ? 1 : 0, captureContext: command.captureContext ? 1 : 0, cwd: command.cwd };
    case "createPickleFromMain":
      return { commandId: command.id, type: command.type, titleChars: command.title.length, instructionChars: command.instructions.length, cwd: command.cwd, caller: command.caller };
    case "controlPushToTalkFromExternal": case "completePushToTalkControlRequest": case "runAppControl": case "completeAppControl": return appControlCommandLogFields(command);
    case "completeExternalEntryRequest":
      return { commandId: command.id, type: command.type, requestId: command.requestId, hasContext: command.context ? 1 : 0, errorChars: command.errorMessage?.length };
    case "manageDockGroups":
      return { commandId: command.id, type: command.type, action: command.groupAction, groupId: command.groupId, sessions: command.sessionIds?.length, caller: command.caller };
    case "notifyMainOfPickleCompletion":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, completionId: command.completionId, promptChars: command.prompt.length, cwd: command.cwd };
    case "followUp":
    case "steer":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, textChars: command.text.length, contextId: command.context?.id, screenshots: command.context?.screenshots.length };
    case "setNotifyMainOnCompletion": case "setNotifyMacOSOnCompletion": case "setMuteCompletionUnread":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, enabled: command.enabled ? 1 : 0 };
    case "lendSessionLease": case "returnSessionLease": case "adoptSessionArchive":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId };
    case "listLentSessionLeases":
      return { commandId: command.id, type: command.type };
    case "commitRuntimeRelease":
      // The release token and instance ids are credentials of one approval; they stay out of the log.
      return { commandId: command.id, type: command.type, sessionId: command.sessionId };
    case "setSessionArchived":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, archived: command.archived ? 1 : 0 };
    case "setGlobalModelScope":
      return { commandId: command.id, type: command.type, mode: command.mode, patterns: command.patterns?.length, expectedRevision: command.expectedRevision };
    case "deleteSession": case "deletePickle": case "getPickle": case "awaitPickleSessionTerminal":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, caller: command.caller };
    case "controlPickle":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, action: command.pickleAction, textChars: command.text?.length, caller: command.caller };
    case "setPickleArchived":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, archived: command.archived ? 1 : 0, caller: command.caller };
    case "setPickleNotifications":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, notifyMain: command.notifyMainOnCompletion === undefined ? undefined : command.notifyMainOnCompletion ? 1 : 0, notifyMacOS: command.notifyMacOSOnCompletion === undefined ? undefined : command.notifyMacOSOnCompletion ? 1 : 0, caller: command.caller };
    case "cycleSessionThinkingLevel": case "listSessionRuntimeOptions": case "setSessionModel": case "setSessionThinkingLevel": case "setSessionFastMode": case "cycleSessionModel":
      return runtimeControlCommandLogFields(command);
    case "clearQueue":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, kind: command.kind };
    case "removeQueuedInput": case "sendQueuedFollowUpNow":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, itemId: command.itemId };
    case "editQueuedFollowUp":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, itemId: command.itemId, textChars: command.text.length };
    case "scheduleMessage":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, textChars: command.text.length, delayMs: command.delayMs };
    case "cancelScheduledMessage": case "sendScheduledMessageNow":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, scheduledId: command.scheduledId };
    case "editScheduledMessage":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, scheduledId: command.scheduledId, textChars: command.text.length };
    case "syncTerminalSession":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, baselinePiMessageId: command.baselinePiMessageId };
    case "setTerminalSessionTailEnabled":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, enabled: command.enabled ? 1 : 0 };
    case "abort":
    case "getSessionProjectionSnapshot":
    case "listSlashCommands":
    case "getAutocompleteCapabilities":
    case "listRewindTargets":
    case "undoRewind":
    case "getToolHistoryDetail":
    case "duplicatePickleSession":
    case "markSessionRead":
    case "warmSession":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId };
    case "recoverWorkingDirectory":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, relocate: command.cwd ? 1 : 0 };
    case "autocompleteQuery":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, generation: command.generation, lines: command.lines.length, draftRevision: command.draftRevision };
    case "autocompleteApply":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, generation: command.generation, lines: command.lines.length, draftRevision: command.draftRevision, itemChars: command.item.value.length };
    case "rewindSession":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, entryId: command.entryId };
    case "answerExtensionUi":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, requestId: command.requestId };
    case "answerMainExtensionUi":
      return { commandId: command.id, type: command.type, requestId: command.requestId };
    case "getPiOAuthStatus":
      return { commandId: command.id, type: command.type, providerId: command.providerId };
    case "signInPiOAuth": case "signOutPiOAuth": case "switchPiOAuthAccount": case "renamePiOAuthAccount":
      return { commandId: command.id, type: command.type, providerId: command.providerId, account: command.accountId === undefined ? 0 : 1 };
    case "answerPiOAuthPrompt":
      return { commandId: command.id, type: command.type, requestId: command.requestId, promptId: command.promptId, cancelled: command.cancelled ? 1 : 0, valueChars: command.value?.length };
    case "cancelPiOAuth":
      return { commandId: command.id, type: command.type, requestId: command.requestId };
    case "installPackage": case "setupPackage":
    case "removePackage":
    case "updatePackage":
      return { commandId: command.id, type: command.type, sourceChars: command.source.length };
    case "checkPackageUpdates": return { commandId: command.id, type: command.type };
    case "listMcpServers": return { commandId: command.id, type: command.type };
    case "addMcpServer": return { commandId: command.id, type: command.type, name: command.name, pickyScope: command.pickyScope, configChars: command.configJson.length };
    case "updateMcpServer":
      return { commandId: command.id, type: command.type, name: command.name, enabled: command.enabled === undefined ? undefined : (command.enabled ? 1 : 0), pickyScope: command.pickyScope, configChars: command.configJson?.length };
    case "applyMcpServerProposal":
      return { commandId: command.id, type: command.type, proposalId: command.proposalId, pickyScope: command.pickyScope, secretCount: Object.keys(command.secrets).length };
    case "dismissMcpServerProposal": return { commandId: command.id, type: command.type, proposalId: command.proposalId };
    case "removeMcpServer": case "signInMcpServer": case "cancelMcpServerSignIn": case "signOutMcpServer":
      return { commandId: command.id, type: command.type, name: command.name };
    case "removeCronJob": return { commandId: command.id, type: command.type, cronJobId: command.cronJobId };
    case "inspectPackageConflicts": return { commandId: command.id, type: command.type, sources: command.sources.length };
    case "listPluginResources": return { commandId: command.id, type: command.type, hasFolder: command.cwd ? 1 : 0 };
    case "setPluginResourceEnabled":
      return { commandId: command.id, type: command.type, kind: command.resourceKind, enabled: command.enabled ? 1 : 0, idChars: command.resourceId.length };
    case "setDefaultCwd":
      return { commandId: command.id, type: command.type, cwdChars: command.defaultCwd.length };
    case "setMainAgentModel":
      return { commandId: command.id, type: command.type, modelPatternChars: command.mainAgentModelPattern.length };
    case "setDisabledBuiltinTools":
      return { commandId: command.id, type: command.type, count: command.disabledBuiltinTools.length };
    case "setMainAgentTTSEnabled":
      return { commandId: command.id, type: command.type, enabled: command.enabled ? 1 : 0 };
    case "getUsageLimits":
      return { commandId: command.id, type: command.type, force: command.force ? 1 : 0 };
    case "getSubagents": case "deleteSubagentRole": case "restoreSubagentRole":
      return { commandId: command.id, type: command.type, role: command.type === "getSubagents" ? undefined : command.name };
    case "setSubagentsEnabled":
      return { commandId: command.id, type: command.type, enabled: command.enabled ? 1 : 0 };
    case "saveSubagentRole":
      return { commandId: command.id, type: command.type, role: command.name, renamed: command.originalName && command.originalName !== command.name ? 1 : 0, tier: command.tier, promptChars: command.prompt.length };
    case "runScheduledJob":
      return { commandId: command.id, type: command.type, job: command.jobId, promptChars: command.prompt.length, timeoutMs: command.timeoutMs, model: command.model };
    case "generatePickleTitle":
      return { commandId: command.id, type: command.type, messageChars: command.message.length };
    case "classifyPickleInput":
      return { commandId: command.id, type: command.type, messageChars: command.message.length, activityChars: command.activity.length };
    case "summarizeMeetingTranscript":
      return { commandId: command.id, type: command.type, meetingId: command.meetingId, transcriptChars: command.transcript.length, attendees: command.attendees.length, keptActions: command.keptActions.length };
    case "replyVirtualMeeting": case "cancelVirtualMeetingReply": return virtualMeetingCommandLogFields(command);
    case "listMeetingCalendarEvents":
      return { commandId: command.id, type: command.type, from: command.from, to: command.to };
    case "composeMeetingBriefing":
      return { commandId: command.id, type: command.type, meetingId: command.meetingId, attendees: command.attendees.length, pastMeetings: command.pastMeetings.length, materials: command.materials?.length };
    case "readMeetingMaterial":
      return { commandId: command.id, type: command.type, meetingId: command.meetingId, urlChars: command.url.length };
    case "findMeetingActionCandidates":
      return { commandId: command.id, type: command.type, meetingId: command.meetingId, recentChars: command.recent.length, known: command.known.length };
    case "listConnectors": return { commandId: command.id, type: command.type };
    case "connectConnector":
      return { commandId: command.id, type: command.type, connectorId: command.connectorId, services: command.googleServices?.join(",") };
    case "cancelConnectorSignIn": case "disconnectConnector":
      return { commandId: command.id, type: command.type, connectorId: command.connectorId };
    // The client file holds a client secret; log only that one arrived.
    case "setGmailClient": return { commandId: command.id, type: command.type, chars: command.clientJson.length };
    case "updateConnectorSettings":
      return { commandId: command.id, type: command.type, connectorId: command.connectorId, confirmGmail: command.confirmGmail ? 1 : 0 };
    case "getConnectorAccess":
      return { commandId: command.id, type: command.type, connectorId: command.connectorId, withToken: command.withToken ? 1 : 0, forceRefresh: command.forceRefresh ? 1 : 0 };
    // The key is the worker's proof and the arguments can hold a request body; log neither.
    case "runTaskVaultTool":
      return { commandId: command.id, type: command.type, taskId: command.taskId, tool: command.tool };
    // The key is the worker's proof and the arguments hold what the user is told; log neither.
    case "runTaskInboxTool":
      return { commandId: command.id, type: command.type, taskId: command.taskId, tool: command.tool };
    // Memory text is private; log only its shape.
    case "listMemories":
      return { commandId: command.id, type: command.type };
    case "saveMemory":
      return { commandId: command.id, type: command.type, scope: command.memoryDraft.scope, tier: command.memoryDraft.tier, replacing: command.memoryId ? 1 : 0, titleChars: command.memoryDraft.title.length, contentChars: command.memoryDraft.content.length };
    case "deleteMemory":
      return { commandId: command.id, type: command.type };
    case "getMemoryDreaming": case "runMemoryDreaming": case "cancelMemoryDreaming":
      return { commandId: command.id, type: command.type };
    case "setMemoryDreamingEnabled":
      return { commandId: command.id, type: command.type, enabled: command.enabled ? 1 : 0 };
    case "applyMemoryDreamingProposal":
      return { commandId: command.id, type: command.type, proposalId: command.proposalId, changes: command.changeIds.length };
    case "discardMemoryDreamingProposal":
      return { commandId: command.id, type: command.type, proposalId: command.proposalId };
    case "setMemoryLocks":
      return { commandId: command.id, type: command.type, move: command.locks.move ? 1 : 0, edit: command.locks.edit ? 1 : 0, delete: command.locks.delete ? 1 : 0 };
    // A rule is the user's own words; log only its length.
    case "addMemoryDreamingRule": case "updateMemoryDreamingRule":
      return { commandId: command.id, type: command.type, textChars: command.text.length };
    case "removeMemoryDreamingRule":
      return { commandId: command.id, type: command.type };
    case "undoMemoryDreaming":
      return { commandId: command.id, type: command.type, backupId: command.backupId };
    case "controlMainTask":
      return { commandId: command.id, type: command.type, taskId: command.taskId, action: command.action };
    case "resolveMainDelegation":
      return { commandId: command.id, type: command.type, decisionId: command.decisionId, choice: command.choice };
    case "setMainTaskModelPresets":
      return { commandId: command.id, type: command.type, tiers: Object.keys(command.taskModelPresets).length };
    case "getMainTaskModelPresets":
      return { commandId: command.id, type: command.type };
    // Alarm messages are the user's words; log only ids and times.
    case "addAlarm":
      return { commandId: command.id, type: command.type, fireAt: command.fireAt, messageChars: command.message.length, labeled: command.label ? 1 : 0 };
    case "listAlarms":
      return { commandId: command.id, type: command.type };
    case "removeAlarm":
      return { commandId: command.id, type: command.type, alarmId: command.alarmId };
    case "snoozeAlarm":
      return { commandId: command.id, type: command.type, alarmId: command.alarmId, minutes: command.minutes };
    case "getHubStatistics":
    case "resetHubStatistics":
    case "configureHubStatistics":
      return { commandId: command.id, type: command.type, classificationEnabled: command.type === "configureHubStatistics" ? (command.classificationEnabled ? 1 : 0) : undefined };
    case "listPickles":
    case "listOwnedSessions":
    case "listDockGroups":
    case "listMainMessages":
    case "listMainAgentModels":
    case "getMainAgentStatus":
    case "resetMainAgent":
    case "abortMainAgent":
    case "reloadPlugins":
    case "reloadPiAuthentication":
      return { commandId: command.id, type: command.type };
    case "setMainAgentThinkingLevel":
      return { commandId: command.id, type: command.type, mainAgentThinkingLevel: command.mainAgentThinkingLevel };
    case "setMainAgentFastMode":
      return { commandId: command.id, type: command.type, enabled: command.enabled ? 1 : 0 };
    // The name is user-chosen text, so the log carries its size only.
    case "setMainAgentDisplayName":
      return { commandId: command.id, type: command.type, nameChars: command.mainAgentDisplayName.length };
  }
}

/** The primary's answers to a model request another process made: meeting notes and virtual meeting replies for the Host, a Pickle's name for its daemon, a scheduled job's report for the Cron daemon's runner. */
function primaryModelAnswerLogFields(event: Extract<EventEnvelope, { type: "meetingSummaryResult" | "meetingCalendarEventsResult" | "meetingBriefingResult" | "meetingMaterialResult" | "meetingCandidatesResult" | "pickleTitleResult" | "pickleInputRouteResult" | "scheduledJobResult" | "virtualMeetingReplySentence" | "virtualMeetingReplyResult" }>): Record<string, string | number | undefined> {
  if (event.type === "virtualMeetingReplySentence" || event.type === "virtualMeetingReplyResult") return virtualMeetingEventLogFields(event);
  // The report is the worker's account of the user's work, so only sizes are logged.
  if (event.type === "scheduledJobResult") return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, unavailable: event.unavailable ? 1 : undefined, taskId: event.taskId, status: event.status, reason: event.reason, summaryChars: event.summary?.length, errorChars: event.error?.length };
  if (event.type === "pickleInputRouteResult") return pickleInputRoutesEventLogFields(event);
  return event.type === "pickleTitleResult" ? pickleTitlesEventLogFields(event) : meetingNotesEventLogFields(event);
}

/** What a daemon asks the Host for: a Pickle created in a child, a completion routed, an idle release decided. */
function hostRequestEventLogFields(event: Extract<EventEnvelope, { type: "pickleCreationRequested" | "pickleCompletionRequested" | "pickleIdleReleaseRequested" | "inboxRequested" | "githubRequested" | "vaultRequested" }>): Record<string, string | number | undefined> {
  switch (event.type) {
    case "pickleCreationRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, contextId: event.context.id, titleChars: event.title?.length ?? 0, instructionChars: event.instructions?.length ?? 0, empty: event.empty === true ? 1 : 0, cwd: event.cwd };
    case "pickleCompletionRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, sessionId: event.sessionId, completionId: event.completionId, promptChars: event.prompt.length, cwd: event.cwd };
    case "pickleIdleReleaseRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, sessionId: event.sessionId, quietMs: event.quietMs, viewedOnly: event.viewedOnly ? 1 : 0, cronDelegate: event.cronSessionDelegate ? 1 : 0 };
    case "inboxRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, sessionId: event.sessionId, operation: event.operation.op };
    case "githubRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, sessionId: event.sessionId, operation: event.operation.op, number: event.operation.number };
    case "vaultRequested":
      // The operation's name only: the address, headers, and body are the agent's and may hold anything.
      return { eventId: event.id, type: event.type, requestId: event.requestId, sessionId: event.sessionId, operation: event.operation.op };
  }
}

// eslint-disable-next-line complexity -- This exhaustive protocol projection intentionally mirrors every event variant without executing behavior.
export function eventLogFields(event: EventEnvelope): Record<string, string | number | undefined> {
  switch (event.type) {
    case "asyncControlContext": return { eventId: event.id, type: event.type, requestId: event.requestId, sessionId: event.sessionId };
    case "asyncTaskCommandResult": return { eventId: event.id, type: event.type, requestId: event.result.requestId, sessionId: event.result.sessionId };
    case "hello": case "coreSettingsSnapshot": case "lentSessionLeases": case "mcpServersChanged": case "mcpServerProposalsChanged": return { eventId: event.id, type: event.type };
    case "quickReply": return { eventId: event.id, type: event.type, contextId: event.contextId, textChars: event.text.length, originSource: event.originSource, replyKind: event.replyKind, sessionId: event.sessionId };
    case "mainTurnSettled": return { eventId: event.id, type: event.type, contextId: event.contextId };
    case "mainNarrationChunk": return { eventId: event.id, type: event.type, contextId: event.contextId, textChars: event.text.length, originSource: event.originSource, replyKind: event.replyKind, sessionId: event.sessionId };
    case "mainVisualNarrationSegmentPrepared":
      return { eventId: event.id, type: event.type, contextId: event.identity.contextId, turnToken: event.identity.turnToken, ordinal: event.identity.ordinal, visualKind: event.visual.kind };
    case "mainVisualNarrationSegmentSentence":
      return { eventId: event.id, type: event.type, contextId: event.identity.contextId, turnToken: event.identity.turnToken, ordinal: event.identity.ordinal, sentenceIndex: event.index, textChars: event.text.length };
    case "mainVisualNarrationSegmentCommitted":
      return { eventId: event.id, type: event.type, contextId: event.identity.contextId, turnToken: event.identity.turnToken, ordinal: event.identity.ordinal, sentenceCount: event.sentenceCount, textChars: event.text?.length ?? 0 };
    case "mainMessagesSnapshot": return { eventId: event.id, type: event.type, messages: event.messages.length };
    case "mainAgentStatus": return { eventId: event.id, type: event.type, commandId: event.commandId, working: event.working ? 1 : 0, question: event.pendingQuestion ? 1 : 0, tasks: event.tasks.length, decisions: event.decisions.length };
    case "mainMessageAppended":
      return { eventId: event.id, type: event.type, role: event.message.role, textChars: event.message.text.length };
    case "mainAgentModelsSnapshot": return { eventId: event.id, type: event.type, models: event.models.length };
    case "sessionRuntimeOptionsSnapshot": return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, models: event.models.length, thinkingLevels: event.thinkingLevels.length };
    case "mainActivityUpdated":
      return { eventId: event.id, type: event.type, kind: event.activity?.kind, tool: event.activity?.toolName, status: event.activity?.status };
    case "mainQuestionAnswered":
      return { eventId: event.id, type: event.type, commandId: event.commandId, requestId: event.requestId };
    case "mainExtensionUiCancelled": case "deviceControlCancelled":
      return { eventId: event.id, type: event.type, requestId: event.requestId };
    case "piOAuthStatus":
      return { eventId: event.id, type: event.type, requestId: event.requestId, providerId: event.providerId, configured: event.configured ? 1 : 0 };
    case "piOAuthUrlRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, providerId: event.providerId, hasUserCode: event.userCode ? 1 : 0 };
    case "piOAuthPromptRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, providerId: event.providerId, promptId: event.promptId, promptType: event.promptType, options: event.options?.length };
    case "piAuthenticationReloaded":
      return { eventId: event.id, type: event.type, requestId: event.requestId, reloadedHandles: event.reloadedHandleCount };
    case "mainAgentSessionInfoUpdated":
      return { eventId: event.id, type: event.type, hasSessionFile: event.sessionFilePath ? 1 : 0, hasCwd: event.cwd ? 1 : 0 };
    case "pickleSessionsSnapshot": return { eventId: event.id, type: event.type, commandId: event.commandId, sessions: event.sessions.length };
    case "pickleSessionUpdated": return { eventId: event.id, type: event.type, commandId: event.commandId, sessionId: event.session.id, status: event.session.status };
    case "sessionProjectionTransaction": case "sessionProjectionSnapshot":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, revision: event.revision };
    case "sessionProjectionBootstrapComplete": return { eventId: event.id, type: event.type, epoch: event.epoch, bootstrapId: event.bootstrapId, sessionCount: event.sessionIds.length };
    case "sessionResourcesReloaded": case "deviceControlTurnEnded":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId };
    case "pluginsReloaded":
      return { eventId: event.id, type: event.type, requestId: event.requestId, pickyReloaded: event.pickyReloaded ? 1 : 0, pickleReloadedCount: event.pickleReloadedCount, pickleAbortedCount: event.pickleAbortedCount, pickleDeferredCount: event.pickleDeferredCount, failedCount: event.failedCount ?? 0 };
    case "hubStatisticsResult":
      return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, records: event.snapshot?.records.length, samples: event.snapshot?.usageSamples.length, errorChars: event.errorMessage?.length };
    case "subagentsResult": return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, enabled: event.state ? (event.state.enabled ? 1 : 0) : undefined, roles: event.state?.roles.length, errorCode: event.errorCode };
    case "usageLimitsResult": return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, providers: event.snapshot?.providers.length, errorChars: event.errorMessage?.length ?? undefined };
    case "meetingSummaryResult": case "meetingCalendarEventsResult": case "meetingBriefingResult": case "meetingMaterialResult": case "meetingCandidatesResult": case "pickleTitleResult": case "pickleInputRouteResult": case "scheduledJobResult": case "virtualMeetingReplySentence": case "virtualMeetingReplyResult": return primaryModelAnswerLogFields(event);
    case "mainTasksUpdated": return { eventId: event.id, type: event.type, tasks: event.tasks.length, decisions: event.decisions.length };
    case "mainTaskModelPresets": return { eventId: event.id, type: event.type, commandId: event.commandId, automatic: event.automatic ? 1 : 0 };
    case "alarmsUpdated": case "alarmCommandResult": return { eventId: event.id, type: event.type, commandId: event.type === "alarmCommandResult" ? event.commandId : undefined, alarms: event.alarms.length };
    case "mcpServerList": return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, servers: event.servers.length, configErrors: event.configErrors.length };
    case "cronJobCommandResult": return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, errorCode: event.errorCode };
    case "mcpServerOperationCompleted":
      return { eventId: event.id, type: event.type, requestId: event.requestId, operation: event.operation, name: event.name, ok: event.ok ? 1 : 0, errorCode: event.errorCode };
    case "packageUpdatesAvailable": return { eventId: event.id, type: event.type, commandId: event.commandId, sources: event.sources.length };
    case "packageConflicts": return { eventId: event.id, type: event.type, commandId: event.commandId, conflicts: event.conflicts.length, failed: event.failed ? 1 : 0 };
    case "packageOperationProgress":
      return { eventId: event.id, type: event.type, requestId: event.requestId, operation: event.operation, sourceChars: event.source.length, messageChars: event.message.length };
    case "packageOperationCompleted":
      return { eventId: event.id, type: event.type, requestId: event.requestId, operation: event.operation, sourceChars: event.source.length, ok: event.ok ? 1 : 0, errorChars: event.errorMessage?.length };
    case "pluginResourceList": case "pluginResourceOperationCompleted": return pluginResourceEventLogFields(event);
    case "memoryList": case "memoryOperationCompleted": return memoryEventLogFields(event);
    case "connectorList": case "connectorAuthUrlRequested": case "connectorOperationCompleted": case "connectorsChanged": case "connectorAccess": return connectorEventLogFields(event);
    case "taskInboxToolResult":
    case "taskVaultToolResult": return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, textChars: event.text?.length, errorChars: event.errorMessage?.length };
    case "memoryDreamingState": return memoryDreamingEventLogFields(event);
    case "toolHistoryDetailResult": return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, status: event.status, textChars: event.text?.length };
    case "mainExtensionUiRequested": case "extensionUiRequest":
      return { eventId: event.id, type: event.type, sessionId: event.request.sessionId, requestId: event.request.id, method: event.request.method };
    case "pointerOverlayRequested":
      return { eventId: event.id, type: event.type, requestId: event.request.id, screenId: event.request.screenId };
    case "annotationOverlayRequested":
      return { eventId: event.id, type: event.type, requestId: event.request.id, screenId: event.request.screenId, mode: event.request.mode, annotations: event.request.annotations.length };
    case "pickleCreationRequested": case "pickleCompletionRequested": case "pickleIdleReleaseRequested": case "inboxRequested": case "githubRequested": case "vaultRequested": return hostRequestEventLogFields(event);
    case "pickleCompletionNotice": return { eventId: event.id, type: event.type, sessionId: event.sessionId, completionId: event.completionId };
    case "externalEntryRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, kind: event.kind, textChars: event.text?.length, titleChars: event.title?.length, instructionChars: event.instructions?.length, cwd: event.cwd };
    case "externalEntryAck":
      return { eventId: event.id, type: event.type, commandId: event.commandId, kind: event.kind, sessionId: event.sessionId, contextId: event.contextId, errorChars: event.errorMessage?.length };
    case "externalEntryAccepted":
      return { eventId: event.id, type: event.type, commandId: event.commandId, kind: event.kind, sessionId: event.sessionId, contextId: event.contextId };
    case "dockGroupsSnapshot":
      return { eventId: event.id, type: event.type, groups: event.groups.length };
    case "pickySettingsRequested": return { eventId: event.id, type: event.type, requestId: event.requestId, action: event.action, key: event.key, caller: event.caller };
    case "debugAppRequested": return { eventId: event.id, type: event.type, requestId: event.requestId, commandId: event.commandId, action: event.action, textChars: event.text?.length };
    case "deviceControlRequested": return { eventId: event.id, type: event.type, requestId: event.requestId, steps: event.request.steps.length, origin: event.request.caller.origin, surface: event.request.caller.surface };
    case "deviceControlResult": return { eventId: event.id, type: event.type, commandId: event.commandId, status: event.result.status, steps: event.result.steps.length };
    case "deviceControlStatus": return { eventId: event.id, type: event.type, commandId: event.commandId, appConnected: event.appConnected ? 1 : 0 };
    case "debugAppResult": return { eventId: event.id, type: event.type, commandId: event.commandId, requestId: event.requestId, resultKeys: Object.keys(event.result).length };
    case "debugTrace": return { eventId: event.id, type: event.type, commandId: event.commandId, instanceId: event.instanceId, records: event.records.length, nextSequence: event.nextSequence, truncated: event.truncated ? 1 : 0 };
    case "feedbackSubmissionRequested": case "feedbackSubmissionAck": return feedbackEventLogFields(event);
    case "pushToTalkControlRequested": case "pushToTalkControlAck": case "appControlRequested": case "appControlResult": return appControlEventLogFields(event);
    case "slashCommandsSnapshot":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, commands: event.commands.length };
    case "autocompleteCapabilitiesSnapshot":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, generation: event.generation, triggers: event.triggerCharacters.length };
    case "autocompleteSuggestionsSnapshot":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, generation: event.generation, draftRevision: event.draftRevision, suggestions: event.items.length };
    case "autocompleteCompletionApplied":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, generation: event.generation, draftRevision: event.draftRevision, lines: event.lines.length };
    case "rewindTargetsSnapshot": return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, targets: event.targets.length };
    case "sessionRewound":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, editorTextChars: event.editorText?.length, removedIds: event.removedIds.length, removedMessages: event.removedMessageCount, undoAvailable: event.undoAvailable ? 1 : 0 };
    case "sessionRewindUndone": return { eventId: event.id, type: event.type, sessionId: event.sessionId, restoredIds: event.restoredIds.length };
    case "sessionReplyWritingUpdated":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, writing: event.writing ? 1 : 0 };
    case "sessionToolCallPreparingUpdated":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, preparing: event.preparing ? 1 : 0 };
    case "sessionAutoRetryUpdated":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, attempt: event.retry?.attempt, maxAttempts: event.retry?.maxAttempts, errorCode: event.retry?.errorCode, errorChars: event.retry?.errorMessage.length };
    case "terminalSessionSyncOutcome":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, baselineFound: event.baselineFound ? 1 : 0, importedMessageCount: event.importedMessageCount };
    case "error": return { eventId: event.id, type: event.type, commandId: event.commandId, code: event.code };
    case "cliIdentity": return { eventId: event.id, type: event.type, commandId: event.commandId, kind: event.identity.kind };
    case "pickySettingsAck": case "ack": case "commandFanout": return { eventId: event.id, type: event.type, commandId: event.commandId, daemonCount: event.type === "commandFanout" ? event.daemonCount : undefined };
  }
}
