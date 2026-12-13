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

    /// The sentence for one line. Every kind in `contracts/remote/audit/activity.jsonl` has its own; an unknown kind (a newer
    /// gateway) shows its name.
    static func sentence(_ entry: PickyRemoteActivityEntry, roomTitle: (String) -> String? = { _ in nil }) -> String {
        let room = entry.string("sessionId").map { roomName($0, roomTitle: roomTitle) }
        switch entry.action {
        case "pair.attempt":
            return L10n.t(entry.bool("ok") == true ? "settings.remote.activity.pairCode.right" : "settings.remote.activity.pairCode.refused")
        case "pair.approval":
            switch entry.string("result") {
            case "pending": return L10n.t("settings.remote.activity.approval.pending")
            case "approved": return L10n.t("settings.remote.activity.approval.approved")
            case "rejected": return L10n.t("settings.remote.activity.approval.rejected")
            case "timedOut": return L10n.t("settings.remote.activity.approval.timedOut")
            case "withdrawn": return L10n.t("settings.remote.activity.approval.withdrawn")
            case "unclaimed", "lapsed": return L10n.t("settings.remote.activity.approval.unclaimed")
            default: return L10n.t("settings.remote.activity.approval.cancelled")
            }
        case "pair.success":
            return L10n.t(entry.string("via") == "trustedNetwork" ? "settings.remote.activity.paired.trusted" : "settings.remote.activity.paired")
        case "localOpen":
            return L10n.t(entry.bool("ok") == true ? "settings.remote.activity.localOpen" : "settings.remote.activity.localOpen.refused")
        case "device.newAddress":
            return L10n.t("settings.remote.activity.newAddress")
        case "device.revoke":
            switch entry.string("by") {
            case "device": return L10n.t("settings.remote.activity.revoke.device")
            case "inactivity": return L10n.t("settings.remote.activity.revoke.inactivity")
            case "unclaimed": return L10n.t("settings.remote.activity.revoke.unclaimed")
            default: return L10n.t("settings.remote.activity.revoke.hub")
            }
        case "command":
            return commandSentence(entry, room: room)
        case "command.refused":
            return L10n.t("settings.remote.activity.refused", room ?? "")
        case "file.read":
            let name = (entry.string("path") ?? "").split(separator: "/").last.map(String.init) ?? ""
            return L10n.t(entry.bool("ok") == true ? "settings.remote.activity.file" : "settings.remote.activity.file.refused", name)
        case "query":
            return L10n.t("settings.remote.activity.toolHistory", room ?? "")
        case "upload":
            return L10n.t("settings.remote.activity.upload")
        case "dictation":
            return L10n.t("settings.remote.activity.dictation")
        case "push.subscribe":
            return L10n.t("settings.remote.activity.push.on")
        case "push.unsubscribe":
            return L10n.t("settings.remote.activity.push.off")
        case "push.preferences":
            return L10n.t("settings.remote.activity.push.preferences")
        case "push.mute":
            let name = entry.string("roomId").map { roomName($0, roomTitle: roomTitle) } ?? ""
            return L10n.t(entry.bool("muted") == true ? "settings.remote.activity.push.muted" : "settings.remote.activity.push.unmuted", name)
        case "lockout":
            return L10n.t("settings.remote.activity.lockout")
        case "remote.lock":
            return L10n.t(entry.string("refused") == nil ? "settings.remote.activity.lock" : "settings.remote.activity.lock.refused")
        case "remote.lock.unsaved":
            return L10n.t("settings.remote.activity.lock.unsaved")
        case "remote.unlock":
            return L10n.t("settings.remote.activity.unlock")
        case "messenger.code":
            return L10n.t("settings.remote.activity.messenger.code")
        case "messenger.approve", "messenger.pair":
            return L10n.t(entry.action == "messenger.pair" || entry.string("result") == "approved"
                ? "settings.remote.activity.messenger.owner" : "settings.remote.activity.messenger.ownerRefused")
        case "messenger.link":
            return L10n.t("settings.remote.activity.messenger.link")
        case "messenger.link.redeem":
            return L10n.t("settings.remote.activity.messenger.linkRefused")
        case "messenger.owner.reset":
            return L10n.t("settings.remote.activity.messenger.reset")
        case "messenger.command":
            switch entry.string("type") {
            case "main.abort": return L10n.t("settings.remote.activity.command.stop")
            case "main.new": return L10n.t("settings.remote.activity.command.new")
            case "main.answer": return L10n.t("settings.remote.activity.command.answer", L10n.t("settings.remote.activity.room.main"))
            case "dictation.transcribe": return L10n.t("settings.remote.activity.dictation")
            default: return L10n.t("settings.remote.activity.command.send", L10n.t("settings.remote.activity.room.main"))
            }
        case "messenger.drop":
            switch entry.string("reason") {
            case "notOwner": return L10n.t("settings.remote.activity.messenger.drop.notOwner")
            case "notPrivate", "ownerOtherChat": return L10n.t("settings.remote.activity.messenger.drop.chat")
            case "bot": return L10n.t("settings.remote.activity.messenger.drop.bot")
            case "forwarded": return L10n.t("settings.remote.activity.messenger.drop.forwarded")
            case "edited": return L10n.t("settings.remote.activity.messenger.drop.edited")
            case "stale": return L10n.t("settings.remote.activity.messenger.drop.stale")
            default: return L10n.t("settings.remote.activity.messenger.drop.other")
            }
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
