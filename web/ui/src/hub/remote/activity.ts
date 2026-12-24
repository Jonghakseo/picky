/** The gateway's audit log as sentences (`PickyRemoteActivityPresentation`). Message texts and file contents were never logged. */
import { t } from "../../i18n";
import { ingressName } from "./model";
import type { ActivityEntry, Ingress } from "./types";

export interface ActivityRow {
  id: string;
  at: number;
  /** A device, "Telegram" or this computer; absent for a line about an address only. */
  actor?: string;
  sentence: string;
  /** "Tailscale Serve \u00b7 100.101.4.22". */
  origin?: string;
  /** The line on which a device first came from an address. */
  isNewAddress: boolean;
}

type Titles = Readonly<Record<string, string>>;

const text = (entry: ActivityEntry, field: string): string | undefined => (typeof entry.fields[field] === "string" ? (entry.fields[field] as string) : undefined);
const isOk = (entry: ActivityEntry, field = "ok"): boolean => entry.fields[field] === true;

/** Kinds that always read the same. */
const FIXED: Readonly<Record<string, string>> = {
  "device.newAddress": "settings.remote.activity.newAddress",
  upload: "settings.remote.activity.upload",
  dictation: "settings.remote.activity.dictation",
  "push.subscribe": "settings.remote.activity.push.on",
  "push.unsubscribe": "settings.remote.activity.push.off",
  "push.preferences": "settings.remote.activity.push.preferences",
  lockout: "settings.remote.activity.lockout",
  "remote.lock.unsaved": "settings.remote.activity.lock.unsaved",
  "remote.unlock": "settings.remote.activity.unlock",
  "messenger.code": "settings.remote.activity.messenger.code",
  "messenger.pair": "settings.remote.activity.messenger.owner",
  "messenger.link": "settings.remote.activity.messenger.link",
  "messenger.link.redeem": "settings.remote.activity.messenger.linkRefused",
  "messenger.owner.reset": "settings.remote.activity.messenger.reset",
};

/** Kinds whose sentence follows the value of one field. */
const BY_FIELD: Readonly<Record<string, { field: string; keys: Readonly<Record<string, string>>; other: string }>> = {
  "pair.approval": {
    field: "result", other: "settings.remote.activity.approval.cancelled",
    keys: {
      pending: "settings.remote.activity.approval.pending", approved: "settings.remote.activity.approval.approved", rejected: "settings.remote.activity.approval.rejected", timedOut: "settings.remote.activity.approval.timedOut",
      withdrawn: "settings.remote.activity.approval.withdrawn", unclaimed: "settings.remote.activity.approval.unclaimed", lapsed: "settings.remote.activity.approval.unclaimed",
    },
  },
  "pair.success": { field: "via", keys: { trustedNetwork: "settings.remote.activity.paired.trusted" }, other: "settings.remote.activity.paired" },
  "device.revoke": { field: "by", keys: { device: "settings.remote.activity.revoke.device", inactivity: "settings.remote.activity.revoke.inactivity", unclaimed: "settings.remote.activity.revoke.unclaimed" }, other: "settings.remote.activity.revoke.hub" },
  "messenger.approve": { field: "result", keys: { approved: "settings.remote.activity.messenger.owner" }, other: "settings.remote.activity.messenger.ownerRefused" },
  "messenger.drop": {
    field: "reason", other: "settings.remote.activity.messenger.drop.other",
    keys: {
      notOwner: "settings.remote.activity.messenger.drop.notOwner", notPrivate: "settings.remote.activity.messenger.drop.chat", ownerOtherChat: "settings.remote.activity.messenger.drop.chat", bot: "settings.remote.activity.messenger.drop.bot",
      forwarded: "settings.remote.activity.messenger.drop.forwarded", edited: "settings.remote.activity.messenger.drop.edited", stale: "settings.remote.activity.messenger.drop.stale",
    },
  },
};

/** Commands about a room: the sentence takes its name. */
const ROOM_COMMANDS: Readonly<Record<string, string>> = {
  "session.send": "settings.remote.activity.command.send",
  "main.send": "settings.remote.activity.command.send",
  "session.schedule": "settings.remote.activity.command.send",
  "session.answer": "settings.remote.activity.command.answer",
  "main.answer": "settings.remote.activity.command.answer",
  "session.duplicate": "settings.remote.activity.command.duplicate",
  "session.archive": "settings.remote.activity.command.archive",
  "session.delete": "settings.remote.activity.command.delete",
  "session.rename": "settings.remote.activity.command.rename",
};
const PLAIN_COMMANDS: Readonly<Record<string, string>> = {
  "session.abort": "settings.remote.activity.command.stop",
  "main.abort": "settings.remote.activity.command.stop",
  "main.new": "settings.remote.activity.command.new",
  "pickle.create": "settings.remote.activity.command.create",
  "inbox.add": "settings.remote.activity.command.inbox",
  "alarm.dismiss": "settings.remote.activity.command.alarm",
  "alarm.snooze": "settings.remote.activity.command.alarm",
  "dictation.transcribe": "settings.remote.activity.dictation",
};

function roomName(id: string | undefined, titles: Titles): string {
  if (id === undefined || id === "main") return t("settings.remote.activity.room.main");
  return Object.hasOwn(titles, id) ? `\u201c${titles[id]}\u201d` : t("settings.remote.activity.room.pickle");
}

function commandSentence(entry: ActivityEntry, titles: Titles): string {
  const type = text(entry, "type") ?? "";
  const room = roomName(text(entry, "sessionId"), titles);
  const shell = text(entry, "shellCommand");
  if (shell !== undefined) return t("settings.remote.activity.command.shell", shell);
  if (Object.hasOwn(PLAIN_COMMANDS, type)) return t(PLAIN_COMMANDS[type]!);
  if (Object.hasOwn(ROOM_COMMANDS, type)) return t(ROOM_COMMANDS[type]!, room);
  if (type === "session.gitRemote") return t("settings.remote.activity.command.git", text(entry, "gitAction") ?? "push", room);
  return t("settings.remote.activity.command.other", type, room);
}

export function activitySentence(entry: ActivityEntry, titles: Titles): string {
  const { action } = entry;
  if (Object.hasOwn(FIXED, action)) return t(FIXED[action]!);
  if (Object.hasOwn(BY_FIELD, action)) {
    const { field, keys, other } = BY_FIELD[action]!;
    return t(keys[text(entry, field) ?? ""] ?? other);
  }
  const room = (): string => (text(entry, "sessionId") === undefined ? "" : roomName(text(entry, "sessionId"), titles));
  switch (action) {
    case "pair.attempt": return isOk(entry) ? t("settings.remote.activity.pairCode.right") : t("settings.remote.activity.pairCode.refused");
    case "localOpen": return isOk(entry) ? t("settings.remote.activity.localOpen") : t("settings.remote.activity.localOpen.refused");
    case "command": return commandSentence(entry, titles);
    // A message from Telegram goes to the main room, whatever it is.
    case "messenger.command": {
      const type = text(entry, "type") ?? "";
      return Object.hasOwn(PLAIN_COMMANDS, type) ? t(PLAIN_COMMANDS[type]!) : t(type === "main.answer" ? "settings.remote.activity.command.answer" : "settings.remote.activity.command.send", roomName("main", titles));
    }
    case "command.refused": return t("settings.remote.activity.refused", room());
    case "file.read": return t(isOk(entry) ? "settings.remote.activity.file" : "settings.remote.activity.file.refused", (text(entry, "path") ?? "").split("/").filter(Boolean).at(-1) ?? "");
    case "query": return t("settings.remote.activity.toolHistory", room());
    case "push.mute": return t(isOk(entry, "muted") ? "settings.remote.activity.push.muted" : "settings.remote.activity.push.unmuted", text(entry, "roomId") === undefined ? "" : roomName(text(entry, "roomId"), titles));
    case "remote.lock": return text(entry, "refused") === undefined ? t("settings.remote.activity.lock") : t("settings.remote.activity.lock.refused");
    // A newer gateway's kind shows its name.
    default: return t("settings.remote.activity.unknown", action);
  }
}

function activityActor(entry: ActivityEntry, names: ReadonlyMap<string, string>): string | undefined {
  const { action } = entry;
  const by = text(entry, "by");
  if (action.startsWith("messenger.") || (action === "remote.lock" && by === "messenger")) return t("settings.remote.activity.actor.telegram");
  if (action === "remote.unlock" || action === "remote.lock.unsaved" || (action === "device.revoke" && by === "hub")) return t("settings.remote.activity.actor.mac");
  const id = text(entry, "deviceId");
  return id === undefined ? text(entry, "deviceName") : (names.get(id) ?? text(entry, "deviceName") ?? t("settings.remote.activity.actor.removedDevice"));
}

function activityOrigin(entry: ActivityEntry): string | undefined {
  const [ip, ingress] = [text(entry, "ip"), text(entry, "ingress")];
  if (ip === undefined) return undefined;
  return ingress === "local" || ingress === "tailscale" || ingress === "cloudflare" ? `${ingressName(ingress satisfies Ingress)} \u00b7 ${ip}` : ip;
}

/** A removed device keeps the name its own lines gave it. */
export function activityRows(entries: readonly ActivityEntry[], devices: readonly { id: string; name: string }[], titles: Titles): ActivityRow[] {
  const names = new Map(devices.map(({ id, name }) => [id, name]));
  for (const entry of entries) {
    const [id, name] = [text(entry, "deviceId"), text(entry, "deviceName")];
    if (id !== undefined && name !== undefined && !names.has(id)) names.set(id, name);
  }
  return entries.map((entry) => {
    const [actor, origin] = [activityActor(entry, names), activityOrigin(entry)];
    return { id: entry.id, at: entry.at, sentence: activitySentence(entry, titles), isNewAddress: entry.action === "device.newAddress", ...(actor === undefined ? {} : { actor }), ...(origin === undefined ? {} : { origin }) };
  });
}
