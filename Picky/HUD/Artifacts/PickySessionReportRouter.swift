import Foundation

/// Decides where a Pickle report opens. It shows message reports in the HUD
/// side panel when the panel can host them, and otherwise opens a tab in the
/// Pickle's report window. The Markdown copy under GeneratedReports is written
/// off the main actor by `persist(_:)`: the viewer renders from memory and only
/// "Show in Finder" needs the file, while a slow `rename(2)` once held the main
/// thread for over ten seconds (2026-10-29 stall report).
/// The session view model keeps the lookups and error reporting.
@MainActor
final class PickySessionReportRouter {
    /// HUD side panel for reports. Wired by the app to the HUD overlay; when it
    /// is nil or cannot place the panel, reports open as Pickle windows.
    weak var sidePanelHost: PickyReportSidePanelHosting?
    private let presenter: PickyReportPresenting
    private let directory: URL

    init(presenter: PickyReportPresenting, directory: URL) {
        self.presenter = presenter
        self.directory = directory
    }

    /// Closes the side panel when it already shows `documentID`, so opening the
    /// same message twice toggles the panel. Returns whether it closed.
    func dismissIfPresented(_ documentID: String) -> Bool {
        guard let host = sidePanelHost, host.presentedReportDocumentID == documentID else { return false }
        host.dismissReport()
        return true
    }

    func messageDocument(_ message: PickySessionMessage, sessionID: String, markdown: String) -> PickyReportDocument {
        let (_, fileNamePrefix) = PickyGeneratedReportNaming.descriptor(for: message)
        return makeDocument(
            id: PickyReportDocumentID.message(sessionID: sessionID, messageID: message.id),
            sessionID: sessionID,
            title: PickyGeneratedReportNaming.documentTitle(for: message),
            fileName: "\(fileNamePrefix)-\(PickyGeneratedReportNaming.fileComponent(message.id)).md",
            markdown: markdown
        )
    }

    func subagentRunDocument(
        _ run: PickySubagentRun,
        invocationID: String,
        sessionID: String,
        markdown: String
    ) -> PickyReportDocument {
        let runIdentity = PickyGeneratedReportNaming.fileComponent(invocationID)
        return makeDocument(
            id: PickyReportDocumentID.subagentRun(sessionID: sessionID, invocationID: invocationID, runId: run.runId),
            sessionID: sessionID,
            title: L10n.t("hud.report.document.subagentResponse", run.agent, Int64(run.runId)),
            fileName: "subagent-run-\(runIdentity)-\(run.runId).md",
            markdown: markdown
        )
    }

    /// Side panel first; the Pickle's report window when the panel cannot be placed.
    /// When the card is on screen but has no room beside it, the window says why
    /// it opened instead of the panel.
    func present(_ document: PickyReportDocument, pickleTitle: String?, layout: PickyDockLayout) throws {
        switch sidePanelHost?.presentReport(document) {
        case .presented:
            return
        case .noRoom:
            try openWindow(document, pickleTitle: pickleTitle, layout: layout, notice: .noRoomBesideCard)
        case .noCard, nil:
            try openWindow(document, pickleTitle: pickleTitle, layout: layout)
        }
    }

    /// Moves the side panel's document into its Pickle's report window.
    func detach(_ document: PickyReportDocument, pickleTitle: String?, layout: PickyDockLayout) throws {
        sidePanelHost?.dismissReport()
        try openWindow(document, pickleTitle: pickleTitle, layout: layout)
    }

    func openWindow(
        _ document: PickyReportDocument,
        pickleTitle: String?,
        layout: PickyDockLayout,
        notice: PickyReportWindowNotice? = nil
    ) throws {
        let identity = PickyReportPickleIdentity.resolve(
            sessionTitle: pickleTitle ?? document.title,
            sessionID: document.sessionID,
            layout: layout
        )
        try presenter.openReport(document, identity: identity, notice: notice)
    }

    /// Writes the document's Markdown copy to GeneratedReports without blocking
    /// the main actor.
    func persist(_ document: PickyReportDocument) async throws {
        let directory = directory
        let fileURL = document.fileURL
        let markdown = document.markdown
        try await Task.detached(priority: .userInitiated) {
            try Self.write(markdown, to: fileURL, creating: directory)
        }.value
    }

    nonisolated private static func write(_ markdown: String, to fileURL: URL, creating directory: URL) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try markdown.write(to: fileURL, atomically: true, encoding: .utf8)
    }

    private func makeDocument(
        id: String,
        sessionID: String,
        title: String,
        fileName: String,
        markdown: String
    ) -> PickyReportDocument {
        let fileURL = directory.appendingPathComponent(fileName, isDirectory: false)
        return PickyReportDocument(
            id: id,
            sessionID: sessionID,
            title: title,
            summary: PickyReportDocumentNaming.summary(markdown: markdown),
            fileURL: fileURL,
            markdown: markdown
        )
    }
}
