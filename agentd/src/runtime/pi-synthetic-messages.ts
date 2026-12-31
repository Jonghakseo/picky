import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { logAgentd } from "../local-log.js";
import { readModelMetadata as piReadModelMetadata } from "./pi-capabilities.js";
import { messageOf } from "./pi-sdk-runtime-helpers.js";

/** Puts one user and assistant exchange into the session's history without running a turn. */
export function appendSyntheticMessages(session: AgentSession, sessionId: string, messages: { user: string; assistant: string }): void {
  const modelMetadata = piReadModelMetadata(session);
  if (!modelMetadata?.api || !modelMetadata.provider || !modelMetadata.modelId) {
    logAgentd("pi inject bootstrap skipped", { sessionId: sessionId, reason: "model metadata missing" });
    return;
  }
  const { api, provider, modelId } = modelMetadata;

  const now = Date.now();
  const userMessage: UserMessage = {
    role: "user",
    content: messages.user,
    timestamp: now,
  };
  const assistantMessage: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: messages.assistant }],
    api,
    provider,
    model: modelId,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: now,
  };

  try {
    session.sessionManager.appendMessage(userMessage);
    session.sessionManager.appendMessage(assistantMessage);
    // Pi 0.87+ treats SessionManager as the canonical source for provider context; the
    // appendMessage calls above record raw history and refreshContext() rebuilds agent.state
    // from the session projection. Manually assigning session.state.messages would be ignored
    // for future provider requests on this version.
    session.refreshContext();
    logAgentd("pi inject bootstrap", {
      sessionId: sessionId,
      userChars: messages.user.length,
      assistantChars: messages.assistant.length,
      provider,
      model: modelId,
    });
  } catch (error) {
    logAgentd("pi inject bootstrap failed", { sessionId: sessionId, error: messageOf(error) });
    throw error;
  }
}
