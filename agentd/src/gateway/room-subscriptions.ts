/**
 * What a phone is sent of the Pickle rooms it opens, with as little as possible over a slow tunnel.
 *
 * Three ways, cheapest first:
 * - `session.resumed`: the phone holds the room in a lineage the gateway still has frames for (`room-backlog.ts`), so it
 *   gets those frames as one compacted transaction.
 * - `session.snapshot` with `kept`: the phone said what it holds (`room.open.known`, `remote/room-digest.ts`), so the
 *   snapshot leaves out the messages and collections it holds as they are. Phones that had the room open when the gateway
 *   replaced it (a Pickle's daemon restarted, a refresh) hold what the gateway held, so they get the same against that.
 * - a whole snapshot.
 *
 * Every snapshot the gateway takes from the Host starts a new lineage, and every snapshot it sends names it (`base`).
 */
import type { PickySessionProjectionMutation } from "../protocol.js";
import { materializeSessionProjection, sectionValue } from "../domain/session-projection-reducer.js";
import { knownOf, snapshotAgainst, type RoomKnown } from "../remote/room-digest.js";
import type { RemoteServerMessage } from "../remote/protocol.js";
import type { ClientHandle } from "./core.js";
import type { DaemonPool, SessionProjectionEntry } from "./daemon-pool.js";
import { REMOTE_OMITTED_FIELDS, remoteSnapshotProjection, remoteTools, remoteTransactionMutations } from "./remote-projection.js";
import { RoomBacklog, type RoomCursor } from "./room-backlog.js";

export interface RoomSubscriptionDependencies {
  daemons: Pick<DaemonPool, "entry" | "projection" | "autoRetry" | "refreshSnapshot">;
  clients: () => Iterable<ClientHandle>;
  roomsReachable: () => boolean;
}

export interface RoomOpening {
  /** `room.resync`: the phone lost track, so it gets a whole snapshot whatever it says it holds. */
  resync?: boolean;
  have?: RoomCursor;
  known?: RoomKnown;
}

/** What a phone waiting for a refresh asked for: a snapshot against what it holds, or a whole one. */
type Asked = RoomKnown | "whole";

export class RoomSubscriptions {
  private readonly backlog = new RoomBacklog();
  /** Phones whose opening waits for a refresh from the Host, and what each asked for. */
  private readonly waiting = new WeakMap<ClientHandle, Map<string, Asked>>();

  constructor(private readonly dependencies: RoomSubscriptionDependencies) {}

  /**
   * A phone opened the room (the caller already subscribed it). A snapshot the gateway holds is sent as it is, but the
   * owner is asked first when it was partial, so the phone never renders a section the daemon merely omitted as if it
   * were empty; a snapshot cut to fit a frame stays partial however often it is asked for, so that is asked once per
   * epoch, and not at all for an epoch cut the way an answer already was (`refreshed` in `daemon-pool.ts`).
   */
  async open(client: ClientHandle, sessionId: string, opening: RoomOpening = {}): Promise<void> {
    const entry = this.dependencies.daemons.entry(sessionId);
    if (entry && opening.have && !opening.resync && this.resume(client, sessionId, entry, opening.have)) return;
    const asked: Asked = (!opening.resync && opening.known) || "whole";
    if (entry && (entry.complete || entry.refreshed) && !opening.resync) {
      this.sendSnapshot(client, sessionId, asked);
      return;
    }
    // A successful refresh comes back through `reset`, which answers this phone with what it asked for.
    this.wait(client, sessionId, asked);
    const refreshed = await this.dependencies.daemons.refreshSnapshot(sessionId).then(() => true, () => false);
    const unanswered = this.take(client, sessionId);
    // A phone that closed the room while the Host answered gets nothing.
    if ((!refreshed || unanswered) && client.openRooms.has(sessionId)) this.sendSnapshot(client, sessionId, unanswered ?? asked);
  }

  /** `known`: what the phone holds, or "whole" for everything. */
  sendSnapshot(client: ClientHandle, sessionId: string, known: Asked = "whole"): void {
    const entry = this.dependencies.daemons.entry(sessionId);
    const session = this.dependencies.daemons.projection(sessionId);
    if (!entry || !session) {
      client.send({ type: "session.unavailable", sessionId, reason: this.dependencies.roomsReachable() ? "notFound" : "macOffline" });
      return;
    }
    const view = remoteSnapshotProjection(session);
    const { projection, kept } = known === "whole" ? { projection: view, kept: undefined } : snapshotAgainst(view, known);
    const base = this.backlog.tip(sessionId) === entry.revision ? this.backlog.base(sessionId) : undefined;
    client.send({
      type: "session.snapshot",
      sessionId,
      epoch: entry.epoch,
      revision: entry.revision,
      complete: entry.complete,
      omittedFields: [...REMOTE_OMITTED_FIELDS],
      projection,
      base: base ?? this.backlog.restart(sessionId, entry.epoch, entry.revision),
      ...(kept ? { kept } : {}),
    });
    this.sendAutoRetry(client, sessionId);
  }

  /**
   * The pool replaced or dropped the room. Phones that had it open hold `previous`, so one that applies `kept` gets a
   * snapshot against it (an older page gets the whole room); a phone whose opening waited on this gets what it asked for.
   */
  reset(sessionId: string, previous: SessionProjectionEntry | undefined): void {
    const entry = this.dependencies.daemons.entry(sessionId);
    // First, so the snapshots below already name the lineage they start.
    if (entry) this.backlog.restart(sessionId, entry.epoch, entry.revision);
    else this.backlog.forget(sessionId);
    let held: Asked | undefined;
    for (const client of this.dependencies.clients()) {
      if (!client.openRooms.has(sessionId)) continue;
      const asked = this.take(client, sessionId);
      this.sendSnapshot(client, sessionId, asked ?? (client.appliesKept ? (held ??= heldBefore(previous)) : "whole"));
    }
  }

  /** A transaction the pool folded: kept for phones that come back, and forwarded to those with the room open. */
  transaction(frame: { sessionId: string; epoch: string; baseRevision: number; revision: number; mutations: readonly PickySessionProjectionMutation[] }): void {
    const mutations = remoteTransactionMutations(frame.mutations);
    this.backlog.record(frame.sessionId, { epoch: frame.epoch, baseRevision: frame.baseRevision, revision: frame.revision, mutations });
    let message: RemoteServerMessage | undefined;
    for (const client of this.dependencies.clients()) {
      if (!client.openRooms.has(frame.sessionId)) continue;
      // Field by field, not a spread: the daemon frame carries its own `type` (`sessionProjectionTransaction`), which
      // would overwrite the remote message type and leave the phone unable to apply the diff.
      message ??= { type: "session.transaction", sessionId: frame.sessionId, epoch: frame.epoch, baseRevision: frame.baseRevision, revision: frame.revision, mutations };
      client.send(message);
    }
  }

  /**
   * The phone holds the room at `have`: what it missed as one transaction, which ends with the room's current tool calls
   * (a copy the phone kept on the device has them without their previews). False when the gateway no longer has that.
   */
  private resume(client: ClientHandle, sessionId: string, entry: SessionProjectionEntry, have: RoomCursor): boolean {
    if (have.epoch !== entry.epoch || this.backlog.tip(sessionId) !== entry.revision) return false;
    const tools: PickySessionProjectionMutation = { type: "toolsSet", tools: remoteTools([...(sectionValue(entry.state.sections.tools) ?? [])]) };
    const mutations = this.backlog.catchUp(sessionId, have, [tools]);
    if (!mutations) return false;
    client.send({ type: "session.resumed", sessionId, epoch: entry.epoch, base: have.base, baseRevision: have.revision, revision: entry.revision, mutations });
    this.sendAutoRetry(client, sessionId);
    return true;
  }

  /** A retry already under way is not part of the room's state: a phone that opens the room now has to be told. */
  private sendAutoRetry(client: ClientHandle, sessionId: string): void {
    const retry = this.dependencies.daemons.autoRetry(sessionId);
    if (retry) client.send({ type: "session.autoRetry", sessionId, retry });
  }

  private wait(client: ClientHandle, sessionId: string, asked: Asked): void {
    const rooms = this.waiting.get(client) ?? new Map<string, Asked>();
    rooms.set(sessionId, asked);
    this.waiting.set(client, rooms);
  }

  private take(client: ClientHandle, sessionId: string): Asked | undefined {
    const rooms = this.waiting.get(client);
    const asked = rooms?.get(sessionId);
    rooms?.delete(sessionId);
    return asked;
  }
}

/** What a phone that had the room open holds: the room as the gateway held it before, as phones receive it. */
function heldBefore(previous: SessionProjectionEntry | undefined): Asked {
  const session = previous ? materializeSessionProjection(previous.state) : undefined;
  return session ? knownOf(remoteSnapshotProjection(session)) : "whole";
}
