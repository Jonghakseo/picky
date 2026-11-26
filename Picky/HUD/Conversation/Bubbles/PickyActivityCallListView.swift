//
//  PickyActivityCallListView.swift
//  Picky
//
//  The tool calls of one activity block, one line each, under the open
//  activity summary. A line opens that call in the side panel beside the
//  card; the line the panel shows stays marked.
//

import SwiftUI

/// Where an activity block's calls come from and what opening one does.
struct PickyActivityCallSource {
    let sessionID: String
    let toolStore: PickySessionToolStore
    let scope: PickyToolHistoryScope
    let workingDirectory: String?
    let onOpen: (String) -> Void
}

extension PickyActivityCallSource {
    /// The calls between the turn's request and the summary `activity`, the same
    /// slice the tool history window opens for it.
    init(activity: PickySessionMessage, in group: PickyTurnGroup, sessionID: String, workingDirectory: String?,
         toolStore: PickySessionToolStore, commands: any PickySessionCommands) {
        let scope = PickyToolHistoryScopePolicy.agentActivity(
            messageID: activity.id,
            messages: [group.userMessage].compactMap { $0 } + [activity]
        )
        self.init(sessionID: sessionID, toolStore: toolStore, scope: scope, workingDirectory: workingDirectory,
                  onOpen: { [weak commands] toolCallID in
                      commands?.openToolCall(sessionID: sessionID, messageID: activity.id, toolCallID: toolCallID)
                  })
    }
}

struct PickyActivityCallListView: View {
    let source: PickyActivityCallSource
    /// Opens the block in the tool history window.
    var onOpenHistory: (() -> Void)?
    /// Shown when the block's calls are not in the store, such as calls recorded without a start time.
    let fallback: AnyView
    @ObservedObject private var panel = PickyReportSidePanelState.shared
    @State private var showsAll = false

    static let collapsedLimit = 12

    private var calls: [PickyToolActivity] {
        guard case let .loaded(tools) = source.toolStore.toolsState else { return [] }
        return tools.filter { PickyToolHistoryRenderer.matches(scope: source.scope, tool: $0) }
    }

    var body: some View {
        let calls = calls
        if calls.isEmpty {
            fallback
        } else {
            let shown = showsAll ? calls : Array(calls.prefix(Self.collapsedLimit))
            VStack(alignment: .leading, spacing: 0) {
                ForEach(shown, id: \.toolCallId) { call in
                    PickyActivityCallRow(
                        call: call,
                        workingDirectory: source.workingDirectory,
                        isPresented: panel.presentedDocumentID
                            == PickyReportDocumentID.toolCall(sessionID: source.sessionID, toolCallID: call.toolCallId),
                        onOpen: { source.onOpen(call.toolCallId) }
                    )
                    .equatable()
                }
                if calls.count > shown.count {
                    footerButton(L10n.t("hud.activity.summary.showMore", Int64(calls.count - shown.count)), tone: DS.Colors.accentText) {
                        showsAll = true
                    }
                }
                if let onOpenHistory {
                    footerButton(L10n.t("hud.activity.summary.openHistoryWindow"), symbol: "macwindow", tone: DS.Colors.textTertiary, action: onOpenHistory)
                }
            }
            .padding(.leading, DS.Spacing.space3)
        }
    }

    private func footerButton(_ title: String, symbol: String? = nil, tone: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space1) {
                if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
                Text(title)
            }
            .font(PickyHUDTypography.status)
            .foregroundStyle(tone)
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
    }
}

/// One call: what it was, where, and how it ended. Built from the previews the
/// session keeps, so the list draws without reading the session file.
struct PickyActivityCallRow: View, Equatable {
    let call: PickyToolActivity
    let workingDirectory: String?
    let isPresented: Bool
    let onOpen: () -> Void

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.call == rhs.call && lhs.workingDirectory == rhs.workingDirectory && lhs.isPresented == rhs.isPresented
    }

    private var status: PickyToolHistoryStatus { PickyToolHistoryRenderer.entry(from: call, index: 0).status }

    var body: some View {
        let card = PickyToolCallCard.build(
            name: call.name, arguments: call.argsPreview, result: call.resultPreview,
            details: nil, failed: status == .failed, workingDirectory: workingDirectory
        )
        let title = PickyToolCallCardText.title(card.title)
        Button(action: onOpen) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                Image(systemName: symbol(card))
                    .font(PickyHUDTypography.status)
                    .foregroundStyle(iconTint)
                    .frame(width: PickyHUDTypography.Size.supporting)
                    .accessibilityHidden(true)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                        titleText(title).fixedSize()
                        if let context = card.context {
                            Text(context)
                                .font(PickyHUDTypography.status)
                                .foregroundStyle(DS.Colors.textTertiary)
                                .lineLimit(1)
                                .truncationMode(.head)
                                .frame(minWidth: PickyHUDTypography.Size.status * 6, alignment: .leading)
                        }
                    }
                    titleText(title)
                }
                Spacer(minLength: DS.Spacing.space2)
                trailing.fixedSize()
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1)
            .background(isPresented ? DS.Colors.accentSubtle : Color.clear)
            .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .help(title)
        .accessibilityLabel([title, statusLabel].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint(L10n.t("hud.toolCall.row.hint"))
        .accessibilityAddTraits(isPresented ? .isSelected : [])
    }

    private func titleText(_ title: String) -> some View {
        Text(title)
            .font(PickyHUDTypography.status)
            .foregroundStyle(isPresented || status == .failed ? DS.Colors.textPrimary : DS.Colors.textSecondary)
            .lineLimit(1)
            .truncationMode(.tail)
    }

    private func symbol(_ card: PickyToolCallCard) -> String {
        switch status {
        case .failed: "xmark.circle"
        case .running: "ellipsis.circle"
        case .succeeded: PickyToolCallCardText.symbol(card.icon)
        }
    }

    private var iconTint: Color {
        switch status {
        case .failed: DS.Colors.destructiveText
        case .running: DS.Colors.info
        case .succeeded: isPresented ? DS.Colors.accentText : DS.Colors.textTertiary
        }
    }

    @ViewBuilder private var trailing: some View {
        switch status {
        case .failed:
            Text(L10n.t("hud.conversation.status.failed"))
                .font(PickyHUDTypography.status)
                .foregroundStyle(DS.Colors.destructiveText)
        case .running:
            Text(L10n.t("hud.conversation.status.running"))
                .font(PickyHUDTypography.status)
                .foregroundStyle(DS.Colors.info)
        case .succeeded:
            // Sub-second calls are most of a block; their times are noise in a list.
            if let ms = call.durationMs, ms >= 1_000,
               let duration = PickyToolHistoryPresentation.durationText(milliseconds: ms) {
                Text(duration)
                    .font(PickyHUDTypography.supportingMonospaced)
                    .foregroundStyle(DS.Colors.textTertiary)
            }
        }
    }

    private var statusLabel: String? {
        switch status {
        case .failed: L10n.t("hud.conversation.status.failed")
        case .running: L10n.t("hud.conversation.status.running")
        case .succeeded: nil
        }
    }
}
