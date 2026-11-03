//
//  PickyGithubPullRequestPopoverParts.swift
//  Picky
//
//  Self-contained pieces of the PR popover (`PickyGithubPullRequestPopoverView.swift`): the PR's note field, the button row, the split
//  button's press style, the measuring of the parts that do not scroll, and the placeholder rows shown until the popover's own read
//  answers. The closures the popover's buttons call and the screen height reader are here too.
//  They hold no popover state, so they live apart from the drawing that does.
//

import AppKit
import SwiftUI

/// Grey bars where the rows will be, while the popover's own read has not answered: the box does not jump when they arrive.
struct PickyGithubPlaceholderRows: View {
    let count: Int
    /// A thread row has a location and a preview line; a job row has its name only.
    let twoLines: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            ForEach(0..<count, id: \.self) { index in
                HStack(alignment: .top, spacing: DS.Spacing.space2) {
                    RoundedRectangle(cornerRadius: 2, style: .continuous) // design-token-exception: 12pt skeleton icon; DS radii would turn it into a circle
                        .fill(DS.Colors.surface3)
                        .frame(width: 12, height: 12)
                    VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                        bar(width: index.isMultiple(of: 2) ? 150 : 120)
                        if twoLines { bar(width: index.isMultiple(of: 2) ? 200 : 170) }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .pickyRepeatingPulse(dimmedOpacity: 0.5, halfPeriod: 0.8)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.t("hud.github.pr.checklist.loading"))
    }

    private func bar(width: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: 3, style: .continuous) // design-token-exception: 10pt skeleton text bar; DS radii would turn it into a pill
            .fill(DS.Colors.surface3)
            .frame(width: width, height: 10)
    }
}

/// "이 PR에만 덧붙일 말": one line added to every hand-off of this pull request. Saved when the user presses Return, leaves the field, or
/// stops typing for a moment, and when the popover closes, so nothing typed is lost.
struct PickyGithubNoteField: View {
    let saved: String
    let onCommit: (String) -> Void
    @State private var draft: String
    /// What the Host last had: the draft is sent only when it differs.
    @State private var committed: String
    @FocusState private var isFocused: Bool

    init(saved: String, onCommit: @escaping (String) -> Void) {
        self.saved = saved
        self.onCommit = onCommit
        _draft = State(initialValue: saved)
        _committed = State(initialValue: saved)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack {
                Text(L10n.t("hud.github.pr.follow.note.title"))
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                Spacer(minLength: 0)
                Text(L10n.t("hud.github.pr.follow.note.optional"))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
            }
            TextField("", text: $draft, prompt: Text(L10n.t("hud.github.pr.follow.note.placeholder")).foregroundColor(DS.Colors.textTertiary))
                .textFieldStyle(.plain)
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textPrimary)
                .focused($isFocused)
                .padding(DS.Spacing.space2)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
                .overlay(
                    RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                        .stroke(isFocused ? DS.Colors.accent : DS.Colors.borderSubtle, lineWidth: 1)
                )
                .accessibilityLabel(L10n.t("hud.github.pr.follow.note.title"))
                .onSubmit(commit)
                .onChange(of: draft) { _, text in
                    if PickyGithubResponseStyleLimits.length(text) > PickyGithubResponseStyleLimits.noteMax {
                        draft = PickyGithubResponseStyleLimits.clamp(text, to: PickyGithubResponseStyleLimits.noteMax)
                    }
                }
                .onChange(of: isFocused) { _, focused in
                    if !focused { commit() }
                }
                .onChange(of: saved) { _, newValue in
                    // The Host's own value replaces a draft the user has not changed since the last save.
                    if draft == committed { draft = newValue }
                    committed = newValue
                }
                .task(id: draft) {
                    try? await Task.sleep(for: .milliseconds(700))
                    guard !Task.isCancelled else { return }
                    commit()
                }
                .onDisappear(perform: commit)
        }
    }

    private func commit() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text != committed.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
        committed = text
        onCommit(text)
    }
}

/// Buttons right-aligned side by side, or one under the other when they do not fit the width (a larger font, a longer English label).
struct PickyGithubButtonRow<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DS.Spacing.space2) {
                Spacer(minLength: 0)
                content()
            }
            VStack(alignment: .trailing, spacing: DS.Spacing.space2) {
                content()
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}

/// The press of a split button's left part: a little dimmer while held. A disabled button does not change.
struct PickyGithubSplitPressStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(isEnabled && configuration.isPressed ? 0.7 : 1)
    }
}

/// The height of one part of the popover that does not scroll. The parts add up; the scrolling middle gets what the screen has left.
struct PickyGithubPopoverFixedHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value += nextValue()
    }
}

extension View {
    func githubPopoverMeasuredAsFixedPart() -> some View {
        background(
            GeometryReader { proxy in
                Color.clear.preference(key: PickyGithubPopoverFixedHeightKey.self, value: proxy.size.height)
            }
        )
    }
}

/// Reads the visible height of the screen its window is on. Draws nothing and takes no clicks.
struct PickyGithubPopoverScreenReader: NSViewRepresentable {
    @Binding var visibleHeight: CGFloat?

    func makeNSView(context: Context) -> ScreenReadingView {
        let view = ScreenReadingView()
        view.onScreen = { height in
            // A popover opening is no moment to change the view that is being measured: the next turn of the run loop is.
            DispatchQueue.main.async { if visibleHeight != height { visibleHeight = height } }
        }
        return view
    }

    func updateNSView(_ view: ScreenReadingView, context: Context) {}

    final class ScreenReadingView: NSView {
        var onScreen: ((CGFloat?) -> Void)?

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            onScreen?(window?.screen?.visibleFrame.height)
        }
    }
}

struct PickyGithubPopoverActions {
    var later: () -> Void = {}
    /// The style to hand over with (nil: the PR's own) and a one-off instruction (nil: the style's). Not both.
    var handOff: (String?, String?) -> Void = { _, _ in }
    var showConversation: () -> Void = {}
    var requestReview: (String) -> Void = { _ in }
    /// Method, delete-branch, and the commit the user confirmed: exactly that commit is sent to the Host.
    var merge: (PickyGithubMergeMethod, Bool, String) -> Void = { _, _, _ in }
    var enableAutoMerge: (PickyGithubMergeMethod, String) -> Void = { _, _ in }
    var disableAutoMerge: () -> Void = {}
    var updateBranch: (Bool) -> Void = { _ in }
    /// On or off, the style the PR hands over with, and its note: a nil value stays as it was (a nil switch also keeps a pause), and an
    /// empty note clears it. Only the switch and "다시 시작" send a switch value.
    var setAutoManage: (Bool?, String?, String?) -> Void = { _, _, _ in }
    /// Opens the editor of this response style in Hub > Integrations.
    var editStyle: (String) -> Void = { _ in }
    var openIntegrations: () -> Void = {}
    var openGitHub: () -> Void = {}
    var open: (URL) -> Void = { _ in }
    /// A CI job's page, which may be an external service's.
    var openJob: (URL) -> Void = { _ in }
    var unlink: () -> Void = {}
}
