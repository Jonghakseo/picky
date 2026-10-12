//
//  PickyReviewFind.swift
//  Picky
//
//  ⌘F in the review window. Searches every line of the changes, collapsed
//  files included, or the open file, and matches like the report viewer's
//  search. It is its own object so typing a query redraws the find bar and
//  the line cells, never the toolbar or the sidebar.
//

import AppKit
import Combine
import SwiftUI

@MainActor
final class PickyReviewFindModel: ObservableObject {
    struct Line {
        let key: PickyReviewTextLineKey
        let text: String
    }

    struct Match: Equatable {
        let key: PickyReviewTextLineKey
        let range: NSRange
    }

    /// Enough to step through; a query this common is better narrowed.
    static let matchLimit = 5_000

    @Published private(set) var isPresented = false
    @Published private(set) var query = ""
    @Published private(set) var matches: [Match] = []
    @Published private(set) var currentIndex: Int?
    /// More matches exist than `matchLimit`.
    @Published private(set) var isCapped = false
    /// Changes when the current match should be scrolled into view.
    @Published private(set) var revealToken = 0
    /// Changes when the find field should take focus (⌘F while the bar is open).
    @Published private(set) var focusToken = 0
    /// Changes whenever the drawn highlights do.
    private(set) var version = 0
    /// Text selected within one line, the query ⌘F starts with.
    var selectionSeed: String?

    private var rangesByKey: [PickyReviewTextLineKey: [NSRange]] = [:]
    private var lines: () -> [Line] = { [] }

    var currentMatch: Match? {
        guard let currentIndex, matches.indices.contains(currentIndex) else { return nil }
        return matches[currentIndex]
    }

    func ranges(for key: PickyReviewTextLineKey) -> [NSRange] { rangesByKey[key] ?? [] }

    func currentRange(for key: PickyReviewTextLineKey) -> NSRange? {
        guard let currentMatch, currentMatch.key == key else { return nil }
        return currentMatch.range
    }

    /// Where the searched lines come from. The store sets it once.
    func setSource(_ lines: @escaping () -> [Line]) {
        self.lines = lines
    }

    /// The searched content changed: another diff, layout, viewer, or file.
    /// Matches follow without scrolling the viewer.
    func sourceChanged() {
        guard isPresented, !term.isEmpty else { return }
        let previous = currentMatch
        search()
        if let previous, let index = matches.firstIndex(of: previous) { currentIndex = index }
    }

    /// Opens the bar, starting from the text selected in one line, or puts
    /// the cursor back in the field when it is already open.
    func present() {
        if !isPresented {
            isPresented = true
            if let seed = selectionSeed, !seed.isEmpty { query = seed }
            search()
            if currentMatch != nil { revealToken += 1 }
        }
        focusToken += 1
    }

    func dismiss() {
        guard isPresented else { return }
        isPresented = false
        query = ""
        clear()
    }

    func update(query next: String) {
        guard next != query else { return }
        query = next
        search()
        if currentMatch != nil { revealToken += 1 }
    }

    func selectNext() { step(by: 1) }
    func selectPrevious() { step(by: -1) }

    private func step(by delta: Int) {
        guard !matches.isEmpty else { return }
        let from = currentIndex ?? (delta > 0 ? -1 : 0)
        currentIndex = (from + delta + matches.count) % matches.count
        version += 1
        revealToken += 1
    }

    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func search() {
        let term = term
        guard !term.isEmpty else {
            clear()
            return
        }
        var found: [Match] = []
        var byKey: [PickyReviewTextLineKey: [NSRange]] = [:]
        var capped = false
        lines: for line in lines() {
            let text = line.text as NSString
            var rest = NSRange(location: 0, length: text.length)
            while rest.length > 0 {
                let range = text.range(of: term, options: .caseInsensitive, range: rest, locale: .current)
                guard range.location != NSNotFound, range.length > 0 else { break }
                guard found.count < Self.matchLimit else {
                    capped = true
                    break lines
                }
                found.append(Match(key: line.key, range: range))
                byKey[line.key, default: []].append(range)
                rest = NSRange(location: NSMaxRange(range), length: text.length - NSMaxRange(range))
            }
        }
        matches = found
        rangesByKey = byKey
        isCapped = capped
        currentIndex = found.isEmpty ? nil : 0
        version += 1
    }

    private func clear() {
        matches = []
        rangesByKey = [:]
        isCapped = false
        currentIndex = nil
        version += 1
    }
}

/// The find bar over the viewer: the report viewer's search controls.
/// Return and Shift-Return step through matches; Escape closes it.
struct PickyReviewFindBar: View {
    @ObservedObject var find: PickyReviewFindModel
    let mode: PickyReviewMode
    @FocusState private var isFieldFocused: Bool

    var body: some View {
        if find.isPresented {
            VStack(spacing: 0) {
                HStack(spacing: DS.Spacing.space2) {
                    TextField(L10n.t(mode == .files ? "hud.review.find.placeholder.file" : "hud.review.find.placeholder.changes"), text: Binding(
                        get: { find.query },
                        set: { find.update(query: $0) }
                    ))
                    .textFieldStyle(.roundedBorder)
                    .font(PickyHUDTypography.supporting)
                    .focused($isFieldFocused)
                    .accessibilityLabel(L10n.t("hud.review.find.field.accessibilityLabel"))
                    .onKeyPress { press in
                        guard press.key == .return else { return .ignored }
                        if press.modifiers.contains(.shift) {
                            find.selectPrevious()
                        } else {
                            find.selectNext()
                        }
                        return .handled
                    }
                    .onExitCommand { find.dismiss() }

                    Text(countLabel)
                        .font(PickyHUDTypography.status)
                        .foregroundStyle(DS.Colors.textSecondary)
                        .monospacedDigit()
                        .frame(minWidth: DS.Spacing.space8 + DS.Spacing.space3, alignment: .trailing)

                    Button { find.selectPrevious() } label: {
                        Image(systemName: "chevron.up")
                    }
                    .buttonStyle(.borderless)
                    .disabled(find.matches.isEmpty)
                    .help(L10n.t("hud.report.search.previous"))
                    .accessibilityLabel(L10n.t("hud.report.search.previous"))

                    Button { find.selectNext() } label: {
                        Image(systemName: "chevron.down")
                    }
                    .buttonStyle(.borderless)
                    .disabled(find.matches.isEmpty)
                    .help(L10n.t("hud.report.search.next"))
                    .accessibilityLabel(L10n.t("hud.report.search.next"))

                    Button { find.dismiss() } label: {
                        Image(systemName: "xmark")
                    }
                    .buttonStyle(.borderless)
                    .help(L10n.t("hud.report.search.close"))
                    .accessibilityLabel(L10n.t("hud.report.search.close"))
                }
                .padding(.horizontal, DS.Spacing.space4)
                .padding(.vertical, DS.Spacing.space2)
                .background(DS.Colors.surface2)
                Divider()
            }
            .onAppear { isFieldFocused = true }
            .onChange(of: find.focusToken) { _, _ in isFieldFocused = true }
        }
    }

    private var countLabel: String {
        let current = Int64((find.currentIndex ?? -1) + 1)
        let total = Int64(find.matches.count)
        return L10n.t(find.isCapped ? "hud.review.find.matchCount.capped" : "hud.report.search.matchCount", current, total)
    }
}

/// ⌘F, ⌘G, and Shift-⌘G anywhere in the review window. Hidden buttons keep
/// native key-equivalent routing without taking toolbar space.
struct PickyReviewFindShortcuts: View {
    let find: PickyReviewFindModel

    var body: some View {
        ZStack {
            Button(L10n.t("hud.review.find")) { find.present() }
                .keyboardShortcut("f", modifiers: .command)
            Button(L10n.t("hud.report.search.next")) { find.selectNext() }
                .keyboardShortcut("g", modifiers: .command)
            Button(L10n.t("hud.report.search.previous")) { find.selectPrevious() }
                .keyboardShortcut("g", modifiers: [.command, .shift])
        }
        .opacity(0)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
    }
}
