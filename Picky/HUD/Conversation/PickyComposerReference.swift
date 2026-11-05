//
//  PickyComposerReference.swift
//  Picky
//
//  A `picky://` link the user pasted, kept as a chip in the composer's attachment row instead of as raw text. The message
//  still carries the link itself: it is appended on its own line like an attached file's path, so the agent, the Host, and
//  `picky meeting-*` read the same text as before. A sent bubble draws those trailing lines as reference lines again.
//

import Combine
import Foundation

enum PickyComposerReference: Equatable {
    case meeting(id: String, atMs: Int?)
    case inboxItem(id: String)
    case hubPage(PickyHubPage)
    case settings(PickyHubSettingsGroup)

    /// The reference `text` names when it is exactly one link the app opens. A link inside a sentence, a legacy
    /// `picky://panel/...` link, and any path the app does not know stay text.
    init?(link text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.range(of: "picky://", options: [.caseInsensitive, .anchored]) != nil,
              trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              let url = URL(string: trimmed),
              let link = PickyDeepLink(url: url) else { return nil }
        if let meeting = link.meeting {
            self = .meeting(id: meeting.meetingID, atMs: meeting.atMs)
            return
        }
        if let id = link.inboxItemID {
            self = .inboxItem(id: id)
            return
        }
        switch link.tab {
        case .hub(let page):
            self = .hubPage(page)
        case .settings:
            guard let route = link.settingsRoute else { return nil }
            self = route == .index ? .hubPage(.settings) : .settings(PickyHubSettingsGroup.hosting(route))
        case .status, .messages:
            return nil
        }
    }

    /// The link to keep as a chip for a paste into a composer holding `draft`, or nil to paste the text as usual.
    /// A `!` shell command or a `/` slash command takes its arguments from the text, so a link pasted there stays text.
    static func chipLink(forPasted pasted: String, draft: String) -> String? {
        let leading = draft.drop { $0.isWhitespace || $0.isNewline }
        guard !leading.hasPrefix("!"), !leading.hasPrefix("/") else { return nil }
        let link = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
        return PickyComposerReference(link: link) == nil ? nil : link
    }
}

/// A reference line found at the end of a sent message.
struct PickyMessageReferenceLink: Identifiable, Equatable {
    let id: Int
    let link: String
    let reference: PickyComposerReference
}

enum PickyMessageReferenceText {
    /// The text a user bubble shows and the reference links the composer appended after it.
    ///
    /// The composer appends attachments one per line after the draft, files and references in the order they were
    /// added. Only that trailing block is read: each line is a recognized link or an absolute file path. Link lines leave
    /// the text; path lines stay, as they always have. A link the user typed inside the text is never taken out.
    static func split(_ text: String) -> (body: String, links: [PickyMessageReferenceLink]) {
        guard text.range(of: "picky://", options: .caseInsensitive) != nil else { return (text, []) }
        var lines = text.components(separatedBy: "\n")
        while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty { lines.removeLast() }
        var start = lines.count
        while start > 0 {
            let line = lines[start - 1].trimmingCharacters(in: .whitespaces)
            guard PickyComposerReference(link: line) != nil || line.hasPrefix("/") else { break }
            start -= 1
        }
        var links: [PickyMessageReferenceLink] = []
        var kept = Array(lines[..<start])
        for line in lines[start...] {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let reference = PickyComposerReference(link: trimmed) {
                links.append(PickyMessageReferenceLink(id: links.count, link: trimmed, reference: reference))
            } else {
                kept.append(line)
            }
        }
        guard !links.isEmpty else { return (text, []) }
        let body = kept.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return (body, links)
    }
}

/// What a reference chip or line shows. The icon is the destination page's Hub sidebar icon; a page or settings link,
/// which names a screen rather than an item, adds a dimmed path before its name.
struct PickyComposerReferencePresentation: Equatable {
    let systemImage: String
    let prefix: String?
    let title: String
    let detail: String?
    /// False when the meeting or inbox item is not in the app's list (deleted, or not loaded yet).
    let isResolved: Bool

    /// One line for tooltips, accessibility, and the sent bubble's reference line.
    var label: String {
        [prefix.map { "\($0) \u{203A}" }, title, detail].compactMap { $0 }.joined(separator: " ")
    }
}

extension PickyComposerReference {
    @MainActor
    func presentation(titles: PickyReferenceTitles) -> PickyComposerReferencePresentation {
        switch self {
        case let .meeting(id, atMs):
            let title = titles.meetingTitle(id: id)
            return .init(systemImage: PickyHubPage.meetings.systemImage, prefix: nil,
                         title: title ?? PickyHubPage.meetings.title,
                         detail: atMs.map { PickyHubMeetingsPresentation.clock(milliseconds: $0) },
                         isResolved: title != nil)
        case let .inboxItem(id):
            let title = titles.inboxItemTitle(id: id)
            return .init(systemImage: PickyHubPage.inbox.systemImage, prefix: nil,
                         title: title ?? PickyHubPage.inbox.title, detail: nil, isResolved: title != nil)
        case let .hubPage(page):
            // "Hub" is the product name of the window and stays untranslated.
            return .init(systemImage: page.systemImage, prefix: "Hub", title: page.title, detail: nil, isResolved: true)
        case let .settings(group):
            return .init(systemImage: PickyHubPage.settings.systemImage, prefix: PickyHubPage.settings.title,
                         title: L10n.t("hub.settings.group.\(group.rawValue).title"), detail: nil, isResolved: true)
        }
    }
}

/// Meeting and inbox item titles by id, for reference chips and lines outside the Hub. The app wires the stores once
/// at launch; views that draw references observe this object, so a title appears as soon as its list loads.
@MainActor
final class PickyReferenceTitles: ObservableObject {
    static let shared = PickyReferenceTitles()

    @Published private(set) var meetings: [String: String]
    @Published private(set) var inboxItems: [String: String]
    private var isConfigured = false

    init(meetings: [String: String] = [:], inboxItems: [String: String] = [:]) {
        self.meetings = meetings
        self.inboxItems = inboxItems
    }

    func configure(meetings meetingStore: PickyMeetingStore, inbox inboxStore: PickyInboxStore) {
        guard !isConfigured else { return }
        isConfigured = true
        meetingStore.$meetings
            .map { Self.titles($0.map { ($0.id, $0.title) }) }
            .removeDuplicates()
            .assign(to: &$meetings)
        inboxStore.$items
            .map { Self.titles($0.map { ($0.id, $0.title) }) }
            .removeDuplicates()
            .assign(to: &$inboxItems)
    }

    func meetingTitle(id: String) -> String? { meetings[id] }
    func inboxItemTitle(id: String) -> String? { inboxItems[id] }

    private static func titles(_ pairs: [(String, String)]) -> [String: String] {
        Dictionary(pairs.filter { !$0.1.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty },
                   uniquingKeysWith: { first, _ in first })
    }
}
