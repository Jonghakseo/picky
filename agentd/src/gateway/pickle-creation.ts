/**
 * What a phone's new Pickle is made of (docs/remote-pwa-implementation.md 2.7).
 *
 * The gateway names the Pickle and sends the Host the same command the Mac app sends for a manual Pickle
 * (`PickySessionViewModel.createEmptyPickleSession`): a neutral context that carries a folder and nothing the phone could
 * not have seen. Nothing here captures the Mac's screen, selection, or windows.
 */
import { createHash } from "node:crypto";
import { PickyContextPacketSchema, type PickyContextPacket } from "../protocol.js";

/** Any fixed UUID: it only keeps these ids apart from a name-based UUID someone else derives from the same strings. */
const SESSION_ID_NAMESPACE = "5d1f2c4e-8b7a-4e39-9c1d-3a6b0f7e2d85";

/**
 * The id of the Pickle a paired device's command creates: a name-based (version 5) UUID over the device id and the command id,
 * so the phone's retry of the same command (after a dropped socket, or after the gateway restarted) names the same Pickle and
 * needs no stored state to find it.
 */
export function derivePickleSessionId(deviceId: string, commandId: string): string {
  return `session-${nameBasedUuid(JSON.stringify([deviceId, commandId]))}`;
}

function nameBasedUuid(name: string): string {
  const digest = createHash("sha1")
    .update(Buffer.from(SESSION_ID_NAMESPACE.replaceAll("-", ""), "hex"))
    .update(name, "utf8")
    .digest();
  digest[6] = (digest[6]! & 0x0f) | 0x50;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** An empty folder is left out: the Host starts the Pickle in the user's default folder. */
export function trimmedPickleFolder(cwd: string): string | undefined {
  const trimmed = cwd.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function neutralPickleContext(sessionId: string, cwd: string | undefined, now: Date): PickyContextPacket {
  return PickyContextPacketSchema.parse({
    id: `context-${sessionId.replace(/^session-/, "")}`,
    source: "system",
    capturedAt: now.toISOString(),
    ...(cwd ? { cwd } : {}),
    screenshots: [],
    warnings: ["manualPickle=true"],
  });
}
