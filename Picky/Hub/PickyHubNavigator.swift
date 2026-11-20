//
//  PickyHubNavigator.swift
//  Picky
//
//  Window-level navigation state for the hub. Lives outside the SwiftUI tree
//  so the status item, `picky://` deep links, and the dashboard's "see all"
//  links can all route the same instance, and so the selection survives the
//  window being closed and reopened.
//

import Combine
import Foundation

/// The settings groups rendered on the Settings page, in mockup order.
enum PickyHubSettingsGroup: String, CaseIterable, Identifiable {
    case general
    case agents
    case voice
    case overlay
    case workspace
    case privacy
    case advanced

    var id: String { rawValue }

    /// Legacy `picky://settings/<route>` links resolve to the group that now
    /// hosts that route's controls.
    static func hosting(_ route: CompanionPanelSettingsRoute) -> PickyHubSettingsGroup {
        switch route {
        case .index, .general: .general
        case .oauth, .mainAgent: .agents
        case .voice, .shortcuts, .dispatch: .voice
        case .overlayAndNotifications, .screenCapture: .overlay
        case .pickle: .workspace
        case .builtinTools, .piRuntime: .advanced
        }
    }
}

enum PickyHubStatisticsTab: String, CaseIterable, Identifiable {
    case rhythm
    case badges
    case hallOfFame
    case usage

    var id: String { rawValue }
}

/// A leaf control that moved away from the legacy combined settings page.
/// Keeping this distinct from its hosting group lets old deep links reach the
/// control itself rather than merely the nearest Hub category.
enum PickyHubSettingsLeaf: Equatable {
    case cursorBubbles
    case notifications
    case builtinTools
    /// The main-agent name editor at the top of the main-agent settings.
    /// Reached from the Hub conversation header, not from a `picky://` path.
    case mainAgentName
    /// The "회의 받아쓰기" card of the voice settings, which the meetings page's settings button opens. Reached from the Hub, not from a
    /// `picky://` path.
    case meetingTranscriber
    /// The "회의 도우미" card under it (calendar import, briefings, call detection, action candidates), which the meetings page's
    /// helpers button opens. Reached from the Hub, not from a `picky://` path.
    case meetingHelpers
    /// The "작업 모델" settings, where each Task level's model is chosen. The subagent roles dialog links here.
    case taskModels

    var group: PickyHubSettingsGroup {
        switch self {
        case .cursorBubbles: .overlay
        case .notifications: .privacy
        case .mainAgentName: .agents
        case .meetingTranscriber, .meetingHelpers: .voice
        case .taskModels: .agents
        case .builtinTools: .advanced
        }
    }

    var scrollTargetID: String {
        switch self {
        case .cursorBubbles: "hub.settings.leaf.cursorBubbles"
        case .notifications: "hub.settings.leaf.notifications"
        case .builtinTools: "hub.settings.leaf.builtinTools"
        case .mainAgentName: "hub.settings.leaf.mainAgentName"
        case .meetingTranscriber: "hub.settings.leaf.meetingTranscriber"
        case .meetingHelpers: "hub.settings.leaf.meetingHelpers"
        case .taskModels: "hub.settings.leaf.taskModels"
        }
    }

    var disclosure: PickyHubSettingsDisclosureTarget? {
        switch self {
        case .builtinTools: .builtinTools
        case .cursorBubbles, .notifications, .mainAgentName, .meetingTranscriber, .meetingHelpers, .taskModels: nil
        }
    }
}

enum PickyHubSettingsDisclosureTarget: Hashable {
    case builtinTools
}

/// A one-shot request carries a fresh ID so repeated links to the same leaf
/// still scroll and expand the control after an earlier request was consumed.
struct PickyHubSettingsNavigationRequest: Equatable {
    let id: UUID
    let group: PickyHubSettingsGroup
    let leaf: PickyHubSettingsLeaf?

    init(group: PickyHubSettingsGroup, leaf: PickyHubSettingsLeaf? = nil, id: UUID = UUID()) {
        self.id = id
        self.group = group
        self.leaf = leaf
    }
}

/// View state consumed directly by `PickyHubSettingsPage`. It names the same
/// scroll anchors rendered by that page, so a route cannot be accepted and
/// silently leave a required disclosure collapsed.
struct PickyHubSettingsNavigationState: Equatable {
    private(set) var expandedDisclosures: Set<PickyHubSettingsDisclosureTarget> = []

    mutating func apply(_ request: PickyHubSettingsNavigationRequest) -> String {
        if let disclosure = request.leaf?.disclosure {
            expandedDisclosures.insert(disclosure)
        }
        return request.leaf?.scrollTargetID ?? request.group.id
    }

    func isExpanded(_ disclosure: PickyHubSettingsDisclosureTarget) -> Bool {
        expandedDisclosures.contains(disclosure)
    }

    mutating func setExpanded(_ disclosure: PickyHubSettingsDisclosureTarget, to isExpanded: Bool) {
        if isExpanded {
            expandedDisclosures.insert(disclosure)
        } else {
            expandedDisclosures.remove(disclosure)
        }
    }
}

struct PickyHubPageScrollResetRequest: Equatable {
    let page: PickyHubPage
    let token: UInt64
}

@MainActor
final class PickyHubNavigator: ObservableObject {
    @Published var selectedPage: PickyHubPage = .conversation
    @Published private(set) var pageScrollResetRequest: PickyHubPageScrollResetRequest?
    @Published var isWindowVisible = false
    private var nextPageScrollResetToken: UInt64 = 0

    var shouldRefreshStatistics: Bool {
        isWindowVisible && (selectedPage == .dashboard || selectedPage == .statistics)
    }
    /// One-shot settings request consumed by the mounted Settings page.
    @Published private(set) var pendingSettingsNavigation: PickyHubSettingsNavigationRequest?

    /// Compatibility projection for existing group-only callers and tests.
    var pendingSettingsGroup: PickyHubSettingsGroup? { pendingSettingsNavigation?.group }
    /// One-shot tab request consumed by the Statistics page.
    @Published var pendingStatisticsTab: PickyHubStatisticsTab?
    /// One-shot scroll target consumed by the Statistics page (mockup anchors
    /// `work-pattern` / `pickle-records`).
    @Published var pendingStatisticsAnchor: PickyHubStatisticsAnchor?

    @Published private(set) var pendingConversationReplyDate: Date?
    /// One-shot request for the inbox page to select this item (`picky://inbox/<id>`, or a dock notice's "open").
    @Published private(set) var pendingInboxItemID: String?

    func showInbox(itemID: String? = nil) {
        pendingInboxItemID = itemID
        selectedPage = .inbox
    }

    @discardableResult
    func consumePendingInboxItemID() -> String? {
        defer { pendingInboxItemID = nil }
        return pendingInboxItemID
    }

    /// The meeting a `picky://meeting/<id>` link asked for, until the meetings page selects it.
    @Published private(set) var pendingMeetingLink: PickyMeetingLinkTarget?

    func showMeeting(_ target: PickyMeetingLinkTarget?) {
        pendingMeetingLink = target
        selectedPage = .meetings
    }

    @discardableResult
    func consumePendingMeetingLink() -> PickyMeetingLinkTarget? {
        defer { pendingMeetingLink = nil }
        return pendingMeetingLink
    }

    func showConversation(replyDate: Date? = nil) {
        pendingConversationReplyDate = replyDate
        selectedPage = .conversation
    }

    @discardableResult
    func consumeConversationReplyTarget() -> Date? {
        defer { pendingConversationReplyDate = nil }
        return pendingConversationReplyDate
    }

    func select(_ page: PickyHubPage) {
        selectedPage = page
        nextPageScrollResetToken &+= 1
        pageScrollResetRequest = PickyHubPageScrollResetRequest(
            page: page,
            token: nextPageScrollResetToken
        )
    }

    func showStatistics(tab: PickyHubStatisticsTab = .rhythm, anchor: PickyHubStatisticsAnchor? = nil) {
        pendingStatisticsTab = tab
        pendingStatisticsAnchor = anchor
        selectedPage = .statistics
    }

    func showSettings(group: PickyHubSettingsGroup, leaf: PickyHubSettingsLeaf? = nil) {
        pendingSettingsNavigation = PickyHubSettingsNavigationRequest(group: group, leaf: leaf)
        selectedPage = .settings
    }

    func consumePendingSettingsNavigation() -> PickyHubSettingsNavigationRequest? {
        defer { pendingSettingsNavigation = nil }
        return pendingSettingsNavigation
    }

    func apply(deepLink: PickyDeepLink) {
        switch deepLink.tab {
        case .status:
            selectedPage = .dashboard
        case .messages:
            selectedPage = .conversation
        case .settings:
            if let leaf = deepLink.settingsLeaf {
                showSettings(group: leaf.group, leaf: leaf)
            } else {
                showSettings(group: deepLink.settingsRoute.map(PickyHubSettingsGroup.hosting) ?? .general)
            }
        case .hub(.inbox):
            showInbox(itemID: deepLink.inboxItemID)
        case .hub(.meetings):
            showMeeting(deepLink.meeting)
        case .hub(let page):
            selectedPage = page
        }
    }
}

enum PickyHubStatisticsAnchor: String {
    case workPattern
    case pickleRecords
    case planLimits

    var tab: PickyHubStatisticsTab { self == .planLimits ? .usage : .rhythm }
}
