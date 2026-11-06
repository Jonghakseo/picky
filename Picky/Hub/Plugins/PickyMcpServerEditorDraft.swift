//
//  PickyMcpServerEditorDraft.swift
//  Picky
//
//  The Hub's MCP edit form as plain values. It reads one `mcp.json` entry as
//  agentd lists it (secret-looking `env`/`headers` values masked) and writes the
//  whole entry back. Keys the form does not show (`exposure`, `enabled`, `cwd`,
//  timeouts) pass through unchanged, and a masked value the user left alone goes
//  back as the mask, which agentd replaces with the stored value.
//

import Foundation

/// The value agentd shows in place of a stored secret. Kept equal to `MCP_SECRET_MASK` in `agentd/src/domain/mcp-server-config.ts`.
let pickyMcpSecretMask = "••••••••"

struct PickyMcpServerEditorDraft: Equatable {
    enum Transport: Equatable {
        /// A process on this Mac: `command`, `args`, `env`.
        case stdio
        /// A remote server: `url`, `headers`.
        case http
    }

    struct Pair: Equatable, Identifiable {
        let id = UUID()
        var key: String
        var value: String
        /// The file holds a secret here that the form does not know. Empty `value` keeps it.
        var keepsStoredSecret = false

        static func == (lhs: Pair, rhs: Pair) -> Bool {
            lhs.key == rhs.key && lhs.value == rhs.value && lhs.keepsStoredSecret == rhs.keepsStoredSecret
        }
    }

    let transport: Transport
    var command: String
    /// One argument per line.
    var argsText: String
    var env: [Pair]
    var url: String
    var headers: [Pair]
    private let original: [String: Any]

    static func == (lhs: PickyMcpServerEditorDraft, rhs: PickyMcpServerEditorDraft) -> Bool {
        lhs.transport == rhs.transport && lhs.command == rhs.command && lhs.argsText == rhs.argsText
            && lhs.env == rhs.env && lhs.url == rhs.url && lhs.headers == rhs.headers
    }

    /// nil when the text is not one JSON object.
    init?(configJson: String) {
        guard let data = configJson.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        original = object
        transport = object["url"] is String && object["command"] == nil ? .http : .stdio
        command = object["command"] as? String ?? ""
        argsText = (object["args"] as? [Any])?.map { "\($0)" }.joined(separator: "\n") ?? ""
        env = Self.pairs(object["env"])
        url = object["url"] as? String ?? ""
        headers = Self.pairs(object["headers"])
    }

    /// The whole entry to save, as JSON text.
    var configJson: String {
        var object = original
        switch transport {
        case .stdio:
            object["command"] = command.trimmingCharacters(in: .whitespacesAndNewlines)
            let args = argsText.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            if args.isEmpty { object.removeValue(forKey: "args") } else { object["args"] = args }
            Self.write(env, as: "env", into: &object)
        case .http:
            object["url"] = url.trimmingCharacters(in: .whitespacesAndNewlines)
            Self.write(headers, as: "headers", into: &object)
        }
        return Self.text(object)
    }

    private static func pairs(_ value: Any?) -> [Pair] {
        guard let values = value as? [String: Any] else { return [] }
        return values.keys.sorted().map { key in
            let text = values[key].map { "\($0)" } ?? ""
            return text == pickyMcpSecretMask ? Pair(key: key, value: "", keepsStoredSecret: true) : Pair(key: key, value: text)
        }
    }

    private static func write(_ pairs: [Pair], as key: String, into object: inout [String: Any]) {
        var values: [String: String] = [:]
        for pair in pairs {
            let name = pair.key.trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty else { continue }
            if pair.value.isEmpty, pair.keepsStoredSecret { values[name] = pickyMcpSecretMask } else { values[name] = pair.value }
        }
        if values.isEmpty { object.removeValue(forKey: key) } else { object[key] = values }
    }

    static func text(_ object: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }
}

/// What a proposal shows before it is saved: how it connects and what it changes.
struct PickyMcpServerProposalPresentation: Equatable {
    struct Change: Equatable, Identifiable {
        var id: String { field }
        /// `command`, `args`, `url`, `env.NAME`, `headers.NAME`, or another top-level key.
        let field: String
        let before: String?
        let after: String?
    }

    /// What the list card calls the proposal.
    enum Badge: Equatable {
        case add
        case update
        /// The last apply did not connect.
        case failed

        var titleKey: String {
            switch self {
            case .add: "hub.mcp.proposal.pending"
            case .update: "hub.mcp.proposal.pendingUpdate"
            case .failed: "hub.mcp.proposal.failed"
            }
        }
    }

    let badge: Badge
    let isRemote: Bool
    /// The command line of a stdio server, or the URL of a remote one.
    let target: String
    /// A remote server without an Authorization header signs in with the browser.
    let usesBrowserSignIn: Bool
    /// Field-level differences against what the proposal replaces: the raw key diff, shown behind "Show JSON".
    let changes: [Change]
    /// What an update changes, one plain line each, in the words of the review summary. Empty for an addition.
    let changeLines: [String]

    init(proposal: PickyMcpServerProposal) {
        let config = Self.object(proposal.configJson)
        badge = proposal.error != nil ? .failed : (proposal.kind == .add ? .add : .update)
        isRemote = config["url"] is String && config["command"] == nil
        if isRemote {
            target = config["url"] as? String ?? ""
        } else {
            let args = (config["args"] as? [Any])?.map { "\($0)" } ?? []
            target = ([config["command"] as? String ?? ""] + args).joined(separator: " ")
        }
        let headers = (config["headers"] as? [String: Any])?.keys.map { $0.lowercased() } ?? []
        usesBrowserSignIn = isRemote && !headers.contains("authorization")
        changes = proposal.previousConfigJson.map { Self.changes(from: Self.object($0), to: config) } ?? []
        changeLines = proposal.kind == .update
            ? proposal.previousConfigJson.map {
                Self.changeLines(from: Self.object($0), to: config, secretPaths: Set(proposal.secrets.map(\.path)))
            } ?? []
            : []
    }

    /// The proposal's entry as JSON text for the paste form or the JSON editor, with the secrets the user typed filled in.
    /// An addition's secret nobody typed shows the agent's template (or nothing) instead of the mask, which would be saved as a literal.
    /// An update keeps the mask, which agentd reads as "keep the stored value".
    static func manualJSON(for proposal: PickyMcpServerProposal, typedSecrets: [String: String]) -> String {
        var config = object(proposal.configJson)
        for secret in proposal.secrets {
            let parts = secret.path.split(separator: ".", maxSplits: 1).map(String.init)
            guard parts.count == 2, var section = config[parts[0]] as? [String: Any] else { continue }
            let typed = (typedSecrets[secret.path] ?? "").trimmingCharacters(in: .whitespaces)
            if !typed.isEmpty {
                section[parts[1]] = secret.template.map { $0.replacingOccurrences(of: "{secret}", with: typed) } ?? typed
            } else if proposal.kind == .add {
                section[parts[1]] = secret.template ?? ""
            }
            config[parts[0]] = section
        }
        return PickyMcpServerEditorDraft.text(config)
    }

    // MARK: Plain change lines

    private static func changeLines(from before: [String: Any], to after: [String: Any], secretPaths: Set<String>) -> [String] {
        var lines: [String] = []
        let wasRemote = isRemote(before)
        let isNowRemote = isRemote(after)
        if wasRemote != isNowRemote {
            lines.append(L10n.t("hub.mcp.review.change.transport", transportName(isRemote: wasRemote), transportName(isRemote: isNowRemote)))
        }
        lines += valueLines(label: L10n.t("hub.mcp.review.url"), before: before["url"] as? String, after: after["url"] as? String)
        lines += valueLines(label: L10n.t("hub.mcp.edit.command"), before: commandLine(before), after: commandLine(after))
        for (section, labelKey) in [("env", "hub.mcp.review.change.env"), ("headers", "hub.mcp.review.change.header")] {
            let old = before[section] as? [String: Any] ?? [:]
            let new = after[section] as? [String: Any] ?? [:]
            for name in Set(old.keys).union(new.keys).sorted() {
                let oldValue = old[name].map { "\($0)" }
                let newValue = new[name].map { "\($0)" }
                guard oldValue != newValue else { continue }
                let isSecret = secretPaths.contains("\(section).\(name)") || oldValue == pickyMcpSecretMask || newValue == pickyMcpSecretMask
                lines += valueLines(label: L10n.t(labelKey, name), before: oldValue, after: newValue, isSecret: isSecret)
            }
        }
        let shown: Set<String> = ["url", "command", "args", "env", "headers", "pickyScope"]
        let flatOld = flatten(before.filter { !shown.contains($0.key) })
        let flatNew = flatten(after.filter { !shown.contains($0.key) })
        for key in Set(flatOld.keys).union(flatNew.keys).sorted() where flatOld[key] != flatNew[key] {
            lines += valueLines(label: key, before: flatOld[key], after: flatNew[key])
        }
        return lines
    }

    private static func isRemote(_ config: [String: Any]) -> Bool {
        config["url"] is String && config["command"] == nil
    }

    private static func transportName(isRemote: Bool) -> String {
        L10n.t(isRemote ? "hub.mcp.edit.meta.http" : "hub.mcp.edit.meta.stdio")
    }

    /// `npx -y @upstash/context7-mcp`: the command and its arguments as one line.
    private static func commandLine(_ config: [String: Any]) -> String? {
        guard let command = config["command"] as? String, !command.isEmpty else { return nil }
        let args = (config["args"] as? [Any])?.map { "\($0)" } ?? []
        return ([command] + args).joined(separator: " ")
    }

    /// One line for a value that was added, removed, or changed. A secret never shows its value.
    private static func valueLines(label: String, before: String?, after: String?, isSecret: Bool = false) -> [String] {
        switch (before, after) {
        case (nil, nil):
            return []
        case (nil, let after?):
            return [isSecret ? L10n.t("hub.mcp.review.change.added", label) : L10n.t("hub.mcp.review.change.addedValue", label, after)]
        case (let before?, nil):
            return [isSecret ? L10n.t("hub.mcp.review.change.removed", label) : L10n.t("hub.mcp.review.change.removedValue", label, before)]
        case (let before?, let after?):
            guard before != after else { return [] }
            return [L10n.t("hub.mcp.review.change.changed", label, isSecret ? pickyMcpSecretMask : before, isSecret ? pickyMcpSecretMask : after)]
        }
    }

    /// Field-level differences, in a stable order.
    static func changes(from before: [String: Any], to after: [String: Any]) -> [Change] {
        let old = flatten(before)
        let new = flatten(after)
        return Set(old.keys).union(new.keys).sorted().compactMap { field in
            old[field] == new[field] ? nil : Change(field: field, before: old[field], after: new[field])
        }
    }

    private static func flatten(_ object: [String: Any]) -> [String: String] {
        var fields: [String: String] = [:]
        for (key, value) in object where key != "pickyScope" {
            switch value {
            case let nested as [String: Any] where key == "env" || key == "headers":
                for (name, inner) in nested { fields["\(key).\(name)"] = "\(inner)" }
            case let list as [Any]:
                fields[key] = list.map { "\($0)" }.joined(separator: " ")
            case let nested as [String: Any]:
                fields[key] = PickyMcpServerEditorDraft.text(nested)
            case let number as NSNumber where CFGetTypeID(number) == CFBooleanGetTypeID():
                fields[key] = number.boolValue ? "true" : "false"
            default:
                fields[key] = "\(value)"
            }
        }
        return fields
    }

    private static func object(_ json: String) -> [String: Any] {
        guard let data = json.data(using: .utf8) else { return [:] }
        return (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }
}
