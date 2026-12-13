//
//  PickyRemoteActivityPresentation.swift
//  Picky
//
//  Turns audit log lines into what Hub > Remote access > Recent activity says: who (a device, Telegram, or an address),
//  what in a sentence, and from where. Message text, file contents and tool output were never logged, so nothing here can
//  show them; a `!` shell command shows the gateway's masked opening.
//

import Foundation

struct PickyRemoteActivityRow: Identifiable, Equatable {
    let id: String
    let at: Date
    /// The device, "Telegram", or nil for a line about an address only (a pairing attempt, a lockout).
    let actor: String?
    let sentence: String
    /// "Tailscale Serve · 100.101.4.22"; nil when the line names no address.
    let origin: String?
    /// The line where the device first came from an address (`device.newAddress`); only that line, so a page loaded later
    /// never changes what an earlier one shows, and a phone on mobile data is not marked on every line.
    let newAddress: Bool
}

enum PickyRemoteActivityPresentation {
    /// Rows for the entries loaded so far (newest first). `deviceNames` is the current list; a removed device is named from
    /// its own lines (pairing, lock) when they were loaded. `roomTitle` names a Pickle from the Mac's sessions.
    static func rows(
        _ entries: [PickyRemoteActivityEntry],
        deviceNames: [String: String],
        roomTitle: (String) -> String? = { _ in nil }
    ) -> [PickyRemoteActivityRow] {
        var names = deviceNames
        for entry in entries {
            if let id = entry.deviceId, let name = entry.deviceName, names[id] == nil { names[id] = name }
        }
        return entries.map { entry in
            PickyRemoteActivityRow(
                id: entry.id,
                at: entry.at,
                actor: actor(entry, names: names),
                sentence: sentence(entry, roomTitle: roomTitle),
                origin: origin(entry),
                newAddress: entry.action == "device.newAddress"
            )
        }
    }

    static func actor(_ entry: PickyRemoteActivityEntry, names: [String: String]) -> String? {
        if entry.action.hasPrefix("messenger.") || (entry.action == "remote.lock" && entry.string("by") == "messenger") {
            return L10n.t("settings.remote.activity.actor.telegram")
        }
        if entry.action == "remote.unlock" || entry.action == "remote.lock.unsaved" { return L10n.t("settings.remote.activity.actor.mac") }
        if entry.action == "device.revoke", entry.string("by") == "hub" { return L10n.t("settings.remote.activity.actor.mac") }
        if let id = entry.deviceId { return names[id] ?? entry.deviceName ?? L10n.t("settings.remote.activity.actor.removedDevice") }
        return entry.deviceName
    }

    static func origin(_ entry: PickyRemoteActivityEntry) -> String? {
        guard let ip = entry.ip else { return nil }
        guard let ingress = entry.ingress else { return ip }
        return "\(L10n.t(PickyRemoteIngressLabel.key(ingress))) · \(ip)"
    }

    /// Kinds whose sentence does not depend on the line's fields.
    private static let fixedSentences: [String: String] = [
        "device.newAddress": "settings.remote.activity.newAddress",
        "upload": "settings.remote.activity.upload",
        "dictation": "settings.remote.activity.dictation",
        "push.subscribe": "settings.remote.activity.push.on",
        "push.unsubscribe": "settings.remote.activity.push.off",
        "push.preferences": "settings.remote.activity.push.preferences",
        "lockout": "settings.remote.activity.lockout",
        "remote.lock.unsaved": "settings.remote.activity.lock.unsaved",
        "remote.unlock": "settings.remote.activity.unlock",
        "messenger.code": "settings.remote.activity.messenger.code",
        "messenger.pair": "settings.remote.activity.messenger.owner",
        "messenger.link": "settings.remote.activity.messenger.link",
        "messenger.link.redeem": "settings.remote.activity.messenger.linkRefused",
        "messenger.owner.reset": "settings.remote.activity.messenger.reset",
    ]

    /// Kinds whose sentence follows one field: the field, its values' keys, and the key for any other value.
    private static let keyedSentences: [String: (field: String, keys: [String: String], other: String)] = [
        "pair.approval": ("result", [
            "pending": "settings.remote.activity.approval.pending",
            "approved": "settings.remote.activity.approval.approved",
            "rejected": "settings.remote.activity.approval.rejected",
            "timedOut": "settings.remote.activity.approval.timedOut",
            "withdrawn": "settings.remote.activity.approval.withdrawn",
            "unclaimed": "settings.remote.activity.approval.unclaimed",
            "lapsed": "settings.remote.activity.approval.unclaimed",
        ], "settings.remote.activity.approval.cancelled"),
        "pair.success": ("via", ["trustedNetwork": "settings.remote.activity.paired.trusted"], "settings.remote.activity.paired"),
        "device.revoke": ("by", [
            "device": "settings.remote.activity.revoke.device",
            "inactivity": "settings.remote.activity.revoke.inactivity",
            "unclaimed": "settings.remote.activity.revoke.unclaimed",
        ], "settings.remote.activity.revoke.hub"),
        "messenger.approve": ("result", ["approved": "settings.remote.activity.messenger.owner"], "settings.remote.activity.messenger.ownerRefused"),
        "messenger.drop": ("reason", [
            "notOwner": "settings.remote.activity.messenger.drop.notOwner",
            "notPrivate": "settings.remote.activity.messenger.drop.chat",
            "ownerOtherChat": "settings.remote.activity.messenger.drop.chat",
            "bot": "settings.remote.activity.messenger.drop.bot",
            "forwarded": "settings.remote.activity.messenger.drop.forwarded",
            "edited": "settings.remote.activity.messenger.drop.edited",
            "stale": "settings.remote.activity.messenger.drop.stale",
        ], "settings.remote.activity.messenger.drop.other"),
        "messenger.command": ("type", [
            "main.abort": "settings.remote.activity.command.stop",
            "main.new": "settings.remote.activity.command.new",
            "dictation.transcribe": "settings.remote.activity.dictation",
        ], ""),
    ]

    /// The sentence for one line. Every kind in `contracts/remote/audit/activity.jsonl` has its own; an unknown kind (a newer
    /// gateway) shows its name.
    static func sentence(_ entry: PickyRemoteActivityEntry, roomTitle: (String) -> String? = { _ in nil }) -> String {
        if let key = fixedSentences[entry.action] { return L10n.t(key) }
        if let keyed = keyedSentences[entry.action] {
            let key = entry.string(keyed.field).flatMap { keyed.keys[$0] } ?? keyed.other
            // A messenger message to Picky, or an answer to its question, names the Picky room.
            if key.isEmpty {
                let main = L10n.t("settings.remote.activity.room.main")
                return L10n.t(entry.string("type") == "main.answer" ? "settings.remote.activity.command.answer" : "settings.remote.activity.command.send", main)
            }
            return L10n.t(key)
        }
        return fieldSentence(entry, room: entry.string("sessionId").map { roomName($0, roomTitle: roomTitle) }, roomTitle: roomTitle)
    }

    /// Kinds that put a field (a room, a file, an answer) into their sentence.
    private static func fieldSentence(_ entry: PickyRemoteActivityEntry, room: String?, roomTitle: (String) -> String?) -> String {
        let okKey = { (ok: String, refused: String) in entry.bool("ok") == true ? ok : refused }
        switch entry.action {
        case "pair.attempt":
            return L10n.t(okKey("settings.remote.activity.pairCode.right", "settings.remote.activity.pairCode.refused"))
        case "localOpen":
            return L10n.t(okKey("settings.remote.activity.localOpen", "settings.remote.activity.localOpen.refused"))
        case "command":
            return commandSentence(entry, room: room)
        case "command.refused":
            return L10n.t("settings.remote.activity.refused", room ?? "")
        case "file.read":
            let name = (entry.string("path") ?? "").split(separator: "/").last.map(String.init) ?? ""
            return L10n.t(okKey("settings.remote.activity.file", "settings.remote.activity.file.refused"), name)
        case "query":
            return L10n.t("settings.remote.activity.toolHistory", room ?? "")
        case "push.mute":
            let name = entry.string("roomId").map { roomName($0, roomTitle: roomTitle) } ?? ""
            return L10n.t(entry.bool("muted") == true ? "settings.remote.activity.push.muted" : "settings.remote.activity.push.unmuted", name)
        case "remote.lock":
            return L10n.t(entry.string("refused") == nil ? "settings.remote.activity.lock" : "settings.remote.activity.lock.refused")
        default:
            return L10n.t("settings.remote.activity.unknown", entry.action)
        }
    }

    private static func commandSentence(_ entry: PickyRemoteActivityEntry, room: String?) -> String {
        let type = entry.string("type") ?? ""
        let place = room ?? L10n.t("settings.remote.activity.room.main")
        if let shell = entry.string("shellCommand") { return L10n.t("settings.remote.activity.command.shell", shell) }
        switch type {
        case "session.send", "main.send", "session.schedule": return L10n.t("settings.remote.activity.command.send", place)
        case "session.abort", "main.abort": return L10n.t("settings.remote.activity.command.stop")
        case "session.answer", "main.answer": return L10n.t("settings.remote.activity.command.answer", place)
        case "main.new": return L10n.t("settings.remote.activity.command.new")
        case "pickle.create": return L10n.t("settings.remote.activity.command.create")
        case "session.duplicate": return L10n.t("settings.remote.activity.command.duplicate", place)
        case "session.archive": return L10n.t("settings.remote.activity.command.archive", place)
        case "session.delete": return L10n.t("settings.remote.activity.command.delete", place)
        case "session.rename": return L10n.t("settings.remote.activity.command.rename", place)
        case "session.gitRemote": return L10n.t("settings.remote.activity.command.git", entry.string("gitAction") ?? "push", place)
        case "inbox.add": return L10n.t("settings.remote.activity.command.inbox")
        case "alarm.dismiss", "alarm.snooze": return L10n.t("settings.remote.activity.command.alarm")
        default: return L10n.t("settings.remote.activity.command.other", type, place)
        }
    }

    private static func roomName(_ id: String, roomTitle: (String) -> String?) -> String {
        if id == "main" { return L10n.t("settings.remote.activity.room.main") }
        return roomTitle(id).map { "“\($0)”" } ?? L10n.t("settings.remote.activity.room.pickle")
    }
}
