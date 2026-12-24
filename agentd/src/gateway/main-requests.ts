/**
 * The main conversation while Picky.app is closed (docs/host-background-mode.md U6, docs/remote-pwa-implementation.md 3.1).
 *
 * With the app connected, `main.send`, `main.abort`, `main.answer` and `main.new` go to its hub, which registers the remote
 * context (no cursor bubble, no speech) and sends the daemon command. With the app closed and the Host that started this
 * gateway linked, there is no desktop to keep quiet: the gateway sends the same daemon commands to the primary through the
 * Host itself, with the same screenless context the app builds (`PickyRemoteMainAgentAdapter.remoteContext`). This is the
 * U5 decision for `picky submit` with the app closed: go ahead without screen context. Dictation stays the app's.
 */
import { randomUUID } from "node:crypto";
import { REMOTE_CONTEXT_WARNING, remoteChannelWarning } from "../domain/remote-context.js";
import { PickyContextPacketSchema, type PickyContextPacket } from "../protocol.js";
import type { PickyReplyReference } from "../protocol-reply-reference.js";
import type { HubRequest } from "../remote/hub-protocol.js";
import { DaemonCommandError, type DaemonLink } from "./daemon-link.js";
import { HUB_REQUEST_TIMEOUT_MS, HubRequestError } from "./hub-link.js";

/** The code a request only the app can answer fails with while the app is closed (dictation). */
export const APP_CLOSED_CODE = "appClosed";

/** The context the app's remote adapter builds: the typed text, the messenger channel that sent it, and nothing from the screen. */
export function remoteMainContext(text: string, contextId: string | undefined, now: Date, channel?: string, replyTo?: PickyReplyReference): PickyContextPacket {
  return PickyContextPacketSchema.parse({
    id: contextId ?? `context-${randomUUID()}`,
    source: "text",
    capturedAt: now.toISOString(),
    transcript: text,
    ...(replyTo ? { replyTo } : {}),
    screenshots: [],
    warnings: channel ? [REMOTE_CONTEXT_WARNING, remoteChannelWarning(channel)] : [REMOTE_CONTEXT_WARNING],
  });
}

/** Runs one hub request on the primary through the Host link. Failures come back as `HubRequestError`, as from the hub. */
export async function mainRequestWithoutApp(host: Pick<DaemonLink, "send">, request: HubRequest, now = new Date()): Promise<unknown> {
  try {
    switch (request.type) {
      case "main.send": {
        const text = request.text.trim();
        if (!text) throw new HubRequestError("invalid", "The message is empty.");
        await host.send({ type: "routeTask", context: remoteMainContext(text, request.contextId, now, request.channel, request.replyTo) }, HUB_REQUEST_TIMEOUT_MS);
        return undefined;
      }
      case "main.abort":
        await host.send({ type: "abortMainAgent" }, HUB_REQUEST_TIMEOUT_MS);
        return undefined;
      case "main.answer":
        await host.send({ type: "answerMainExtensionUi", requestId: request.requestId, value: request.value }, HUB_REQUEST_TIMEOUT_MS);
        return undefined;
      case "main.new":
        await host.send({ type: "resetMainAgent" }, HUB_REQUEST_TIMEOUT_MS);
        return undefined;
      case "dictation.transcribe":
        throw new HubRequestError(APP_CLOSED_CODE, "Only Picky on the Mac can transcribe, and it is not open.");
      case "mac.presence":
        throw new HubRequestError("macOffline", "Picky on the Mac is not open.");
    }
  } catch (error) {
    if (error instanceof HubRequestError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof DaemonCommandError) {
      // The Host could not reach the primary: the same as the Mac being away.
      if (error.code === "primaryUnavailable") throw new HubRequestError("macOffline", message);
      throw new HubRequestError(error.code ?? "failed", message);
    }
    throw new HubRequestError(/timed out/i.test(message) ? "timeout" : /not connected/i.test(message) ? "macOffline" : "failed", message);
  }
}
