//
//  PickyMcpServerRowPresentation.swift
//  Picky
//
//  What one server row of the Hub's MCP list shows and offers, as plain values:
//  the run summary under the name, the scope label that appears only when the
//  scope is not the default, which state badge and which buttons belong to the
//  state, and the items of the row's menu. The view only draws this.
//

import Foundation

struct PickyMcpServerRowPresentation: Equatable {
    /// One item of the row's ⋯ menu, in the order the menu lists them.
    enum MenuItem: Equatable {
        case viewTools
        /// Opens the scope submenu.
        case scope
        case signOut
        case edit
        case remove
    }

    /// `docker · github-mcp-server`, or the host of a remote server.
    let runSummary: String
    /// Names the scope only when it is not the default (main agent and Pickles).
    let scopeLabel: String?
    /// Only a server that waits for its browser sign-in has the button on the row.
    let showsSignInButton: Bool
    /// A turned-off server says so with the switch and a dimmed row, not with a badge.
    let showsStateBadge: Bool
    let isDimmed: Bool
    let menuItems: [MenuItem]

    /// `canEdit` is false when the daemon does not list the entry's settings.
    init(server: PickyMcpServer, canEdit: Bool) {
        runSummary = Self.runSummary(for: server)
        scopeLabel = server.pickyScope == .all ? nil : server.pickyScope.title
        showsSignInButton = server.usesOAuth && server.state == .needsAuth
        isDimmed = !server.enabled || server.state == .disabled
        showsStateBadge = !isDimmed

        var items: [MenuItem] = []
        if !server.tools.isEmpty { items.append(.viewTools) }
        items.append(.scope)
        if server.usesOAuth, server.state == .connected { items.append(.signOut) }
        if canEdit { items.append(.edit) }
        items.append(.remove)
        menuItems = items
    }

    /// How the server runs, short enough for one quiet line. The full command stays in the edit form.
    static func runSummary(for server: PickyMcpServer) -> String {
        if let config = server.configJson,
           let data = config.data(using: .utf8),
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let url = object["url"] as? String, object["command"] == nil, let host = host(of: url) { return host }
            let command = object["command"] as? String ?? ""
            let args = (object["args"] as? [Any])?.map { "\($0)" } ?? []
            return summary(command: command, args: args, fallback: server.transport)
        }
        // A daemon that does not list the entry's settings still reports the command line or the URL.
        if let host = host(of: server.transport) { return host }
        let words = server.transport.split(whereSeparator: \.isWhitespace).map(String.init)
        guard let command = words.first else { return server.transport }
        return summary(command: command, args: Array(words.dropFirst()), fallback: server.transport)
    }

    private static func host(of text: String) -> String? {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
        return url.host
    }

    /// `command · name`, where name is the last argument that is not a flag, without its path and version.
    private static func summary(command: String, args: [String], fallback: String) -> String {
        guard !command.isEmpty else { return fallback }
        guard let last = args.last(where: { !$0.hasPrefix("-") }) else { return command }
        var name = (last as NSString).lastPathComponent
        if let colon = name.firstIndex(of: ":") { name = String(name[..<colon]) }
        if let at = name.dropFirst().firstIndex(of: "@") { name = String(name[..<at]) }
        guard !name.isEmpty, name != ".", name != ".." else { return command }
        return "\(command) · \(name)"
    }
}
