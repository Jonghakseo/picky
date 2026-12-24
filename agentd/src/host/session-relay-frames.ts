/** Pieces of the session relay that hold no state: what a frame is, the Host's own events, and why a held command gives up. */
import { randomUUID } from "node:crypto";
import { PROTOCOL_VERSION } from "../protocol-base.js";

export type Frame = Record<string, unknown>;

/** Why a command waits in the relay instead of going to its daemon. */
export type HoldKind = "primaryLinkDown" | "ownerLinkDown" | "childStarting";

/** What the client is told when a held command's wait runs out. */
export const HOLD_ERRORS: Record<HoldKind, { code: string; message: string }> = {
  primaryLinkDown: { code: "primaryUnavailable", message: "The primary daemon is not reachable." },
  ownerLinkDown: { code: "sessionOwnerUnavailable", message: "The daemon that owns this session is not reachable." },
  childStarting: { code: "sessionOwnerUnavailable", message: "The daemon for this session did not become ready in time." },
};

export const MAX_REMEMBERED_REQUESTS = 1_024;

/** Drops the oldest entry once a table of remembered requests grows past its bound. */
export function forgetOldest(table: Map<string, unknown> | Set<string>): void {
  if (table.size <= MAX_REMEMBERED_REQUESTS) return;
  const oldest = table.keys().next().value;
  if (oldest !== undefined) table.delete(oldest);
}

export function isRecord(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A frame the Host sends on its own account, in the envelope every event has. */
export function hostEvent(body: Frame): string {
  return JSON.stringify({ id: `event-${randomUUID()}`, protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), ...body });
}
