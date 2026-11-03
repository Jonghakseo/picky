//
//  PickyHubGithubCard.swift
//  Picky
//
//  The GitHub card in the services grid of Hub > Integrations (docs/github-connector-plan.md 4). It is not one of the
//  daemon's connectors: the Host finds or downloads `gh`, runs the device login, and keeps the "PR 지켜보기" switch, and
//  `PickyGithubConnectorStore` carries that state here. There is no disconnect button on purpose: signing out is `gh`'s
//  business, and Picky logging it out would also end the Pickles' own GitHub work.
//

import AppKit
import SwiftUI

/// The card bound to the app's GitHub store.
struct PickyHubGithubCard: View {
    @ObservedObject var store: PickyGithubConnectorStore
    /// The response styles listed under the switch.
    @ObservedObject var styles: PickyGithubResponseStyleStore
    /// The pull requests the Host follows. Nil where the card has none to list (renders).
    var pullRequests: PickyGithubPullRequestStore?
    /// A Pickle's name, nil when it is gone from this Mac: its pull request is not listed.
    var pickleTitle: (String) -> String? = { _ in nil }
    var onOpenPickle: (String) -> Void = { _ in }
    /// Opens the editor of a response style (nil: a new one) on the Hub's modal host.
    var onEditStyle: (String?) -> Void = { _ in }

    var body: some View {
        PickyHubGithubCardContent(
            presentation: store.presentation(now: Date()),
            followedRows: followedRows,
            styleRows: styles.styles.map(PickyHubGithubStyleRow.make),
            onAction: perform,
            onWatchingChange: { store.setWatching($0) },
            onOpenPickle: onOpenPickle,
            onEditStyle: { onEditStyle($0) },
            onAddStyle: { onEditStyle(nil) }
        )
        .task { store.refresh() }
        // The popover's "편집" asks for an editor and opens this page: the request waits here until the card shows.
        .onAppear(perform: openRequestedEditor)
        .onChange(of: styles.editorRequest) { _, _ in openRequestedEditor() }
        // The user may have signed in or out in a terminal while Picky was in the background.
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            store.refresh()
        }
    }

    private func openRequestedEditor() {
        guard let target = styles.takeEditorRequest() else { return }
        switch target {
        case .style(let id): onEditStyle(id)
        case .newStyle: onEditStyle(nil)
        }
    }

    private var followedRows: [PickyHubGithubFollowedRow] {
        (pullRequests?.followedRows ?? []).compactMap { row in
            pickleTitle(row.sessionID).map { PickyHubGithubFollowedRow.make(row, pickleTitle: $0) }
        }
    }

    private func perform(_ action: PickyGithubCardPresentation.Action) {
        switch action {
        case .prepare, .retryInstall: store.install()
        case .cancelInstall: store.cancelInstall()
        case .login: store.login()
        case .cancelLogin: store.cancelLogin()
        case .copyCodeAndOpen: store.copyCodeAndOpen()
        case .addScopes: store.addScopes()
        case .recheck: store.refresh(force: true)
        }
    }
}

/// The card's drawing, from a presentation. No store, so a render or a test can show any state.
struct PickyHubGithubCardContent: View {
    let presentation: PickyGithubCardPresentation
    /// The Pickles that follow a pull request; listed while the "PR 지켜보기" switch is on.
    var followedRows: [PickyHubGithubFollowedRow] = []
    /// The response styles, listed under the switch while it is on.
    var styleRows: [PickyHubGithubStyleRow] = []
    var onAction: (PickyGithubCardPresentation.Action) -> Void = { _ in }
    var onWatchingChange: (Bool) -> Void = { _ in }
    var onOpenPickle: (String) -> Void = { _ in }
    var onEditStyle: (String) -> Void = { _ in }
    var onAddStyle: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Text("hub.github.summary")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, PickyHubTheme.Spacing.field)
            if let install = presentation.install { installProgress(install).padding(.top, PickyHubTheme.Spacing.field) }
            if let panel = presentation.codePanel { codePanel(panel).padding(.top, PickyHubTheme.Spacing.field) }
            if let status = presentation.statusLine {
                PickyHubInlineStatus(tone: status.tone, message: status.message)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }
            if let watching = presentation.watching {
                watchToggle(isOn: watching).padding(.top, PickyHubTheme.Spacing.field)
                if watching, !styleRows.isEmpty {
                    responseStyles.padding(.top, PickyHubTheme.Spacing.field)
                }
                if watching, !followedRows.isEmpty {
                    followedPullRequests.padding(.top, PickyHubTheme.Spacing.field)
                }
            }
            if !presentation.actions.isEmpty {
                Spacer(minLength: PickyHubTheme.Spacing.field)
                actions.padding(.top, PickyHubTheme.Spacing.field)
            }
            if let tool = presentation.toolLine {
                Text(verbatim: tool)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: Self.title))
    }

    static let title = "GitHub"

    private var header: some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
            Image("github-logo")
                .renderingMode(.original)
                .resizable()
                .scaledToFit()
                .frame(width: 22, height: 22)
                .frame(width: 34, height: 34)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).fill(Color.white))
                .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).stroke(Color.black.opacity(0.12), lineWidth: 1))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: Self.title)
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                if let label = presentation.stateLabel {
                    PickyHubConnectorStateLabel(label: label)
                } else {
                    Text("hub.github.meta")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
    }

    private func installProgress(_ install: PickyGithubCardPresentation.Install) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Group {
                if let fraction = install.fraction {
                    ProgressView(value: fraction)
                } else {
                    ProgressView()
                }
            }
            .progressViewStyle(.linear)
            .tint(PickyHubTheme.Colors.action)
            Text(verbatim: install.text)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
        }
        .accessibilityElement(children: .combine)
    }

    private func codePanel(_ panel: PickyGithubCardPresentation.CodePanel) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("hub.github.code.title")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            if let code = panel.code {
                Text(verbatim: code)
                    .pickyFont(size: 26, weight: .semibold, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .kerning(2)
                    .pickyHubSelectableText()
            } else {
                Text("hub.github.code.waiting")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            // One tick a second, only while the panel is on screen.
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text(verbatim: L10n.t(
                    panel.purpose == .scopes ? "hub.github.code.remaining.scopes" : "hub.github.code.remaining.login",
                    PickyGithubCardPresentation.remainingText(until: panel.expiresAt, now: context.date)
                ))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas)
        .accessibilityElement(children: .contain)
    }

    private func watchToggle(isOn: Bool) -> some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: 2) {
                Text("hub.github.watch.title")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text("hub.github.watch.detail")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Toggle(L10n.t("hub.github.watch.title"), isOn: Binding(get: { isOn }, set: onWatchingChange))
                .labelsHidden()
                .toggleStyle(.switch)
                .tint(PickyHubTheme.Colors.action)
        }
    }

    /// "대응 방식": the instructions a Pickle can be handed new activity with, the default marked. A row opens its editor.
    private var responseStyles: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text("hub.github.styles.title")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Text("hub.github.styles.detail")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 6) {
                ForEach(styleRows) { row in
                    PickyHubGithubStyleRowButton(row: row) { onEditStyle(row.id) }
                }
            }
            .padding(.top, PickyHubTheme.Spacing.related + 2)
            PickyHubButton(title: "hub.github.styles.add", role: .secondary, systemImage: "plus", action: onAddStyle)
                .padding(.top, PickyHubTheme.Spacing.related + 2)
        }
    }

    /// A row for each Pickle that follows a pull request. Pressing a row opens that Pickle.
    private var followedPullRequests: some View {
        PickyHubGithubFollowedList(rows: followedRows, onOpenPickle: onOpenPickle)
    }

    private var actions: some View {
        PickyHubWrappingHStack(spacing: PickyHubTheme.Spacing.related) {
            ForEach(presentation.actions, id: \.action.titleKey) { button in
                PickyHubButton(
                    title: button.action.titleKey,
                    role: button.action.role,
                    systemImage: button.action.systemImage,
                    isBusy: button.isBusy,
                    isEnabled: button.isEnabled && !button.isBusy,
                    action: { onAction(button.action) }
                )
                .accessibilityLabel(Text(L10n.t("hub.connectors.action.accessibility", Self.title, L10n.t(button.action.titleKey))))
            }
        }
    }
}

/// The followed list under the switch. Two rows and half of the third show at once and the rest scroll inside the card, so a long
/// list does not push the card's other controls away; the cut row tells the list scrolls. The height comes from a real row, so the
/// cut stays at half a row with a larger text size.
private struct PickyHubGithubFollowedList: View {
    let rows: [PickyHubGithubFollowedRow]
    let onOpenPickle: (String) -> Void
    @State private var rowHeight: CGFloat = 0

    private static let rowsBeforeScrolling = 2
    private static let spacing: CGFloat = 6
    /// The focus ring draws outside the row; the scroll view would clip it at its edges without this room.
    private static let ringRoom = PickyHubTheme.focusRingOffset + PickyHubTheme.focusRingWidth

    var body: some View {
        VStack(alignment: .leading, spacing: Self.spacing) {
            Text(L10n.t("hub.github.followed.heading", Int64(rows.count)))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityAddTraits(.isHeader)
            if rows.count > Self.rowsBeforeScrolling {
                ScrollView(.vertical) {
                    rowStack.padding(Self.ringRoom)
                }
                .padding(-Self.ringRoom)
                .frame(height: viewportHeight)
            } else {
                rowStack
            }
        }
    }

    /// The layout height. The scroll view itself reaches `ringRoom` past it at the top and bottom (the negative padding), and its
    /// content starts `ringRoom` down, so the rows show from this frame's top edge to `ringRoom` below its bottom edge.
    private var viewportHeight: CGFloat {
        let row = rowHeight > 0 ? rowHeight : 46
        return row * 2.5 + Self.spacing * 2 - Self.ringRoom
    }

    private var rowStack: some View {
        VStack(alignment: .leading, spacing: Self.spacing) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                let button = PickyHubGithubFollowedRowButton(row: row) { onOpenPickle(row.sessionID) }
                if index == 0 {
                    button.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { rowHeight = $0 }
                } else {
                    button
                }
            }
        }
    }
}

/// One response style of the card's list: its name (the default marked), its instruction on one line, and a pencil. Pressing it opens the
/// editor; the row answers the pointer and the keyboard like the followed rows beside it.
private struct PickyHubGithubStyleRowButton: View {
    let row: PickyHubGithubStyleRow
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(verbatim: row.name)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            .lineLimit(1)
                        if row.isDefault { PickyHubBadgePill(text: L10n.t("hub.github.styles.default")) }
                    }
                    Text(verbatim: row.preview)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 6)
                Image(systemName: "pencil")
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space2)
            .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.canvas))
            .overlay(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .stroke(isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.borderSoft, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .help(row.accessibilityLabel)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(row.accessibilityLabel)
        .accessibilityValue(row.accessibilityValue)
    }
}

/// One row of the followed list. Pressing it opens the Pickle; the row answers the pointer and the keyboard like the other pressable
/// rows of this page (press style, a border in the action color while hovered, a focus ring).
private struct PickyHubGithubFollowedRowButton: View {
    let row: PickyHubGithubFollowedRow
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            HStack(alignment: .center, spacing: 8) {
                Image(systemName: "arrow.triangle.pull")
                    .pickyFont(size: 12, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: "#\(row.number) \(row.title)")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Text(verbatim: row.detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 6)
                HStack(spacing: 4) {
                    if row.hasUnreadActivity {
                        Circle().fill(DS.Colors.accent).frame(width: 6, height: 6).accessibilityHidden(true)
                    }
                    Image(systemName: row.status.symbol)
                        .pickyFont(size: 11, weight: .medium)
                        .foregroundColor(color(row.status.tone))
                        .accessibilityHidden(true)
                    Text(verbatim: row.status.text)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                }
                .fixedSize()
            }
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space2)
            .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.canvas))
            .overlay(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .stroke(isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.borderSoft, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(row.accessibilityLabel)
        .accessibilityHint(L10n.t("hub.github.followed.row.hint"))
    }

    private func color(_ tone: PickyHubGithubFollowedRow.Tone) -> Color {
        switch tone {
        case .neutral: PickyHubTheme.Colors.textTertiary
        case .warning: PickyHubTheme.Colors.warning
        case .success: PickyHubTheme.Colors.success
        }
    }
}
