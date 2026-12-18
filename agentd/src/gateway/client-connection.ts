/**
 * One paired phone on `/api/ws`.
 *
 * Every inbound frame is parsed with `RemoteClientMessageSchema` before it can
 * reach the daemons: this socket is the only place where a message from outside
 * the Mac turns into a daemon command.
 */
import type { WebSocket } from "ws";
import {
  REMOTE_CLIENT_IDLE_TIMEOUT_MS,
  REMOTE_OPENING_MAX_URL_CHARS,
  REMOTE_OPENING_PARAM,
  REMOTE_PROTOCOL_VERSION,
  MAIN_ROOM_ID,
} from "../remote/constants.js";
import {
  RemoteClientMessageSchema,
  type RemoteClientMessage,
  type RemoteCommand,
  type RemoteError,
  type RemoteQuery,
  type RemoteServerMessage,
} from "../remote/protocol.js";
import { executeCommand, executeQuery, RemoteCommandError } from "./command-executor.js";
import type { AuditAddress } from "./audit.js";
import { GATEWAY_FEATURES, type ClientHandle, type GatewayCore } from "./core.js";
import type { ConnectionTally } from "./diagnostics.js";
import type { RoomCursor } from "./room-backlog.js";
import type { RoomKnown } from "../remote/room-digest.js";
import { errorMessage, logGateway } from "./log.js";

/**
 * The page's first messages, carried in the socket's address (`REMOTE_OPENING_PARAM`): its `hello`, then the rooms it
 * opens. Undefined when the address carries none, or anything that does not read as exactly that: a page told `opened`
 * sends none of them on the socket, so all of them are answered or none. Nothing that changes the Mac rides in an
 * address; the socket checked the cookie and the origin before this is read.
 */
export function openingCarried(url: URL): RemoteClientMessage[] | undefined {
  const raw = url.searchParams.get(REMOTE_OPENING_PARAM);
  if (!raw || raw.length > REMOTE_OPENING_MAX_URL_CHARS) return undefined;
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(entries) || entries.length === 0) return undefined;
  const messages: RemoteClientMessage[] = [];
  for (const entry of entries) {
    const parsed = RemoteClientMessageSchema.safeParse(entry);
    if (!parsed.success || parsed.data.type !== (messages.length === 0 ? "hello" : "room.open")) return undefined;
    messages.push(parsed.data);
  }
  return messages;
}

export class ClientConnection implements ClientHandle {
  visible = true;
  locale?: string;
  roomUpdates = false;
  appliesKept = false;
  readonly openRooms = new Set<string>();
  /** When the phone last sent anything; it pings every `REMOTE_PING_INTERVAL_MS`. */
  lastHeardAt = Date.now();
  private idleTimer?: NodeJS.Timeout;
  /** `close` was called (a revoke, the lock): what the phone sends during the closing handshake is dropped. */
  private closing = false;
  /** This connection's sent bytes and messages, for diagnostics. */
  private readonly tally: ConnectionTally;

  constructor(
    private readonly socket: WebSocket,
    readonly deviceId: string,
    readonly deviceName: string,
    private readonly core: GatewayCore,
    /** Where this connection came from, carried by the audit lines of what it does. */
    private readonly address?: AuditAddress,
    /** What the socket's address carried as the page's first messages (`openingCarried`). */
    opening?: readonly RemoteClientMessage[],
  ) {
    this.tally = core.diagnostics.openConnection();
    socket.on("message", (data) => {
      this.lastHeardAt = Date.now();
      this.handleMessage(data.toString());
    });
    socket.on("close", () => {
      clearTimeout(this.idleTimer);
      this.core.diagnostics.closeConnection(this.tally);
      this.core.removeClient(this);
      this.core.publishDevices();
    });
    socket.on("error", (error) => logGateway("client socket error", { deviceId, error: errorMessage(error) }));

    core.addClient(this);
    this.watchIdle();
    const webBuildId = core.webBundle.buildId();
    this.send({
      type: "welcome",
      protocolVersion: REMOTE_PROTOCOL_VERSION,
      device: { id: deviceId, name: deviceName },
      mac: core.macState(),
      serverTime: new Date().toISOString(),
      ...(core.push.publicKey ? { vapidPublicKey: core.push.publicKey } : {}),
      ...(webBuildId ? { webBuildId } : {}),
      features: [...GATEWAY_FEATURES],
      ...(opening ? { opened: true as const } : {}),
    });
    // Answered as the first messages on the socket would be, so the rooms and their contents follow the welcome at once.
    for (const message of opening ?? []) void this.dispatch(message);
    core.publishDevices();
  }

  send(message: RemoteServerMessage): void {
    if (this.socket.readyState !== this.socket.OPEN) return;
    const text = JSON.stringify(message);
    this.socket.send(text);
    this.core.diagnostics.recordSent(this.tally, message.type, Buffer.byteLength(text), this.socket.bufferedAmount);
  }

  close(code: number, reason: string): void {
    this.closing = true;
    this.socket.close(code, reason);
  }

  /**
   * Drops a phone that went silent: a network that died with the screen on leaves the socket open on
   * this side, still "looking at" its room. `terminate` rather than `close`, since nobody is there to
   * answer a closing handshake.
   */
  private watchIdle(): void {
    const left = REMOTE_CLIENT_IDLE_TIMEOUT_MS - (Date.now() - this.lastHeardAt);
    if (left > 0) {
      this.idleTimer = setTimeout(() => this.watchIdle(), left);
      this.idleTimer.unref?.();
      return;
    }
    logGateway("client silent, dropping", { deviceId: this.deviceId, silentMs: Date.now() - this.lastHeardAt });
    this.socket.terminate();
  }

  private handleMessage(raw: string): void {
    // Locked or closing: nothing more from this socket reaches the Mac, even before its close completes (`remote-lock.ts`).
    if (this.closing || this.core.remoteLock.locked) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.send({ type: "error", error: { code: "invalid", message: "Message is not JSON." } });
      return;
    }
    const result = RemoteClientMessageSchema.safeParse(parsed);
    if (!result.success) {
      this.send({ type: "error", error: { code: "invalid", message: "Message does not match the remote protocol." } });
      return;
    }
    void this.dispatch(result.data);
  }

  private async dispatch(message: RemoteClientMessage): Promise<void> {
    switch (message.type) {
      case "hello":
        this.visible = message.visible;
        if (message.locale) this.locale = message.locale;
        await this.core.devices.touch(this.deviceId, message.locale);
        this.send({ type: "mac", mac: this.core.macState() });
        // Set together with the full list it builds on: an update sent before that list would patch
        // whatever the phone held from an earlier connection or its saved copy.
        this.roomUpdates = message.roomUpdates === true;
        this.appliesKept = message.kept === true;
        this.send({ type: "rooms", ...this.core.rooms() });
        // An older page ignores both: it has no alarm row and no muted rooms.
        this.send({ type: "alarms", alarms: this.core.alarms() });
        this.send({ type: "push.muted", roomIds: this.core.mutedRooms(this.deviceId) });
        // Folder checks wait for someone on screen (`repository-folders.ts`): a rebuild now starts them.
        if (message.visible) this.core.scheduleRoomRebuild();
        return;
      case "visibility":
        this.visible = message.visible;
        if (message.visible) {
          this.core.markViewedRoomsRead();
          this.core.scheduleRoomRebuild();
        }
        return;
      case "room.open":
        await this.openRoom(message.roomId, false, message.have, message.known);
        return;
      case "room.close":
        this.openRooms.delete(message.roomId);
        return;
      case "room.resync":
        await this.openRoom(message.roomId, true);
        return;
      case "command":
        await this.runCommand(message.commandId, message.command);
        return;
      case "query":
        await this.runQuery(message.queryId, message.query);
        return;
      case "ping":
        this.send({ type: "pong", t: message.t });
        return;
    }
  }

  private async openRoom(roomId: string, resync: boolean, have?: RoomCursor, known?: RoomKnown): Promise<void> {
    this.core.markRoomViewed(this.deviceId, roomId);
    if (roomId === MAIN_ROOM_ID) {
      this.openRooms.add(roomId);
      this.send({ type: "main.state", state: this.core.main.state() });
      return;
    }
    await this.core.openRoom(this, roomId, resync, have, known);
  }

  private async runCommand(commandId: string, command: RemoteCommand): Promise<void> {
    try {
      const data = await this.core.dedupe.run(this.deviceId, commandId, () =>
        executeCommand(this.core.commandContext(this.address), this.deviceId, command, commandId));
      this.send({ type: "command.result", commandId, ok: true, ...(data !== undefined ? { data } : {}) });
    } catch (error) {
      this.send({ type: "command.result", commandId, ok: false, error: toRemoteError(error) });
    }
  }

  private async runQuery(queryId: string, query: RemoteQuery): Promise<void> {
    try {
      // The gateway answers this one itself: it is about the connection, not the Mac, and works with the Mac away.
      const data = query.type === "gateway.diagnostics"
        ? this.core.diagnosticsReport(this.tally)
        : await executeQuery(this.core.commandContext(this.address), query, this.deviceId);
      this.send({ type: "query.result", queryId, ok: true, data });
    } catch (error) {
      this.send({ type: "query.result", queryId, ok: false, error: toRemoteError(error) });
    }
  }
}

function toRemoteError(error: unknown): RemoteError {
  if (error instanceof RemoteCommandError) return error.toRemoteError();
  return { code: "internal", message: errorMessage(error) };
}
