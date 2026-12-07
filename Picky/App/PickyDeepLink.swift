//
//  PickyDeepLink.swift
//  Picky
//
//  Parses `picky://...` URLs the LLM emits inside conversation markdown so a
//  click on `[label](picky://settings/cursorBubbles)` opens the right screen
//  in the hub window. Keep this list in sync with
//  `PICKY_DEEP_LINK_ROUTES` in `agentd/src/runtime/user-guide-tool.ts` —
//  that's the table the LLM is taught to draw from.
//

import Foundation

/// Resolved destination for a `picky://` link. Legacy `panel/*` links keep
/// resolving to the hub page that replaced each Companion tab; `hub/<page>`
/// addresses every hub page directly.
/// The meeting a `picky://meeting/<id>` link opens, and the position in its recording when the link has `t`.
struct PickyMeetingLinkTarget: Equatable {
    let meetingID: String
    var atMs: Int?
}

struct PickyDeepLink: Equatable {
    enum Tab: Equatable {
        case status
        case messages
        case settings
        case hub(PickyHubPage)
    }

    var tab: Tab
    var settingsRoute: CompanionPanelSettingsRoute?
    /// Preserves the legacy path's control-level meaning after the Hub split
    /// notifications into Privacy and built-in tools into an advanced disclosure.
    var settingsLeaf: PickyHubSettingsLeaf?
    /// `picky://inbox/<id>` (`picky://reminder/<id>` in 0.20.7 and 0.20.8-beta.1): the inbox item the page opens with selected.
    var inboxItemID: String?
    /// `picky://meeting/<id>[?t=mm:ss]`: the meeting the page opens with selected, and where in its transcript.
    var meeting: PickyMeetingLinkTarget?

    init(
        tab: Tab,
        settingsRoute: CompanionPanelSettingsRoute? = nil,
        settingsLeaf: PickyHubSettingsLeaf? = nil,
        inboxItemID: String? = nil,
        meeting: PickyMeetingLinkTarget? = nil
    ) {
        self.tab = tab
        self.settingsRoute = settingsRoute
        self.settingsLeaf = settingsLeaf
        self.inboxItemID = inboxItemID
        self.meeting = meeting
    }

    /// Parses `picky://panel/<tab>`, `picky://settings/<route>`, `picky://inbox/<id>`, and `picky://meeting/<id>[?t=mm:ss]`. Returns
    /// `nil` for any other scheme or for an unknown route key so the caller
    /// can fall back to the system URL handler (e.g. https links).
    init?(url: URL) {
        guard url.scheme?.lowercased() == "picky" else { return nil }

        // `picky://panel/status` parses as host=`panel`, path=`/status`.
        let host = url.host?.lowercased() ?? ""
        let firstPathComponent = url.pathComponents.first { $0 != "/" } ?? ""

        switch host {
        case "panel":
            switch firstPathComponent {
            case "status": self = PickyDeepLink(tab: .status)
            case "messages": self = PickyDeepLink(tab: .messages)
            case "settings": self = PickyDeepLink(tab: .settings)
            default: return nil
            }
        case "settings":
            guard let route = CompanionPanelSettingsRoute.fromDeepLinkPath(firstPathComponent) else { return nil }
            self = PickyDeepLink(
                tab: .settings,
                settingsRoute: route,
                settingsLeaf: PickyHubSettingsLeaf.fromDeepLinkPath(firstPathComponent)
            )
        // The inbox was called reminders in 0.20.7 and 0.20.8-beta.1; links copied then keep opening it.
        case "inbox", "reminder":
            self = PickyDeepLink(tab: .hub(.inbox), inboxItemID: firstPathComponent.isEmpty ? nil : firstPathComponent)
        case "meeting":
            let time = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "t" }?.value
            let target = firstPathComponent.isEmpty ? nil : PickyMeetingLinkTarget(meetingID: firstPathComponent, atMs: time.flatMap { Self.offsetMs($0) })
            self = PickyDeepLink(tab: .hub(.meetings), meeting: target)
        case "hub":
            guard let page = PickyHubPage.fromDeepLinkPath(firstPathComponent) else { return nil }
            self = PickyDeepLink(tab: .hub(page))
        default:
            return nil
        }
    }

    /// Markdown link pattern: `[label](picky://...)`. We deliberately match
    /// only the markdown form: a bare `picky://` URL elsewhere in prose
    /// should not trigger navigation, because the LLM is taught to wrap the
    /// intent in a bracketed label and bare URLs would otherwise fire from
    /// quoted manual excerpts.
    private static let markdownLinkPattern: NSRegularExpression? = {
        try? NSRegularExpression(pattern: #"\[[^\]]+\]\((picky://[^\s)]+)\)"#, options: [])
    }()

    /// Connected accounts (Pi sign-ins) at the top of Hub settings' Accounts and agents group.
    static let connectedAccountsURL = URL(string: "picky://settings/accounts")!

    /// Hub > Integrations, where the GitHub card is (the popover of a Pickle whose "PR 지켜보기" switch is off links here).
    static let integrationsURL = URL(string: "picky://hub/integrations")!

    private static let inboxIDAllowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))

    /// `picky://inbox/<id>`, the link that opens the inbox page with this item selected.
    static func inboxItemURL(id: String) -> URL? {
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: Self.inboxIDAllowed) else { return nil }
        return URL(string: "picky://inbox/\(encoded)")
    }

    /// `picky://meeting/<id>`, with `?t=mm:ss` for a position in the recording: the link that opens the meeting page there.
    /// The Host and `picky meeting-*` take the same link wherever they take a meeting id (`agentd/src/domain/meeting-reference.ts`).
    static func meetingURL(id: String, atMs: Int? = nil) -> URL? {
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: Self.inboxIDAllowed) else { return nil }
        let time = atMs.map { "?t=\(PickyHubMeetingsPresentation.clock(milliseconds: $0))" } ?? ""
        return URL(string: "picky://meeting/\(encoded)\(time)")
    }

    /// `mm:ss` or `h:mm:ss` in milliseconds; nil for anything else.
    static func offsetMs(_ value: String) -> Int? {
        let parts = value.split(separator: ":", omittingEmptySubsequences: false).map { Int($0) }
        guard parts.count == 2 || parts.count == 3, parts.allSatisfy({ ($0 ?? -1) >= 0 }) else { return nil }
        let numbers = parts.compactMap { $0 }
        let (hours, minutes, seconds) = numbers.count == 2 ? (0, numbers[0], numbers[1]) : (numbers[0], numbers[1], numbers[2])
        guard seconds < 60, numbers.count == 2 || minutes < 60 else { return nil }
        return ((hours * 60 + minutes) * 60 + seconds) * 1000
    }

    /// The first `[label](picky://...)` link in `text`, if any.
    static func firstMarkdownLinkURL(in text: String) -> URL? {
        guard let regex = markdownLinkPattern else { return nil }
        let range = NSRange(text.startIndex..., in: text)
        guard let match = regex.firstMatch(in: text, options: [], range: range),
              match.numberOfRanges >= 2,
              let urlRange = Range(match.range(at: 1), in: text) else { return nil }
        return URL(string: String(text[urlRange]))
    }
}

extension CompanionPanelSettingsRoute {
    /// Path component used in `picky://settings/<path>`. Mirrors the enum
    /// case name 1:1 so the registry stays trivial to audit, except for the
    /// two legacy paths (`cursorBubbles`, `notification`) that were merged
    /// into `.overlayAndNotifications` — they alias to the new route so
    /// previously-emitted assistant links and any external bookmarks keep
    /// working.
    static func fromDeepLinkPath(_ path: String) -> CompanionPanelSettingsRoute? {
        switch path {
        case "general": return .general
        case "accounts", "oauth": return .oauth
        case "mainAgent": return .mainAgent
        case "pickle": return .pickle
        case "overlayAndNotifications": return .overlayAndNotifications
        case "notification", "cursorBubbles": return .overlayAndNotifications
        case "voice": return .voice
        case "shortcuts": return .shortcuts
        case "tools", "builtinTools": return .builtinTools
        case "index", "": return .index
        default: return nil
        }
    }
}

extension PickyHubSettingsLeaf {
    static func fromDeepLinkPath(_ path: String) -> PickyHubSettingsLeaf? {
        switch path {
        case "cursorBubbles": .cursorBubbles
        case "notification": .notifications
        case "tools", "builtinTools": .builtinTools
        default: nil
        }
    }
}

/// Process-wide funnel that the markdown renderer pokes when it sees a
/// `picky://` link, and that the app delegate wires to the hub window
/// controller at launch. Keeping the dispatcher independent of any view lets
/// every place that renders agent markdown (HUD agent bubbles, hub
/// conversation bubbles) share one handler without each view having to know
/// how to find the window.
@MainActor
final class PickyDeepLinkDispatcher {
    static let shared = PickyDeepLinkDispatcher()

    private var handler: ((PickyDeepLink) -> Void)?

    private init() {}

    func configure(handler: @escaping (PickyDeepLink) -> Void) {
        self.handler = handler
    }

    /// Returns `true` when the URL was a recognised `picky://` link so the
    /// caller can short-circuit SwiftUI's default URL handler. Unknown
    /// `picky://` paths still return `true` (the scheme is ours) to avoid
    /// the system trying to open them in a browser.
    @discardableResult
    func handle(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "picky" else { return false }
        if let link = PickyDeepLink(url: url) {
            handler?(link)
        }
        return true
    }

    /// Opens the first `[label](picky://...)` link of an assistant reply as a
    /// side effect of the reply (no click needed): as soon as the message lands,
    /// the panel routes to the matching settings or tab. The agent is told to
    /// emit at most one such link per response, so only the first is taken.
    func handleFirstLink(inAssistantMessage message: PickyMainAgentMessage) {
        guard message.role == .assistant,
              let url = PickyDeepLink.firstMarkdownLinkURL(in: message.text) else { return }
        handle(url)
    }
}
