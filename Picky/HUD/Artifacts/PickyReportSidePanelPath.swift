//
//  PickyReportSidePanelPath.swift
//  Picky
//
//  The side panel's path: what a document opened inside the panel stacks on,
//  and the back button every panel header shows while there is somewhere to
//  return to. Features open documents; the panel decides whether they stack
//  and draws the way back (design/PRINCIPLES.md, navigation continuity).
//

import SwiftUI

/// One document the side panel shows.
@MainActor
enum PickyReportSidePanelPage {
    case report(PickyReportDocument)
    case toolCalls(PickyToolCallPanelModel)
    case workProcess(PickyWorkProcessPanelModel)

    var sessionID: String {
        switch self {
        case .report(let document): document.sessionID
        case .toolCalls(let model): model.sessionID
        case .workProcess(let model): model.sessionID
        }
    }

    var documentID: String {
        switch self {
        case .report(let document): document.id
        case .toolCalls(let model): model.documentID
        case .workProcess(let model): model.documentID
        }
    }

    /// Identity of the page's view. Reports share one id because the panel has one report viewer.
    var viewID: String {
        switch self {
        case .report: "report"
        case .toolCalls(let model): "tool-calls:\(ObjectIdentifier(model).hashValue)"
        case .workProcess(let model): "work-process:\(ObjectIdentifier(model).hashValue)"
        }
    }

    /// The name the back button gives this page when it is the one to return to.
    var backTitle: String {
        switch self {
        case .report(let document): document.title
        case .toolCalls(let model):
            model.selectedEntry.map { PickyToolHistoryPresentation.displayName(for: $0) } ?? ""
        case .workProcess: L10n.t("hud.workProcess.title")
        }
    }

    var isReport: Bool {
        if case .report = self { true } else { false }
    }

    func isSame(as other: PickyReportSidePanelPage) -> Bool {
        switch (self, other) {
        case let (.report(a), .report(b)): a.id == b.id
        case let (.toolCalls(a), .toolCalls(b)): a === b
        case let (.workProcess(a), .workProcess(b)): a === b
        default: false
        }
    }
}

/// Where a document was opened from, which decides whether it stacks.
enum PickyReportSidePanelOrigin: Equatable {
    /// From the conversation or anywhere outside the panel: the panel starts a new path.
    case outside
    /// From the document the panel shows: the new one goes on top, and Back returns to it.
    case panel
}

/// Back to the page under the top one, given to the panel's headers.
struct PickyReportSidePanelBackAction {
    let destinationTitle: String
    let perform: () -> Void
}

extension EnvironmentValues {
    /// Set while the side panel's path holds more than one page.
    @Entry var pickyReportSidePanelBack: PickyReportSidePanelBackAction?
}

/// The leading button of a side panel header. Draws nothing while there is nowhere to go back to,
/// so a header places it once and the panel decides when it shows.
struct PickyReportSidePanelBackButton: View {
    @Environment(\.pickyReportSidePanelBack) private var back

    var body: some View {
        if let back {
            Button(action: back.perform) { Image(systemName: "chevron.left") }
                .buttonStyle(PickyReportToolButtonStyle())
                .help(back.destinationTitle.isEmpty
                      ? L10n.t("hud.report.sidePanel.backHelp")
                      : L10n.t("hud.report.sidePanel.backToHelp", back.destinationTitle))
                .accessibilityLabel(back.destinationTitle.isEmpty
                                    ? L10n.t("hud.report.sidePanel.back")
                                    : L10n.t("hud.report.sidePanel.backTo", back.destinationTitle))
        }
    }
}
