//
//  PickyWorkProcessPanelView.swift
//  Picky
//
//  The work process side panel: the current request's thinking blocks with
//  its tool calls between them. Opened from the presence line under a
//  running request; a tool line opens that call in the tool call panel.
//

import AppKit
import SwiftUI

struct PickyWorkProcessPanelView: View {
    @ObservedObject var model: PickyWorkProcessPanelModel
    /// Closes the panel and opens the request's calls in the tool history window.
    let onDetach: () -> Void
    let onClose: () -> Void
    @State private var didCopy = false
    /// False once the user scrolls up from the newest item, so new text stops pulling the list down.
    @State private var followsNewest = true

    private static let bottomID = "work-process-bottom"

    var body: some View {
        VStack(spacing: 0) {
            header
            if model.timeline.isEmpty {
                emptyState
            } else {
                list
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(keyboardShortcuts)
        .onExitCommand(perform: onClose)
    }

    private var header: some View {
        HStack(spacing: DS.Spacing.space2) {
            PickyReportSidePanelBackButton()
            Image(systemName: "list.bullet.rectangle")
                .font(PickyHUDTypography.bodySemibold)
                .foregroundStyle(DS.Colors.textSecondary)
                .accessibilityHidden(true)
            Text(L10n.t("hud.workProcess.title"))
                .font(PickyHUDTypography.bodySemibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
            Spacer(minLength: DS.Spacing.space2)
            Button(action: copy) { Image(systemName: didCopy ? "checkmark" : "doc.on.doc") }
                .buttonStyle(PickyReportToolButtonStyle())
                .disabled(model.timeline.isEmpty)
                .help(L10n.t("hud.toolHistory.detail.copyAll"))
                .accessibilityLabel(L10n.t("hud.toolHistory.detail.copyAll"))
            Button(action: onDetach) { Image(systemName: "macwindow") }
                .buttonStyle(PickyReportToolButtonStyle())
                .help(L10n.t("hud.activity.summary.openHistoryWindow"))
                .accessibilityLabel(L10n.t("hud.activity.summary.openHistoryWindow"))
            Button(action: onClose) { Image(systemName: "xmark") }
                .buttonStyle(PickyReportToolButtonStyle())
                .help(L10n.t("hud.report.sidePanel.close"))
                .accessibilityLabel(L10n.t("hud.report.sidePanel.close"))
        }
        .padding(.leading, DS.Spacing.space4)
        .padding(.trailing, DS.Spacing.space2)
        .frame(height: PickyReportChromeMetrics.toolRowHeight)
        .overlay(alignment: .bottom) { PickyReportHairline() }
    }

    private var list: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                    Text(PickyWorkProcessText.summary(model.timeline))
                        .font(PickyHUDTypography.status)
                        .foregroundStyle(DS.Colors.textTertiary)
                    ForEach(model.timeline.items) { item in
                        switch item {
                        case .thought(let thought):
                            PickyWorkProcessThoughtView(thought: thought)
                        case .tools(let run):
                            toolRun(run)
                        }
                    }
                    Text(L10n.t("hud.workProcess.footnote"))
                        .font(PickyHUDTypography.meta)
                        .foregroundStyle(DS.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, DS.Spacing.space1)
                    Color.clear.frame(height: 0).id(Self.bottomID)
                }
                .padding(DS.Spacing.space4)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .pickyInitialBottomScrollAnchor()
            .modifier(PickyWorkProcessFollowTracker(followsNewest: $followsNewest))
            .onAppear { proxy.scrollTo(Self.bottomID, anchor: .bottom) }
            .onChange(of: model.timeline) { _, _ in
                guard followsNewest else { return }
                proxy.scrollTo(Self.bottomID, anchor: .bottom)
            }
        }
    }

    @ViewBuilder private func toolRun(_ run: PickyWorkProcessToolRun) -> some View {
        let folded = PickyWorkProcessTimelinePolicy.folded(run, expanded: model.isExpanded(run))
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            ForEach(folded.leading) { entry in
                PickyWorkProcessToolRow(entry: entry) { model.openCall(entry.id) }
            }
            if folded.hiddenCount > 0 {
                PickyWorkProcessMoreRow(count: folded.hiddenCount) { model.expand(run) }
            }
            if let running = folded.running {
                PickyWorkProcessToolRow(entry: running) { model.openCall(running.id) }
            }
        }
    }

    private var emptyState: some View {
        VStack(spacing: DS.Spacing.space2) {
            Spacer(minLength: 0)
            Text(L10n.t("hud.workProcess.empty.title"))
                .font(PickyHUDTypography.statusSemibold)
                .foregroundStyle(DS.Colors.textSecondary)
            Text(L10n.t("hud.workProcess.empty.body"))
                .font(PickyHUDTypography.status)
                .foregroundStyle(DS.Colors.textTertiary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, DS.Spacing.space6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// Hidden button keeps Cmd-W in the panel's responder chain without taking room.
    private var keyboardShortcuts: some View {
        Button(L10n.t("hud.report.sidePanel.close"), action: onClose)
            .keyboardShortcut("w", modifiers: .command)
            .opacity(0)
            .frame(width: 0, height: 0)
            .accessibilityHidden(true)
    }

    private func copy() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(model.copyText, forType: .string)
        didCopy = true
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.5))
            didCopy = false
        }
    }
}

/// macOS 15 reports scroll geometry: following stops while the user reads above the newest item
/// and resumes when they scroll back down. macOS 14 always follows.
private struct PickyWorkProcessFollowTracker: ViewModifier {
    @Binding var followsNewest: Bool

    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content.onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentOffset.y + geometry.containerSize.height >= geometry.contentSize.height - DS.Spacing.space6
            } action: { _, atBottom in
                if followsNewest != atBottom { followsNewest = atBottom }
            }
        } else {
            content
        }
    }
}

private struct PickyWorkProcessThoughtView: View {
    let thought: PickyWorkProcessThought

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            Text(PickyWorkProcessText.thoughtLabel(thought))
                .font(PickyHUDTypography.statusSemibold)
                .foregroundStyle(thought.isLive ? DS.Colors.accentText : DS.Colors.textSecondary)
            Text(verbatim: thought.text)
                .font(PickyHUDTypography.bodyCompact)
                .foregroundStyle(DS.Colors.textSecondary)
                .lineSpacing(DS.Spacing.space1 / 2)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, DS.Spacing.space3)
                .overlay(alignment: .leading) {
                    Rectangle()
                        .fill(thought.isLive ? DS.Colors.accentText.opacity(0.6) : DS.Colors.borderSubtle)
                        .frame(width: 2)
                }
        }
        .accessibilityElement(children: .combine)
    }
}

/// One tool call of the request. Clicking it opens the call in the tool call panel.
private struct PickyWorkProcessToolRow: View {
    let entry: PickyToolHistoryEntry
    let action: () -> Void

    private var isRunning: Bool { entry.status == .running }

    var body: some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space2) {
                PickyToolHistoryStatusIcon(status: entry.status)
                Text(PickyToolHistoryPresentation.displayName(for: entry))
                    .font(PickyHUDTypography.statusMonospacedMedium)
                    .foregroundStyle(DS.Colors.textSecondary)
                    .lineLimit(1)
                    .fixedSize()
                Text(PickyToolHistoryPresentation.title(for: entry))
                    .font(PickyHUDTypography.status)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: DS.Spacing.space1)
                if isRunning {
                    Text(L10n.t("hud.conversation.status.running"))
                        .font(PickyHUDTypography.statusSemibold)
                        .foregroundStyle(DS.Colors.accentText)
                        .fixedSize()
                } else if let duration = PickyToolHistoryPresentation.durationText(milliseconds: entry.durationMs) {
                    Text(duration)
                        .font(PickyHUDTypography.metaMonospacedMedium)
                        .foregroundStyle(DS.Colors.textTertiary)
                        .fixedSize()
                }
                Image(systemName: "chevron.right")
                    .font(PickyHUDTypography.meta)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .fill(isRunning ? DS.Colors.accentSubtle.opacity(0.6) : DS.Colors.surface2.opacity(0.7))
            )
            .overlay(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .stroke(isRunning ? DS.Colors.accentText.opacity(0.45) : .clear, lineWidth: 0.5)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(PickyToolHistoryPresentation.title(for: entry))
        .accessibilityHint(L10n.t("hud.toolCall.row.hint"))
    }
}

/// The calls a folded run hides; clicking it shows them in place.
private struct PickyWorkProcessMoreRow: View {
    let count: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: "ellipsis")
                    .font(PickyHUDTypography.status)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .accessibilityHidden(true)
                Text(L10n.t("hud.workProcess.moreTools", Int64(count)))
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundStyle(DS.Colors.textSecondary)
                Spacer(minLength: 0)
                Image(systemName: "chevron.down")
                    .font(PickyHUDTypography.meta)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .fill(DS.Colors.surface2.opacity(0.7))
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
