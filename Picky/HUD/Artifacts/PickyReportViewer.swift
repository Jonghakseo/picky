//
//  PickyReportViewer.swift
//  Picky
//
//  In-app Markdown report viewer for Picky session artifacts.
//

import AppKit
import Combine
import Foundation
import SwiftUI

private struct PickyReportBlockPosition: Equatable {
    let id: String
    let minY: CGFloat
    let isHeading: Bool
}

private struct PickyReportBlockPositionPreferenceKey: PreferenceKey {
    static var defaultValue: [PickyReportBlockPosition] = []

    static func reduce(value: inout [PickyReportBlockPosition], nextValue: () -> [PickyReportBlockPosition]) {
        value.append(contentsOf: nextValue())
    }
}

private enum PickyReportScrollCoordinateSpace {
    static let name = "PickyReportScrollCoordinateSpace"
}

private enum PickyReportScrollTarget {
    static let documentTop = "report-document-top"
}

struct PickyMarkdownReportView: View {
    let blocks: [PickyReportBlockPresentation]
    /// Multiplier applied to every font size in this view. 1.0 maps to the report's
    /// readable defaults; ⌘+ / ⌘- on the report panel update the model and re-render
    /// this view at the new scale.
    var fontScale: Double = 1.0
    var matchingBlockIDs: Set<String> = []
    var currentMatchID: String?
    /// Global app font scale (⌘+ / ⌘- when no detached panel has focus). Composed
    /// multiplicatively with the per-panel `fontScale` so a user who set the app
    /// to 110% and the panel to 130% sees 143% on the report body. Declared as an
    /// `@Environment` value so the view re-renders the moment the root container
    /// publishes a new app scale.
    @Environment(\.pickyAppFontScale) private var appFontScale
    private let renderer = PickyReportMarkdownRenderer()
    /// Width of the content column, measured from the enclosing scroll view so
    /// tables can size their columns to the text they hold and spend any slack
    /// on the columns that actually need it instead of a fixed per-column floor.
    @State private var containerWidth: CGFloat = 0
    /// Mermaid blocks the reader switched to source text, by block id.
    @State private var revealedDiagramBlockIDs: Set<String> = []

    /// Body copy size at scale 1.0. Bumped from the original 13.5pt because users
    /// reported the dense report column was hard to read at default macOS Retina
    /// scaling. Heading sizes derive from this so the type ladder stays balanced.
    private static let bodyBaseSize: CGFloat = 15
    private static let codeBaseSize: CGFloat = 14
    /// Readable measure for prose blocks (~45-75 characters at the base body size).
    /// Tables and code may bleed wider; the whole column centers in the viewer.
    private static let textColumnMaxWidth: CGFloat = 720
    private static let bodyLineSpacing: CGFloat = 6
    private static let tableCellLineSpacing: CGFloat = 4
    private static let slowTableWidthLogThreshold: TimeInterval = 0.05

    var body: some View {
        // Spacing is per-pair rather than a uniform stack gap, so a heading
        // detaches from the section above it and binds to the prose below.
        // See `PickyMarkdownBlockSpacing`.
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.element.id) { index, presentation in
                reportBlockView(presentation)
                    .padding(.top, scaled(topGap(at: index)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .center)
        .background(
            GeometryReader { proxy in
                Color.clear
                    .onAppear { containerWidth = proxy.size.width }
                    .onChange(of: proxy.size.width) { _, newValue in containerWidth = newValue }
            }
        )
        .textSelection(.enabled)
    }

    private func topGap(at index: Int) -> CGFloat {
        guard index > 0 else { return 0 }
        return PickyMarkdownBlockSpacing.gap(
            from: Self.spacingKind(for: blocks[index - 1].block),
            to: Self.spacingKind(for: blocks[index].block),
            metrics: PickyMarkdownBlockSpacing.report
        )
    }

    private static func spacingKind(
        for block: PickyReportMarkdownRenderer.Block
    ) -> PickyMarkdownBlockSpacing.Kind {
        switch block {
        case .heading: .heading
        case .paragraph, .quote: .paragraph
        case .bullet: .bullet
        case .table, .codeBlock, .mermaid: .embedded
        }
    }

    private func reportBlockView(_ presentation: PickyReportBlockPresentation) -> some View {
        blockView(presentation.block, id: presentation.id)
            .id(presentation.id)
            .background {
                GeometryReader { proxy in
                    Color.clear.preference(
                        key: PickyReportBlockPositionPreferenceKey.self,
                        value: [
                            PickyReportBlockPosition(
                                id: presentation.id,
                                minY: proxy.frame(in: .named(PickyReportScrollCoordinateSpace.name)).minY.rounded(),
                                isHeading: isHeading(presentation.block)
                            ),
                        ]
                    )
                }
            }
            .background(highlightBackground(for: presentation.id))
    }

    @ViewBuilder
    private func highlightBackground(for id: String) -> some View {
        if id == currentMatchID {
            RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                .fill(DS.Colors.warning.opacity(0.16))
        } else if matchingBlockIDs.contains(id) {
            RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                .fill(DS.Colors.accentSubtle)
        }
    }

    private func isHeading(_ block: PickyReportMarkdownRenderer.Block) -> Bool {
        if case .heading = block { return true }
        return false
    }

    @ViewBuilder
    private func blockView(_ block: PickyReportMarkdownRenderer.Block, id: String) -> some View {
        switch block {
        case .heading(let level, let text):
            Text(styledInline(text, baseColor: DS.Colors.textPrimary))
                .font(font(forHeadingLevel: level))
                .fontWeight(level == 1 ? .semibold : .medium)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: scaled(Self.textColumnMaxWidth), alignment: .leading)
        case .paragraph(let text):
            Text(styledInline(text))
                .font(.system(size: scaled(Self.bodyBaseSize), weight: .regular, design: .default))
                .lineSpacing(scaled(Self.bodyLineSpacing))
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: scaled(Self.textColumnMaxWidth), alignment: .leading)
        case .bullet(let text):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("•")
                    .font(.system(size: scaled(Self.bodyBaseSize), weight: .semibold))
                    .foregroundStyle(DS.Colors.textSecondary)
                Text(styledInline(text))
                    .font(.system(size: scaled(Self.bodyBaseSize), weight: .regular, design: .default))
                    .lineSpacing(scaled(Self.bodyLineSpacing))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: scaled(Self.textColumnMaxWidth), alignment: .leading)
        case .quote(let text):
            HStack(alignment: .top, spacing: scaled(12)) {
                Rectangle()
                    .fill(DS.Colors.borderStrong)
                    .frame(width: 3)
                Text(styledInline(text, baseColor: DS.Colors.textSecondary))
                    .font(.system(size: scaled(Self.bodyBaseSize), weight: .regular, design: .default)) // design-token-exception: report prose follows the report's own zoom, like its paragraphs
                    .lineSpacing(scaled(Self.bodyLineSpacing))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: scaled(Self.textColumnMaxWidth), alignment: .leading)
        case .table(let headers, let rows, _):
            tableView(headers: headers, rows: rows)
        case .codeBlock(let text):
            codeBlockView(text)
        case .mermaid(let source):
            if let layout = PickyMermaidLayoutEngine.shared.layout(for: source) {
                // Diagrams may run wider than the prose column; they center in
                // the viewer and scroll horizontally once the viewer is narrower.
                PickyMermaidReportBlock(
                    source: source,
                    layout: layout,
                    scale: scaled(1),
                    showsSource: revealedDiagramBlockIDs.contains(id),
                    onToggleSource: {
                        if revealedDiagramBlockIDs.contains(id) {
                            revealedDiagramBlockIDs.remove(id)
                        } else {
                            revealedDiagramBlockIDs.insert(id)
                        }
                    }
                )
            } else {
                codeBlockView(source)
            }
        }
    }

    private func codeBlockView(_ text: String) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Text(text.isEmpty ? " " : text)
                .font(.system(size: scaled(Self.codeBaseSize), weight: .regular, design: .monospaced))
                .foregroundStyle(DS.Colors.codeText)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(DS.Colors.surface2, in: RoundedRectangle(cornerRadius: DS.CornerRadius.extraLarge, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: DS.CornerRadius.extraLarge, style: .continuous)
                .stroke(DS.Colors.borderSubtle, lineWidth: 1)
        )
        .frame(maxWidth: scaled(Self.textColumnMaxWidth), alignment: .leading)
    }

    private func tableView(headers: [String], rows: [[String]]) -> some View {
        let widths = tableColumnWidths(headers: headers, rows: rows, availableWidth: containerWidth)
        let tableWidth = widths.reduce(0, +)
        return ScrollView(.horizontal, showsIndicators: true) {
            VStack(alignment: .leading, spacing: 0) {
                tableRow(headers, widths: widths, isHeader: true, isAlternate: false)
                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    tableRow(row, widths: widths, isHeader: false, isAlternate: index % 2 == 1)
                }
            }
            .background(DS.Colors.surface1, in: RoundedRectangle(cornerRadius: DS.CornerRadius.extraLarge, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: DS.CornerRadius.extraLarge, style: .continuous)
                    .stroke(DS.Colors.borderSubtle, lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.extraLarge, style: .continuous))
        }
        .frame(maxWidth: max(tableWidth, 1), alignment: .leading)
    }

    private func tableRow(_ cells: [String], widths: [CGFloat], isHeader: Bool, isAlternate: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(Array(cells.enumerated()), id: \.offset) { index, cell in
                Text(styledInline(
                    cell.isEmpty ? " " : cell,
                    baseColor: isHeader ? DS.Colors.textPrimary : DS.Colors.textBody
                ))
                    .font(.system(size: scaled(Self.bodyBaseSize - 1), weight: isHeader ? .semibold : .regular, design: .default))
                    .lineSpacing(scaled(Self.tableCellLineSpacing))
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .frame(width: widths[index], alignment: .topLeading)
            }
        }
        .background { rowBackground(isHeader: isHeader, isAlternate: isAlternate) }
        .overlay(alignment: .bottom) { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 0.5) }
        .overlay(alignment: .topLeading) {
            GeometryReader { _ in
                ForEach(Array(tableSeparatorOffsets(widths: widths).enumerated()), id: \.offset) { _, offset in
                    Rectangle()
                        .fill(DS.Colors.borderSubtle)
                        .frame(width: 0.5)
                        .offset(x: offset)
                }
            }
            .allowsHitTesting(false)
        }
    }

    private func rowBackground(isHeader: Bool, isAlternate: Bool) -> Color {
        if isHeader { return DS.Colors.surface3.opacity(0.72) }
        return DS.Colors.surface2.opacity(isAlternate ? 0.18 : 0.45)
    }

    /// Content-driven column widths. Each column is measured against the widest
    /// single-line cell it holds (capped so a long cell wraps instead of
    /// stretching the table). When the table is narrower than the available
    /// width, clipped columns may grow toward their natural width — but only up
    /// to what their content needs and a hard growth cap, so the table never
    /// stretches to absorb window slack it cannot use for readability.
    private func tableColumnWidths(headers: [String], rows: [[String]], availableWidth: CGFloat) -> [CGFloat] {
        let startedAt = Date()
        let widths = computeTableColumnWidths(headers: headers, rows: rows, availableWidth: availableWidth)
        let elapsed = Date().timeIntervalSince(startedAt)
        if elapsed >= Self.slowTableWidthLogThreshold {
            PickyLog.noticeRateLimited(
                .markdown,
                key: "markdown.report.table-widths",
                cooldown: 5,
                prefix: "🧾 Picky markdown —",
                message: "report table widths slow durationMs=\(Self.milliseconds(elapsed)) columns=\(headers.count) rows=\(rows.count) availableWidth=\(Int(availableWidth.rounded()))"
            )
        }
        return widths
    }

    private func computeTableColumnWidths(headers: [String], rows: [[String]], availableWidth: CGFloat) -> [CGFloat] {
        let columnCount = headers.count
        guard columnCount > 0 else { return [] }
        let horizontalPadding: CGFloat = 20
        let maxColumnWidth = scaled(360)
        let minColumnWidth = scaled(44)
        let bodyFont = NSFont.systemFont(ofSize: scaled(Self.bodyBaseSize - 1))
        let headerFont = NSFont.systemFont(ofSize: scaled(Self.bodyBaseSize - 1), weight: .semibold)

        func textWidth(_ text: String, font: NSFont) -> CGFloat {
            let content = text.isEmpty ? " " : text
            return content.components(separatedBy: "\n").reduce(CGFloat(0)) { widest, line in
                max(widest, (line as NSString).size(withAttributes: [.font: font]).width)
            }
        }

        var uncapped = [CGFloat](repeating: 0, count: columnCount)
        for column in 0..<columnCount {
            var widest = textWidth(headers[column], font: headerFont)
            for row in rows where column < row.count {
                widest = max(widest, textWidth(row[column], font: bodyFont))
            }
            uncapped[column] = ceil(widest) + horizontalPadding
        }

        let capped = uncapped.map { min(max($0, minColumnWidth), maxColumnWidth) }
        let total = capped.reduce(0, +)
        guard availableWidth > total else { return capped }

        let growthCap = maxColumnWidth * 1.5
        let desire = zip(uncapped, capped).map { min(max($0 - $1, 0), max(growthCap - $1, 0)) }
        let desireTotal = desire.reduce(0, +)
        guard desireTotal > 0 else { return capped }
        let extra = min(availableWidth - total, desireTotal)
        return zip(capped, desire).map { $0 + extra * ($1 / desireTotal) }
    }

    private static func milliseconds(_ interval: TimeInterval) -> Int {
        max(0, Int((interval * 1_000).rounded()))
    }

    private func tableSeparatorOffsets(widths: [CGFloat]) -> [CGFloat] {
        var offsets: [CGFloat] = []
        var runningWidth: CGFloat = 0
        for width in widths.dropLast() {
            runningWidth += width
            offsets.append(runningWidth)
        }
        return offsets
    }

    /// Projects inline markdown intents onto concrete colors and fonts.
    ///
    /// Two things the plain parsed `AttributedString` did not carry: inline
    /// `code` was indistinguishable from prose, and bold shared the body's
    /// dimmed color so emphasis rested on weight alone. Assigning bold the
    /// brighter `textPrimary` against a `textBody` baseline gives emphasis a
    /// second axis, which matters because model replies lean on bold heavily.
    private func styledInline(
        _ text: String,
        baseColor: Color = DS.Colors.textBody,
        emphasisColor: Color = DS.Colors.textPrimary
    ) -> AttributedString {
        var attributed = renderer.inlineAttributedString(for: text)
        // Ranges are collected up front because mutating the string while
        // iterating its `runs` view is not allowed. Attribute-only merges keep
        // the collected indices valid.
        let runs = attributed.runs.map { ($0.range, $0.inlinePresentationIntent, $0.link != nil) }
        for (range, intent, isLink) in runs {
            var container = AttributeContainer()
            if isLink {
                container.foregroundColor = DS.Colors.accentText
            } else if intent?.contains(.code) == true {
                container.font = .system(
                    size: scaled(Self.bodyBaseSize - 1),
                    weight: .regular,
                    design: .monospaced
                )
                container.foregroundColor = DS.Colors.codeText
            } else if intent?.contains(.stronglyEmphasized) == true {
                container.foregroundColor = emphasisColor
            } else {
                container.foregroundColor = baseColor
            }
            attributed[range].mergeAttributes(container)
        }
        return attributed
    }

    private func font(forHeadingLevel level: Int) -> Font {
        switch level {
        case 1: .system(size: scaled(26), weight: .semibold, design: .rounded)
        case 2: .system(size: scaled(20), weight: .semibold, design: .rounded)
        case 3: .system(size: scaled(17), weight: .semibold, design: .rounded)
        default: .system(size: scaled(15.5), weight: .semibold, design: .rounded)
        }
    }

    private func scaled(_ size: CGFloat) -> CGFloat {
        size * CGFloat(fontScale) * appFontScale
    }
}

@MainActor
protocol PickyReportPresenting: AnyObject {
    /// Opens `document` as a tab in its Pickle's report window, creating the
    /// window when the Pickle has none. `notice` says why the window opened
    /// instead of the side panel; the window shows it for a few seconds.
    func openReport(_ document: PickyReportDocument, identity: PickyReportPickleIdentity, notice: PickyReportWindowNotice?) throws
}

/// Window-scoped persistence hook so each open report panel can write its zoom
/// level back to the shared settings file the moment the user taps ⌘+ / ⌘-.
/// The presenter wires this to a real `PickySettingsStore`; tests can substitute
/// a no-op closure.
@MainActor
struct PickyMarkdownReportFontScalePersister {
    let load: () -> Double
    let save: (Double) -> Void
}

/// Shared report-viewer preference hook. The latest explicit outline toggle is
/// restored by subsequently opened report panels, including after app relaunch.
@MainActor
struct PickyReportOutlineVisibilityPersister {
    let load: () -> Bool
    let save: (Bool) -> Void
}

@MainActor
final class PickyReportViewerPresenter: PickyReportPresenting {
    static let shared = PickyReportViewerPresenter()

    private struct ReportRecord {
        let panel: NSPanel
        let windowModel: PickyReportWindowModel
        let delegate: PickyReportPanelDelegate
        // Held strongly so the underlying NotificationCenter observers stay
        // alive for the panel's lifetime. Dropping the autosaver tears down
        // observation; never hand it out by reference.
        let frameAutosaver: PickyDetachedPanelFrameAutosaver
        let frameObservers: [NSObjectProtocol]
    }

    /// One window per Pickle; each message opens as a tab inside it.
    private var records: [String: ReportRecord] = [:]
    /// Last frame of each Pickle's window during this app run, so a reopened
    /// Pickle window comes back where the user left it instead of stacking on
    /// another Pickle's window.
    private var lastFramesBySessionID: [String: NSRect] = [:]
    /// Held by the presenter for the lifetime of the app once `configure(appearanceStore:)`
    /// runs from `CompanionAppDelegate`. The fallback default keeps unit tests and
    /// previews working without crashing if `configure` was never called.
    private var appearanceStore = PickyAppearanceStore()
    /// Global app font scale shared with the rest of the UI surface so the report
    /// header chrome (header buttons, title) scales together with the HUD/Companion
    /// when the user hits ⌘+ / ⌘-. The per-panel `fontScale` on `PickyReportViewerModel`
    /// still layers on top for fine-grained zoom of the markdown body.
    private var fontScaleStore = PickyAppFontScaleStore()
    /// Shared settings store used to load/persist the markdown report zoom level.
    /// Falls back to the default settings location for tests and previews.
    private var settingsStore = PickySettingsStore()
    private var settingsPersistence = PickySettingsPersistenceCoordinator.shared()
    /// Opens the Pickle's card in the HUD. Wired at startup to the overlay manager.
    var onOpenPickle: ((String) -> Void)?

    private init() {}

    /// Wires the live appearance store so the report panel flips with the rest of
    /// the app. Called once from `CompanionAppDelegate` at startup.
    func configure(
        appearanceStore: PickyAppearanceStore,
        fontScaleStore: PickyAppFontScaleStore,
        settingsStore: PickySettingsStore = PickySettingsStore()
    ) {
        self.appearanceStore = appearanceStore
        self.fontScaleStore = fontScaleStore
        self.settingsStore = settingsStore
        self.settingsPersistence = .shared(for: settingsStore)
    }

    var appearance: PickyAppearanceStore { appearanceStore }
    var fontScale: PickyAppFontScaleStore { fontScaleStore }

    func openReport(_ document: PickyReportDocument, identity: PickyReportPickleIdentity, notice: PickyReportWindowNotice?) throws {
        if let existing = records[document.sessionID] {
            existing.windowModel.open(document, identity: identity)
            if let notice { existing.windowModel.showNotice(notice) }
            existing.panel.title = L10n.t("hud.report.windowTitle", identity.title)
            NSApp.activate(ignoringOtherApps: true)
            existing.panel.orderFrontRegardless()
            existing.panel.makeKey()
            return
        }

        let sessionID = document.sessionID
        let windowModel = PickyReportWindowModel(
            document: document,
            identity: identity,
            viewer: makeViewerModel(for: document)
        )
        if let notice { windowModel.showNotice(notice) }
        let panel = PickyReportPanel(
            contentRect: targetFrame(),
            styleMask: [.titled, .closable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        panel.title = L10n.t("hud.report.windowTitle", identity.title)
        // The Pickle name and tools render inside the title bar row instead.
        panel.titleVisibility = .hidden
        panel.isMovableByWindowBackground = true
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.isExcludedFromWindowsMenu = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.titlebarAppearsTransparent = true
        // An empty compact toolbar gives the title bar the 38pt row the Pickle
        // identity and tools sit in, with the window buttons centered on it.
        let toolbar = NSToolbar(identifier: "PickyReportWindowToolbar")
        toolbar.showsBaselineSeparator = false
        panel.toolbar = toolbar
        panel.toolbarStyle = .unifiedCompact
        panel.backgroundColor = PickyAppearancePanelChrome.windowBackground()
        panel.minSize = NSSize(width: 620, height: 420)
        // Persist the panel's user-moved frame across launches through
        // PickySettingsStore. Replaces NSWindow.setFrameAutosaveName, which
        // is single-instance and silently no-ops on every report panel after
        // the first when several messages are open as reports simultaneously.
        // The autosaver applies the saved frame to the panel before the
        // window is shown and writes the latest frame back on every move/resize.
        let frameAutosaver = PickyDetachedPanelFrameAutosaver(
            panel: panel,
            persister: PickyDetachedPanelFramePersister.backed(by: settingsStore, kind: .reportViewer)
        )
        let initialFrame = PickyReportWindowPlacement.initialFrame(
            base: panel.frame,
            remembered: lastFramesBySessionID[sessionID],
            occupied: records.values.map(\.panel.frame)
        )
        panel.setFrame(panel.constrainFrameRect(initialFrame, to: nil), display: false)
        lastFramesBySessionID[sessionID] = panel.frame

        let rootView = PickyAppFontScaleRoot(store: fontScaleStore) {
            PickyReportWindowRootView(
                windowModel: windowModel,
                onOpenPickle: { [weak self] in self?.onOpenPickle?(sessionID) },
                onCloseLastTab: { [weak panel] in panel?.performClose(nil) }
            )
            .environmentObject(self.appearanceStore)
            .modifier(PickyPreferredColorSchemeModifier(store: self.appearanceStore))
        }
        let hostingView = NSHostingView(rootView: LocalizedHostingRoot { rootView })
        hostingView.frame = NSRect(origin: .zero, size: panel.frame.size)
        hostingView.autoresizingMask = [.width, .height]
        panel.contentView = hostingView

        let delegate = PickyReportPanelDelegate { [weak self] in
            self?.records.removeValue(forKey: sessionID)
        }
        panel.delegate = delegate
        let center = NotificationCenter.default
        let rememberFrame: @Sendable (Notification) -> Void = { [weak self, weak panel] _ in
            MainActor.assumeIsolated {
                guard let panel else { return }
                self?.lastFramesBySessionID[sessionID] = panel.frame
            }
        }
        let frameObservers = [
            center.addObserver(forName: NSWindow.didMoveNotification, object: panel, queue: .main, using: rememberFrame),
            center.addObserver(forName: NSWindow.didResizeNotification, object: panel, queue: .main, using: rememberFrame),
        ]
        records[sessionID] = ReportRecord(
            panel: panel,
            windowModel: windowModel,
            delegate: delegate,
            frameAutosaver: frameAutosaver,
            frameObservers: frameObservers
        )
        NSApp.activate(ignoringOtherApps: true)
        panel.orderFrontRegardless()
        panel.makeKey()
    }

    func makeViewerModel(for document: PickyReportDocument) -> PickyReportViewerModel {
        PickyReportViewerModel(
            title: document.tabTitle,
            fileURL: document.fileURL,
            markdown: document.markdown,
            fontScalePersister: makeFontScalePersister(),
            outlineVisibilityPersister: makeOutlineVisibilityPersister()
        )
    }

    private func makeFontScalePersister() -> PickyMarkdownReportFontScalePersister {
        let store = settingsStore
        let persistence = settingsPersistence
        return PickyMarkdownReportFontScalePersister(
            load: { store.load().fontScales.markdownReport },
            save: { newScale in
                persistence.enqueue { $0.fontScales.markdownReport = PickyFontScales.clamped(newScale) }
            }
        )
    }

    private func makeOutlineVisibilityPersister() -> PickyReportOutlineVisibilityPersister {
        let store = settingsStore
        let persistence = settingsPersistence
        return PickyReportOutlineVisibilityPersister(
            load: { store.load().reportViewerOutlinePresented },
            save: { isPresented in
                persistence.enqueue { $0.reportViewerOutlinePresented = isPresented }
            }
        )
    }

    private func targetFrame() -> NSRect {
        let screen = NSScreen.main ?? NSScreen.screens.first
        let visibleFrame = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1200, height: 800)
        let width = min(CGFloat(860), visibleFrame.width - 48)
        let height = min(CGFloat(680), visibleFrame.height - 48)
        return NSRect(
            x: visibleFrame.maxX - width - 24,
            y: visibleFrame.maxY - height - 24,
            width: width,
            height: height
        )
    }
}

/// Where a Pickle's report window opens. A window the Pickle had earlier in
/// this run returns to its frame; otherwise the saved frame cascades until it
/// no longer sits exactly on another open report window.
enum PickyReportWindowPlacement {
    static let cascadeOffset: CGFloat = 28
    static let samePositionTolerance: CGFloat = 4

    static func initialFrame(base: NSRect, remembered: NSRect?, occupied: [NSRect]) -> NSRect {
        if let remembered { return remembered }
        var frame = base
        for _ in 0..<occupied.count where occupied.contains(where: { overlapsOrigin($0, frame) }) {
            frame = frame.offsetBy(dx: cascadeOffset, dy: -cascadeOffset)
        }
        return frame
    }

    private static func overlapsOrigin(_ lhs: NSRect, _ rhs: NSRect) -> Bool {
        abs(lhs.minX - rhs.minX) <= samePositionTolerance && abs(lhs.maxY - rhs.maxY) <= samePositionTolerance
    }
}

/// Tabs of one Pickle's report window. The viewer model always shows the
/// selected tab, so zoom and outline preferences carry across tabs.
@MainActor
final class PickyReportWindowModel: ObservableObject {
    @Published private(set) var tabs: [PickyReportDocument]
    @Published private(set) var selectedID: String?
    @Published private(set) var identity: PickyReportPickleIdentity
    let viewer: PickyReportViewerModel

    /// Why the window opened instead of the side panel, shown for a few seconds.
    @Published private(set) var notice: PickyReportWindowNotice?
    private var noticeDismissTask: Task<Void, Never>?
    /// How long the notice stays, the same as the HUD's toasts.
    static let noticeDuration: Duration = .nanoseconds(Int64(PickyHUDArchiveUndoToastPolicy.durationNanoseconds))

    init(document: PickyReportDocument, identity: PickyReportPickleIdentity, viewer: PickyReportViewerModel) {
        self.tabs = [document]
        self.selectedID = document.id
        self.identity = identity
        self.viewer = viewer
    }

    /// Adds the tab or refreshes the existing one, then selects it.
    func open(_ document: PickyReportDocument, identity: PickyReportPickleIdentity) {
        if self.identity != identity { self.identity = identity }
        if let index = tabs.firstIndex(where: { $0.id == document.id }) {
            tabs[index] = document
        } else {
            tabs.append(document)
        }
        show(document)
    }

    func select(_ id: String) {
        guard id != selectedID, let document = tabs.first(where: { $0.id == id }) else { return }
        show(document)
    }

    /// Removes a tab and selects its neighbor. Returns true when none remain.
    @discardableResult
    func close(_ id: String) -> Bool {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return tabs.isEmpty }
        tabs.remove(at: index)
        guard !tabs.isEmpty else {
            selectedID = nil
            return true
        }
        if selectedID == id {
            show(tabs[max(0, index - 1)])
        }
        return false
    }

    private func show(_ document: PickyReportDocument) {
        selectedID = document.id
        viewer.update(title: document.tabTitle, fileURL: document.fileURL, markdown: document.markdown)
    }

    /// Shows `notice` and hides it after `noticeDuration`. A newer notice restarts the clock.
    func showNotice(_ notice: PickyReportWindowNotice, duration: Duration = PickyReportWindowModel.noticeDuration) {
        noticeDismissTask?.cancel()
        self.notice = notice
        noticeDismissTask = Task { [weak self] in
            try? await Task.sleep(for: duration)
            guard !Task.isCancelled else { return }
            self?.dismissNotice()
        }
    }

    func dismissNotice() {
        noticeDismissTask?.cancel()
        noticeDismissTask = nil
        notice = nil
    }
}

struct PickyReportWindowRootView: View {
    @ObservedObject var windowModel: PickyReportWindowModel
    let onOpenPickle: () -> Void
    let onCloseLastTab: () -> Void

    var body: some View {
        PickyReportViewerWindowView(
            model: windowModel.viewer,
            chrome: .window(PickyReportWindowChrome(
                identity: windowModel.identity,
                tabs: windowModel.tabs.map { .init(id: $0.id, title: $0.tabTitle) },
                selectedID: windowModel.selectedID,
                onSelectTab: { windowModel.select($0) },
                onCloseTab: { id in
                    if windowModel.close(id) { onCloseLastTab() }
                },
                onOpenPickle: onOpenPickle
            ))
        )
        .overlay(alignment: .topTrailing) {
            if let notice = windowModel.notice {
                PickyReportWindowNoticeToast(notice: notice, onDismiss: { windowModel.dismissNotice() })
                    // Below the title row and the tab bar, so no tab or tool is covered.
                    .padding(.top, PickyReportChromeMetrics.minimumTitleBarHeight + PickyReportChromeMetrics.tabHeight + DS.Spacing.space2)
                    .padding(.trailing, DS.Spacing.space3)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: PickyHUDExpansion.duration), value: windowModel.notice)
    }
}

/// The report window's toast, from the shared HUD notice family.
struct PickyReportWindowNoticeToast: View {
    let notice: PickyReportWindowNotice
    let onDismiss: () -> Void

    static let width: CGFloat = 308

    var body: some View {
        switch notice {
        case .noRoomBesideCard:
            PickyHUDToastView(
                tone: .info,
                systemImage: "macwindow",
                title: Text(L10n.t("hud.report.windowNotice.noRoom.title")),
                detail: Text(L10n.t("hud.report.windowNotice.noRoom.detail")),
                detailLineLimit: 2,
                onDismiss: onDismiss
            )
            .accessibilityElement(children: .combine)
            .frame(width: Self.width)
        }
    }
}

@MainActor
final class PickyReportViewerModel: ObservableObject {
    @Published private(set) var title: String
    @Published private(set) var fileURL: URL
    @Published private(set) var markdown: String
    @Published private(set) var revision = UUID()
    /// Live zoom multiplier for the markdown body. Bound to `PickyFontScales.minimum/maximum`
    /// and rounded to one decimal so ⌘+ taps don't drift due to floating-point.
    @Published private(set) var fontScale: Double
    @Published private(set) var isOutlinePresented: Bool

    private let fontScalePersister: PickyMarkdownReportFontScalePersister?
    private let outlineVisibilityPersister: PickyReportOutlineVisibilityPersister?

    init(
        title: String,
        fileURL: URL,
        markdown: String,
        fontScalePersister: PickyMarkdownReportFontScalePersister? = nil,
        outlineVisibilityPersister: PickyReportOutlineVisibilityPersister? = nil
    ) {
        self.title = title
        self.fileURL = fileURL
        self.markdown = markdown
        self.fontScalePersister = fontScalePersister
        self.outlineVisibilityPersister = outlineVisibilityPersister
        self.fontScale = PickyFontScales.clamped(fontScalePersister?.load() ?? PickyFontScales.defaults.markdownReport)
        self.isOutlinePresented = outlineVisibilityPersister?.load() ?? false
    }

    func update(title: String, fileURL: URL, markdown: String) {
        self.title = title
        self.fileURL = fileURL
        self.markdown = markdown
        self.revision = UUID()
    }

    func zoomIn() { setFontScale(fontScale + PickyFontScales.step) }
    func zoomOut() { setFontScale(fontScale - PickyFontScales.step) }
    func resetZoom() { setFontScale(PickyFontScales.defaults.markdownReport) }

    func toggleOutline() {
        setOutlinePresented(!isOutlinePresented)
    }

    func dismissOutline() {
        setOutlinePresented(false)
    }

    private func setFontScale(_ newValue: Double) {
        let clamped = PickyFontScales.clamped(newValue)
        guard clamped != fontScale else { return }
        fontScale = clamped
        fontScalePersister?.save(clamped)
    }

    private func setOutlinePresented(_ isPresented: Bool) {
        guard isPresented != isOutlinePresented else { return }
        isOutlinePresented = isPresented
        outlineVisibilityPersister?.save(isPresented)
    }
}

/// Header variant. The side panel shows a single tool row beside the HUD
/// card; a Pickle's report window puts its identity and tools in the title
/// bar row, with one tab per opened message below it.
enum PickyReportViewerChrome {
    case sidePanel(PickyReportSidePanelChrome)
    case window(PickyReportWindowChrome)
}

struct PickyReportSidePanelChrome {
    let title: String
    let onDetach: () -> Void
    let onClose: () -> Void
}

struct PickyReportWindowChrome {
    struct Tab: Identifiable, Equatable {
        let id: String
        let title: String
    }

    let identity: PickyReportPickleIdentity
    let tabs: [Tab]
    let selectedID: String?
    let onSelectTab: (String) -> Void
    let onCloseTab: (String) -> Void
    let onOpenPickle: () -> Void
}

enum PickyReportChromeMetrics {
    static let toolRowHeight: CGFloat = 40
    static let tabHeight: CGFloat = 28
    static let identityStripeHeight: CGFloat = 3
    /// Leading space the window buttons occupy in the title bar row.
    static let windowButtonsInset: CGFloat = 82
    static let minimumTitleBarHeight: CGFloat = 38
    /// Horizontal inset of compact chrome: tool button labels and the group chip.
    static let compactInset: CGFloat = 6
    /// Tab title inset on both sides. It clears the leading hover close button
    /// (6pt inset + 18pt) and keeps the title centered whether it shows or not.
    static let tabTitleInset: CGFloat = 28
}

struct PickyReportViewerWindowView: View {
    @ObservedObject var model: PickyReportViewerModel
    let chrome: PickyReportViewerChrome
    @State private var didCopyMarkdown = false
    @State private var copyFeedbackTask: Task<Void, Never>?
    @State private var isSearchPresented = false
    @State private var searchState = PickyReportSearchState()
    @State private var activeSectionID: String?
    /// Rounded before storage so sub-point AppKit layout updates do not trigger
    /// report-body recomputation while the panel is resized.
    @State private var viewerWidth: CGFloat = 0
    /// The padded document top or nearest visible block is retained across a
    /// report refresh, then restored after SwiftUI lays out the new block tree.
    @State private var scrollAnchorID: String?
    /// Document currently on screen. A different file (another tab or panel
    /// message) starts at the top instead of restoring the old scroll anchor.
    @State private var displayedFileURL: URL?
    @FocusState private var isSearchFieldFocused: Bool

    private var reportBlocks: [PickyReportBlockPresentation] {
        PickyReportBlockPresentation.blocks(from: model.markdown)
    }

    private var outlineEntries: [PickyReportOutlineEntry] {
        PickyReportOutlineEntry.entries(from: reportBlocks)
    }

    var body: some View {
        let blocks = reportBlocks
        let outline = PickyReportOutlineEntry.entries(from: blocks)
        // The window variant draws its identity row inside the transparent
        // title bar, so it reads the title bar height from the safe area.
        GeometryReader { geometry in
            ScrollViewReader { proxy in
                VStack(alignment: .leading, spacing: 0) {
                    topChrome(outline: outline, titleBarHeight: geometry.safeAreaInsets.top)
                    if isSearchPresented {
                        searchBar(blocks: blocks)
                        PickyReportHairline()
                    }
                    reportBody(blocks: blocks, outline: outline, proxy: proxy)
                }
                .onPreferenceChange(PickyReportBlockPositionPreferenceKey.self) { positions in
                    updateScrollTracking(with: positions)
                }
                .onAppear { displayedFileURL = model.fileURL }
                .onChange(of: model.revision) { _, _ in
                    resetCopyFeedback()
                    searchState.update(query: searchState.query, in: reportBlocks)
                    if displayedFileURL != model.fileURL {
                        displayedFileURL = model.fileURL
                        scrollAnchorID = nil
                        scrollToTop(using: proxy)
                    } else {
                        restoreScrollPosition(using: proxy)
                    }
                }
                .onChange(of: searchState.currentMatchID) { _, matchID in
                    guard let matchID else { return }
                    withAnimation(.easeInOut(duration: 0.2)) {
                        proxy.scrollTo(matchID, anchor: .center)
                    }
                }
            }
            .ignoresSafeArea(.container, edges: isWindowChrome ? .top : [])
        }
        .onExitCommand {
            if isSearchPresented {
                closeSearch()
            } else if outlineIsVisible {
                model.dismissOutline()
            } else if case .sidePanel(let panel) = chrome {
                panel.onClose()
            }
        }
        .background(PickyAppearancePanelChrome.overlayBackground)
        .background(keyboardShortcuts)
        .background(viewerWidthReader)
    }

    /// Hidden buttons keep native key-equivalent routing in the panel responder
    /// chain without reserving toolbar space.
    private var keyboardShortcuts: some View {
        ZStack {
            Button(L10n.t("common.zoomIn")) { model.zoomIn() }
                .keyboardShortcut("=", modifiers: .command)
            Button(L10n.t("common.zoomOut")) { model.zoomOut() }
                .keyboardShortcut("-", modifiers: .command)
            Button(L10n.t("common.resetZoom")) { model.resetZoom() }
                .keyboardShortcut("0", modifiers: .command)
            Button(L10n.t("hud.report.search"), action: openSearch)
                .keyboardShortcut("f", modifiers: .command)
            if outlineEntries.count >= 2 {
                Button(L10n.t("hud.report.outline.toggle")) {
                    model.toggleOutline()
                }
                .keyboardShortcut("o", modifiers: [.command, .shift])
            }
            if case .sidePanel(let panel) = chrome {
                // Cmd+R toggles the panel from the HUD; the same key closes it here.
                Button(L10n.t("hud.report.sidePanel.close"), action: panel.onClose)
                    .keyboardShortcut("r", modifiers: .command)
            }
        }
        .opacity(0)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func reportContent(blocks: [PickyReportBlockPresentation]) -> some View {
        if model.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            emptyState(L10n.t("hud.report.empty"))
        } else {
            PickyMarkdownReportView(
                blocks: blocks,
                fontScale: model.fontScale,
                matchingBlockIDs: Set(searchState.matches),
                currentMatchID: searchState.currentMatchID
            )
        }
    }

    private var outlinePresentationMode: PickyReportOutlinePresentationMode {
        PickyReportOutlineLayoutPolicy.presentationMode(forViewerWidth: viewerWidth)
    }

    private var outlineIsVisible: Bool {
        model.isOutlinePresented && outlineEntries.count >= 2
    }

    @ViewBuilder
    private func reportBody(
        blocks: [PickyReportBlockPresentation],
        outline: [PickyReportOutlineEntry],
        proxy: ScrollViewProxy
    ) -> some View {
        if outlineIsVisible, outlinePresentationMode == .pushed {
            HStack(spacing: 0) {
                outlineSidebar(entries: outline, proxy: proxy)
                Divider().overlay(DS.Colors.borderSubtle)
                reportScroll(blocks: blocks)
            }
        } else {
            ZStack(alignment: .topLeading) {
                reportScroll(blocks: blocks)
                if outlineIsVisible {
                    Color.clear
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .contentShape(Rectangle())
                        .onTapGesture { model.dismissOutline() }
                        .accessibilityHidden(true)
                    outlineOverlay(entries: outline, proxy: proxy)
                }
            }
        }
    }

    private func reportScroll(blocks: [PickyReportBlockPresentation]) -> some View {
        ScrollView {
            reportContent(blocks: blocks)
                .padding(EdgeInsets(top: 18, leading: 24, bottom: 28, trailing: 24))
                .id(PickyReportScrollTarget.documentTop)
                .background {
                    GeometryReader { proxy in
                        // Track the padded origin as well as text blocks. Restoring
                        // the first block to .top would scroll away the top inset.
                        Color.clear.preference(
                            key: PickyReportBlockPositionPreferenceKey.self,
                            value: [PickyReportBlockPosition(
                                id: PickyReportScrollTarget.documentTop,
                                minY: proxy.frame(in: .named(PickyReportScrollCoordinateSpace.name)).minY.rounded(),
                                isHeading: false
                            )]
                        )
                    }
                }
        }
        .coordinateSpace(name: PickyReportScrollCoordinateSpace.name)
    }

    private func outlineOverlay(entries: [PickyReportOutlineEntry], proxy: ScrollViewProxy) -> some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.extraLarge, style: .continuous)
        return outlineSidebar(entries: entries, proxy: proxy)
            .frame(maxHeight: .infinity, alignment: .topLeading)
            .background(PickyHUDMaterialFill(shape: shape, fallback: DS.Colors.surface1))
            .overlay(shape.stroke(DS.Colors.borderSubtle.opacity(0.7), lineWidth: 0.8))
            .clipShape(shape)
            .shadow(color: .black.opacity(0.18), radius: 12, x: 0, y: 8)
    }

    private var viewerWidthReader: some View {
        GeometryReader { proxy in
            Color.clear
                .onAppear { updateViewerWidth(proxy.size.width) }
                .onChange(of: proxy.size.width) { _, width in
                    updateViewerWidth(width)
                }
        }
    }

    private func updateViewerWidth(_ width: CGFloat) {
        let roundedWidth = width.rounded()
        guard viewerWidth != roundedWidth else { return }
        viewerWidth = roundedWidth
    }

    private var isWindowChrome: Bool {
        if case .window = chrome { return true }
        return false
    }

    @ViewBuilder
    private func topChrome(outline: [PickyReportOutlineEntry], titleBarHeight: CGFloat) -> some View {
        switch chrome {
        case .sidePanel(let panel):
            sidePanelHeader(panel, outline: outline)
        case .window(let window):
            windowHeader(window, outline: outline, titleBarHeight: titleBarHeight)
        }
    }

    private func sidePanelHeader(_ panel: PickyReportSidePanelChrome, outline: [PickyReportOutlineEntry]) -> some View {
        HStack(spacing: 8) {
            Text(panel.title)
                .pickyFont(size: 13, weight: .semibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
                .fixedSize()
            if let sections = PickyReportDocumentNaming.sectionSummary(outline) {
                Text(sections)
                    .pickyFont(size: 11.5)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            Spacer(minLength: 8)
            reportTools(outline: outline)
            PickyReportToolDivider()
            Button(action: panel.onDetach) {
                Image(systemName: "macwindow")
            }
            .buttonStyle(PickyReportToolButtonStyle())
            .help(L10n.t("hud.report.sidePanel.detach"))
            .accessibilityLabel(L10n.t("hud.report.sidePanel.detach"))
            Button(action: panel.onClose) {
                Image(systemName: "xmark")
            }
            .buttonStyle(PickyReportToolButtonStyle())
            .help(L10n.t("hud.report.sidePanel.close"))
            .accessibilityLabel(L10n.t("hud.report.sidePanel.close"))
        }
        .padding(.leading, DS.Spacing.space4)
        .padding(.trailing, DS.Spacing.space2)
        .frame(height: PickyReportChromeMetrics.toolRowHeight)
        .overlay(alignment: .bottom) { PickyReportHairline() }
    }

    private func windowHeader(
        _ window: PickyReportWindowChrome,
        outline: [PickyReportOutlineEntry],
        titleBarHeight: CGFloat
    ) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                PickyReportPickleIdentityLabel(identity: window.identity)
                Button(action: window.onOpenPickle) {
                    Image(systemName: "arrow.uturn.backward")
                }
                .buttonStyle(PickyReportToolButtonStyle())
                .help(L10n.t("hud.report.openPickle"))
                .accessibilityLabel(L10n.t("hud.report.openPickle"))
                Spacer(minLength: 8)
                reportTools(outline: outline)
            }
            .padding(.leading, PickyReportChromeMetrics.windowButtonsInset)
            .padding(.trailing, DS.Spacing.space2)
            .frame(height: max(titleBarHeight, PickyReportChromeMetrics.minimumTitleBarHeight))
            .overlay(alignment: .top) {
                Rectangle()
                    .fill(window.identity.color.accent)
                    .frame(height: PickyReportChromeMetrics.identityStripeHeight)
                    .accessibilityHidden(true)
            }
            PickyReportTabBar(
                tabs: window.tabs,
                selectedID: window.selectedID,
                accent: window.identity.color.accent,
                onSelect: window.onSelectTab,
                onClose: window.onCloseTab
            )
        }
    }

    private func reportTools(outline: [PickyReportOutlineEntry]) -> some View {
        HStack(spacing: 2) {
            if outline.count >= 2 {
                Button { model.toggleOutline() } label: {
                    Image(systemName: "list.bullet.indent")
                }
                .buttonStyle(PickyReportToolButtonStyle(isActive: model.isOutlinePresented))
                .help(L10n.t("hud.report.outline.help"))
                .accessibilityLabel(L10n.t("hud.report.outline.toggle"))
            }
            Button(action: openSearch) {
                Image(systemName: "magnifyingglass")
            }
            .buttonStyle(PickyReportToolButtonStyle(isActive: isSearchPresented))
            .help(L10n.t("hud.report.search.help"))
            .accessibilityLabel(L10n.t("hud.report.search"))
            Button(action: copyMarkdownToPasteboard) {
                if didCopyMarkdown {
                    Label(L10n.t("hud.report.copied"), systemImage: "checkmark")
                        .labelStyle(.titleAndIcon)
                        .lineLimit(1)
                        .fixedSize()
                } else {
                    Image(systemName: "doc.on.doc")
                }
            }
            .buttonStyle(PickyReportToolButtonStyle(isActive: didCopyMarkdown))
            .disabled(model.markdown.isEmpty)
            .help(L10n.t("hud.report.copyMarkdown.help"))
            .accessibilityLabel(didCopyMarkdown ? L10n.t("hud.report.copied") : L10n.t("hud.report.copy"))
            Menu {
                Button(L10n.t("hud.report.revealInFinder"), action: revealReportFile)
            } label: {
                Image(systemName: "ellipsis")
                    .pickyFont(size: 12.5, weight: .medium)
                    .foregroundStyle(DS.Colors.textSecondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .help(L10n.t("hud.report.more"))
            .accessibilityLabel(L10n.t("hud.report.more"))
        }
    }

    private func searchBar(blocks: [PickyReportBlockPresentation]) -> some View {
        HStack(spacing: 8) {
            TextField(L10n.t("hud.report.search.placeholder"), text: Binding(
                get: { searchState.query },
                set: { searchState.update(query: $0, in: blocks) }
            ))
            .textFieldStyle(.roundedBorder)
            .font(PickyHUDTypography.supporting)
            .focused($isSearchFieldFocused)
            .accessibilityLabel(L10n.t("hud.report.search.field.accessibilityLabel"))
            .onKeyPress { press in
                guard press.key == .return else { return .ignored }
                if press.modifiers.contains(.shift) {
                    searchState.selectPrevious()
                } else {
                    searchState.selectNext()
                }
                return .handled
            }

            Text(L10n.t(
                "hud.report.search.matchCount",
                Int64((searchState.currentIndex ?? -1) + 1),
                Int64(searchState.matches.count)
            ))
            .font(PickyHUDTypography.status)
            .foregroundStyle(DS.Colors.textSecondary)
            .monospacedDigit()
            .frame(minWidth: 42, alignment: .trailing)

            Button { searchState.selectPrevious() } label: {
                Image(systemName: "chevron.up")
            }
            .buttonStyle(.borderless)
            .disabled(searchState.matches.isEmpty)
            .help(L10n.t("hud.report.search.previous"))
            .accessibilityLabel(L10n.t("hud.report.search.previous"))

            Button { searchState.selectNext() } label: {
                Image(systemName: "chevron.down")
            }
            .buttonStyle(.borderless)
            .disabled(searchState.matches.isEmpty)
            .help(L10n.t("hud.report.search.next"))
            .accessibilityLabel(L10n.t("hud.report.search.next"))

            Button(action: closeSearch) {
                Image(systemName: "xmark")
            }
            .buttonStyle(.borderless)
            .help(L10n.t("hud.report.search.close"))
            .accessibilityLabel(L10n.t("hud.report.search.close"))
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 8)
        .background(DS.Colors.surface1)
    }

    private func outlineSidebar(entries: [PickyReportOutlineEntry], proxy: ScrollViewProxy) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(entries) { entry in
                    Button {
                        activeSectionID = entry.targetBlockID
                        withAnimation(.easeInOut(duration: 0.2)) {
                            proxy.scrollTo(entry.targetBlockID, anchor: .top)
                        }
                        if outlinePresentationMode == .overlay {
                            model.dismissOutline()
                        }
                    } label: {
                        Text(entry.title)
                            .font(PickyHUDTypography.supporting)
                            .foregroundStyle(activeSectionID == entry.targetBlockID ? DS.Colors.accentText : DS.Colors.textSecondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.leading, CGFloat(entry.level - 1) * DS.Spacing.xs)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(
                                RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous)
                                    .fill(activeSectionID == entry.targetBlockID ? DS.Colors.accentSubtle : Color.clear)
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(entry.title)
                }
            }
            .padding(8)
        }
        .frame(width: PickyReportOutlineLayoutPolicy.sidebarWidth)
        .accessibilityLabel(L10n.t("hud.report.outline"))
    }

    private func updateScrollTracking(with positions: [PickyReportBlockPosition]) {
        guard !positions.isEmpty else { return }
        let viewportTop: CGFloat = 0
        let nearest = positions.min { abs($0.minY - viewportTop) < abs($1.minY - viewportTop) }
        if scrollAnchorID != nearest?.id {
            scrollAnchorID = nearest?.id
        }

        let headings = positions.filter(\.isHeading)
        let current = headings
            .filter { $0.minY <= 16 }
            .max { $0.minY < $1.minY }
            ?? headings.min { $0.minY < $1.minY }
        // Preference values update while scrolling, but state changes only when
        // the active heading actually changes, keeping tracking inexpensive.
        if activeSectionID != current?.id {
            activeSectionID = current?.id
        }
    }

    private func openSearch() {
        isSearchPresented = true
        searchState.update(query: searchState.query, in: reportBlocks)
        Task { @MainActor in
            await Task.yield()
            isSearchFieldFocused = true
        }
    }

    private func closeSearch() {
        isSearchPresented = false
        isSearchFieldFocused = false
        searchState.update(query: "", in: reportBlocks)
    }

    private func restoreScrollPosition(using proxy: ScrollViewProxy) {
        guard let scrollAnchorID else { return }
        Task { @MainActor in
            await Task.yield()
            proxy.scrollTo(scrollAnchorID, anchor: .top)
        }
    }

    private func revealReportFile() {
        NSWorkspace.shared.activateFileViewerSelecting([model.fileURL])
    }

    private func scrollToTop(using proxy: ScrollViewProxy) {
        Task { @MainActor in
            await Task.yield()
            proxy.scrollTo(PickyReportScrollTarget.documentTop, anchor: .top)
        }
    }

    private func copyMarkdownToPasteboard() {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(model.markdown, forType: .string)
        copyFeedbackTask?.cancel()
        didCopyMarkdown = true
        copyFeedbackTask = Task { @MainActor [weak model] in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            guard !Task.isCancelled, model != nil else { return }
            didCopyMarkdown = false
        }
    }

    private func resetCopyFeedback() {
        copyFeedbackTask?.cancel()
        copyFeedbackTask = nil
        didCopyMarkdown = false
    }

    private func emptyState(_ text: String) -> some View {
        Text(text)
            .pickyFont(size: 13.5, weight: .regular, design: .default)
            .foregroundStyle(DS.Colors.textTertiary)
            .frame(maxWidth: .infinity, minHeight: 240, alignment: .center)
    }
}
