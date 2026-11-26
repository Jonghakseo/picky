//
//  PickyToolCallPanelView.swift
//  Picky
//
//  The tool call side panel: the report side panel's tool row with call
//  navigation, one line of facts, then the call's command and what it
//  produced. Long output scrolls instead of wrapping, so code keeps its columns.
//

import AppKit
import SwiftUI

struct PickyToolCallPanelView: View {
    @ObservedObject var model: PickyToolCallPanelModel
    let onClose: () -> Void

    var body: some View {
        Group {
            if let tool = model.selectedTool, let entry = model.selectedEntry,
               let result = model.result, let arguments = model.arguments {
                PickyToolCallPanelContent(
                    model: model, tool: tool, entry: entry,
                    result: result, arguments: arguments, onClose: onClose
                )
                .id(tool.toolCallId)
            } else {
                VStack(spacing: 0) {
                    PickyToolCallPanelHeader(model: model, icon: "wrench.and.screwdriver", title: "", failed: false,
                                             copyText: nil, onClose: onClose)
                    Spacer(minLength: 0)
                    Text(L10n.t("hud.toolHistory.empty"))
                        .font(PickyHUDTypography.status)
                        .foregroundStyle(DS.Colors.textTertiary)
                    Spacer(minLength: 0)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(keyboardShortcuts)
        .onExitCommand(perform: onClose)
    }

    /// Hidden buttons keep the arrow keys in the panel's responder chain without taking room.
    private var keyboardShortcuts: some View {
        ZStack {
            Button(L10n.t("hud.toolCall.panel.previous")) { model.selectPrevious() }
                .keyboardShortcut(.upArrow, modifiers: [])
            Button(L10n.t("hud.toolCall.panel.next")) { model.selectNext() }
                .keyboardShortcut(.downArrow, modifiers: [])
            Button(L10n.t("hud.report.sidePanel.close"), action: onClose)
                .keyboardShortcut("w", modifiers: .command)
        }
        .opacity(0)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
    }
}

private struct PickyToolCallPanelHeader: View {
    @ObservedObject var model: PickyToolCallPanelModel
    let icon: String
    let title: String
    let failed: Bool
    let copyText: String?
    let onClose: () -> Void
    @State private var didCopy = false

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            Image(systemName: failed ? "xmark.circle" : icon)
                .font(PickyHUDTypography.bodySemibold)
                .foregroundStyle(failed ? DS.Colors.destructiveText : DS.Colors.textSecondary)
                .accessibilityHidden(true)
            Text(title)
                .font(PickyHUDTypography.bodySemibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.tail)
                .help(title)
            Spacer(minLength: DS.Spacing.space2)
            if let position = model.position {
                Text(verbatim: "\(position) / \(model.entries.count)")
                    .font(PickyHUDTypography.statusMonospacedMedium)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .fixedSize()
                    .accessibilityHidden(true)
            }
            Button(action: model.selectPrevious) { Image(systemName: "chevron.up") }
                .buttonStyle(PickyReportToolButtonStyle())
                .disabled(!model.canSelectPrevious)
                .help(L10n.t("hud.toolCall.panel.previous"))
                .accessibilityLabel(L10n.t("hud.toolCall.panel.previous"))
            Button(action: model.selectNext) { Image(systemName: "chevron.down") }
                .buttonStyle(PickyReportToolButtonStyle())
                .disabled(!model.canSelectNext)
                .help(L10n.t("hud.toolCall.panel.next"))
                .accessibilityLabel(L10n.t("hud.toolCall.panel.next"))
            PickyReportToolDivider()
            Button(action: copy) { Image(systemName: didCopy ? "checkmark" : "doc.on.doc") }
                .buttonStyle(PickyReportToolButtonStyle())
                .disabled(copyText == nil)
                .help(L10n.t("hud.toolHistory.detail.copyAll"))
                .accessibilityLabel(L10n.t("hud.toolHistory.detail.copyAll"))
            Button { model.onOpenHistoryWindow?() } label: { Image(systemName: "macwindow") }
                .buttonStyle(PickyReportToolButtonStyle())
                .help(L10n.t("hud.toolHistory.open"))
                .accessibilityLabel(L10n.t("hud.toolHistory.open"))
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

    private func copy() {
        guard let copyText else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(copyText, forType: .string)
        didCopy = true
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.5))
            didCopy = false
        }
    }
}

/// What the card is built from. Comparing it keeps the parse off every redraw.
private struct PickyToolCallCardInput: Equatable {
    let name: String
    let arguments: String?
    let result: String?
    let details: String?
    let failed: Bool
    let workingDirectory: String?
}

private struct PickyToolCallPanelContent: View {
    @ObservedObject var model: PickyToolCallPanelModel
    let tool: PickyToolActivity
    let entry: PickyToolHistoryEntry
    @ObservedObject var result: PickyToolHistoryDetailModel
    @ObservedObject var arguments: PickyToolHistoryDetailModel
    let onClose: () -> Void
    @State private var card: PickyToolCallCard
    @State private var showsWholeCommand = false

    private static let commandFold = 12

    init(model: PickyToolCallPanelModel, tool: PickyToolActivity, entry: PickyToolHistoryEntry,
         result: PickyToolHistoryDetailModel, arguments: PickyToolHistoryDetailModel, onClose: @escaping () -> Void) {
        self.model = model
        self.tool = tool
        self.entry = entry
        self.result = result
        self.arguments = arguments
        self.onClose = onClose
        // The first frame already shows the call: from its originals when they were read
        // before, from the session's previews otherwise.
        _card = State(initialValue: Self.build(Self.input(tool: tool, entry: entry, result: result, arguments: arguments,
                                                          workingDirectory: model.history.workingDirectory)))
    }

    private var input: PickyToolCallCardInput {
        Self.input(tool: tool, entry: entry, result: result, arguments: arguments, workingDirectory: model.history.workingDirectory)
    }

    private static func input(tool: PickyToolActivity, entry: PickyToolHistoryEntry, result: PickyToolHistoryDetailModel,
                              arguments: PickyToolHistoryDetailModel, workingDirectory: String?) -> PickyToolCallCardInput {
        let stored = tool.resultPreview ?? (tool.status != "running" ? tool.preview : nil)
        return PickyToolCallCardInput(
            name: tool.name,
            arguments: arguments.state == .ready ? arguments.text : tool.argsPreview,
            result: result.state == .ready ? result.text : stored,
            details: result.state == .ready ? result.details : nil,
            failed: entry.status == .failed,
            workingDirectory: workingDirectory
        )
    }

    private static func build(_ input: PickyToolCallCardInput) -> PickyToolCallCard {
        PickyToolCallCard.build(name: input.name, arguments: input.arguments, result: input.result,
                                details: input.details, failed: input.failed, workingDirectory: input.workingDirectory)
    }

    var body: some View {
        VStack(spacing: 0) {
            PickyToolCallPanelHeader(
                model: model,
                icon: PickyToolCallCardText.symbol(card.icon),
                title: PickyToolCallCardText.title(card.title),
                failed: entry.status == .failed,
                copyText: Self.copyText(card),
                onClose: onClose
            )
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: DS.Spacing.space4) {
                    facts(card)
                    sourceNote
                    if !card.command.isEmpty {
                        section(PickyToolCallCardText.commandSection(card)) { command(card) }
                    }
                    if let label = PickyToolCallCardText.bodySection(card) {
                        section(label) { PickyToolCallPanelBody(card: card) }
                    }
                    if let note = card.note { noteRow(note, card: card) }
                }
                .padding(DS.Spacing.space4)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .onChange(of: input) { _, input in card = Self.build(input) }
        .task {
            let resultLoad = result.state == .idle ? result.load(part: .result) : nil
            let argumentsLoad = arguments.state == .idle ? arguments.load(part: .arguments) : nil
            await resultLoad?.value
            await argumentsLoad?.value
        }
        .onChange(of: entry.status) { old, new in
            if old == .running, new != .running, result.state != .loading { result.retry() }
        }
    }

    private var loading: some View {
        HStack(spacing: DS.Spacing.space2) {
            ProgressView().controlSize(.small)
            Text(L10n.t("hud.toolHistory.detail.loading"))
                .font(PickyHUDTypography.status)
                .foregroundStyle(DS.Colors.textTertiary)
        }
    }

    /// While the original is read the panel shows the preview and says so; when it
    /// cannot be read, it says the preview is all there is.
    @ViewBuilder private var sourceNote: some View {
        switch result.state {
        case .unavailable, .unsupported, .failed, .sourceChanged:
            Text(L10n.t(tool.resultPreviewTruncated == true
                        ? "hud.toolHistory.detail.storedPreviewTruncated" : "hud.toolHistory.detail.storedPreview"))
                .font(PickyHUDTypography.status)
                .foregroundStyle(DS.Colors.textTertiary)
        case .idle, .loading, .pending where entry.status != .running:
            loading
        default:
            EmptyView()
        }
    }

    /// "No output" is only said once the original was read; a preview can be empty for other reasons.
    private var isOriginalSettled: Bool {
        switch result.state {
        case .ready, .unavailable, .unsupported, .failed, .sourceChanged: true
        case .idle, .loading, .pending: false
        }
    }

    private func facts(_ card: PickyToolCallCard) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space3) {
            if let directory = card.workingDirectory {
                HStack(spacing: DS.Spacing.space1) {
                    Image(systemName: "folder").accessibilityHidden(true)
                    Text(directory).lineLimit(1).truncationMode(.head)
                }
                .foregroundStyle(DS.Colors.textSecondary)
                .help(directory)
            }
            if let subject = PickyToolCallCardText.subject(card) {
                Text(subject)
                    .font(card.subjectIsCode ? PickyToolCallPanelBody.codeFont : PickyHUDTypography.status)
                    .foregroundStyle(DS.Colors.textSecondary)
                    .lineLimit(2)
                    .truncationMode(card.subjectIsCode ? .head : .tail)
                    .textSelection(.enabled)
                    .layoutPriority(1)
            }
            if let path = card.openablePath, [.read, .write, .edit].contains(card.icon) {
                PickyToolCallOpenFileButton(path: path, label: L10n.t("hud.toolCall.panel.openFile")).fixedSize()
            }
            Spacer(minLength: DS.Spacing.space2)
            if entry.status == .running {
                Text(L10n.t("hud.conversation.status.running")).foregroundStyle(DS.Colors.info).fixedSize()
            } else if let placeholder = card.placeholder, isOriginalSettled {
                Text(PickyToolCallCardText.placeholder(placeholder)).foregroundStyle(DS.Colors.textTertiary).fixedSize()
            }
            ForEach(Array(card.facts.flatMap(PickyToolCallCardText.fact).enumerated()), id: \.offset) { _, mark in
                Text(mark.text)
                    .font(mark.tone == .added || mark.tone == .removed ? PickyHUDTypography.statusMonospacedMedium : PickyHUDTypography.status)
                    .foregroundStyle(PickyToolCallPanelBody.color(mark.tone))
                    .fixedSize()
            }
            if let ms = entry.durationMs, ms >= 100, let duration = PickyToolHistoryPresentation.durationText(milliseconds: ms) {
                Text(duration)
                    .font(PickyHUDTypography.supportingMonospaced)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .fixedSize()
            }
        }
        .font(PickyHUDTypography.status)
    }

    private func section<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Text(label)
                .font(PickyHUDTypography.statusSemibold)
                .foregroundStyle(DS.Colors.textTertiary)
                .accessibilityAddTraits(.isHeader)
            content()
        }
    }

    private func command(_ card: PickyToolCallCard) -> some View {
        let lines = card.command
        let folded = !showsWholeCommand && lines.count > Self.commandFold
        let shown = folded ? Array(lines.prefix(Self.commandFold)) : lines
        let prompt = card.commandIsShell ? Text(verbatim: "$ ").foregroundColor(DS.Colors.textTertiary) : Text(verbatim: "")
        return PickyToolCallCodeBox {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                (prompt + Text(verbatim: shown.joined(separator: "\n")).foregroundColor(DS.Colors.textPrimary))
                    .font(PickyToolCallPanelBody.codeFont)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                if lines.count > Self.commandFold {
                    Button {
                        showsWholeCommand.toggle()
                    } label: {
                        Text(showsWholeCommand
                             ? L10n.t("hud.toolCall.panel.commandLess")
                             : L10n.t("hud.toolCall.panel.commandMore", Int64(lines.count - Self.commandFold)))
                            .font(PickyHUDTypography.status)
                            .foregroundStyle(DS.Colors.accentText)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func noteRow(_ note: PickyToolCallCard.Note, card: PickyToolCallCard) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            Text(PickyToolCallCardText.note(note)).foregroundStyle(DS.Colors.textTertiary)
            if case let .outputTrimmed(_, path?) = note {
                Text(verbatim: "·").foregroundStyle(DS.Colors.textTertiary).accessibilityHidden(true)
                PickyToolCallOpenFileButton(path: path, label: L10n.t("hud.toolCall.note.openLog"))
            }
        }
        .font(PickyHUDTypography.status)
    }

    /// What the copy button puts on the clipboard: what the body shows, as text.
    static func copyText(_ card: PickyToolCallCard) -> String? {
        switch card.body {
        case let .code(lines, _): return lines.joined(separator: "\n")
        case let .prose(lines): return lines.joined(separator: "\n")
        case let .diff(lines):
            return lines.map { line in
                switch line.kind {
                case .gap: "..."
                case .added: "+ " + line.text
                case .removed: "- " + line.text
                case .context: "  " + line.text
                }
            }.joined(separator: "\n")
        case let .image(path): return path
        case let .checklist(items): return items.map { "- \($0.text)" }.joined(separator: "\n")
        case let .answers(answers): return answers.map { "\($0.question): \($0.answer)" }.joined(separator: "\n")
        case let .list(items): return items.map { [$0.title, $0.detail].compactMap { $0 }.joined(separator: " — ") }.joined(separator: "\n")
        case let .matches(matches): return matches.map { [$0.location, $0.text].filter { !$0.isEmpty }.joined(separator: " ") }.joined(separator: "\n")
        case .none: return card.command.isEmpty ? nil : card.command.joined(separator: "\n")
        }
    }
}

struct PickyToolCallCodeBox<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        content
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DS.Colors.CodeBlock.background)
            .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                    .strokeBorder(DS.Colors.CodeBlock.border, lineWidth: 0.5)
            )
    }
}

struct PickyToolCallOpenFileButton: View {
    let path: String
    let label: String
    @State private var failed = false

    var body: some View {
        Button {
            let url = URL(fileURLWithPath: path)
            failed = !FileManager.default.fileExists(atPath: path) || !NSWorkspace.shared.open(url)
        } label: {
            Text(failed ? L10n.t("hud.toolHistory.file.unavailable") : label)
                .foregroundStyle(failed ? DS.Colors.textTertiary : DS.Colors.accentText)
        }
        .buttonStyle(.plain)
        .help(path)
    }
}

/// The call's output, file, diff, or list, drawn for a 600pt panel.
struct PickyToolCallPanelBody: View {
    let card: PickyToolCallCard

    static var codeFont: Font { .system(size: PickyHUDTypography.Size.status, design: .monospaced) }
    /// Past this many lines the panel stops drawing; copying and the tool history keep the rest.
    static let lineLimit = 3_000
    /// Matches are drawn as one styled Text; a few hundred keep that cheap.
    static let matchLimit = 500

    static func color(_ tone: PickyToolCallCardText.Tone) -> Color {
        switch tone {
        case .secondary: DS.Colors.textTertiary
        case .destructive: DS.Colors.destructiveText
        case .info: DS.Colors.info
        case .added: DS.Colors.successText
        case .removed: DS.Colors.destructiveText
        }
    }

    var body: some View {
        switch card.body {
        case .none:
            EmptyView()
        case let .code(lines, firstLineNumber):
            code(lines, firstLineNumber: firstLineNumber)
        case let .matches(matches):
            PickyToolCallCodeBox {
                ScrollView(.horizontal, showsIndicators: false) {
                    matches.prefix(Self.matchLimit).enumerated().reduce(Text(verbatim: "")) { text, pair in
                        let (index, match) = pair
                        return text + Text(verbatim: index == 0 ? "" : "\n")
                            + Text(verbatim: match.location.isEmpty ? "" : match.location + "  ").foregroundColor(DS.Colors.textTertiary)
                            + Text(verbatim: match.text).foregroundColor(DS.Colors.textSecondary)
                    }
                    .font(Self.codeFont)
                    .fixedSize()
                    .textSelection(.enabled)
                }
            }
        case let .diff(lines):
            diff(lines)
        case let .image(path):
            PickyToolCallImage(path: path)
        case let .checklist(items):
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                        Image(systemName: item.status == .completed ? "checkmark.circle.fill"
                              : item.status == .inProgress ? "circle.lefthalf.filled" : "circle")
                            .foregroundStyle(item.status == .completed ? DS.Colors.successText
                                             : item.status == .inProgress ? DS.Colors.info : DS.Colors.textTertiary)
                            .accessibilityHidden(true)
                        Text(item.text)
                            .foregroundStyle(item.status == .completed ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .font(PickyHUDTypography.body)
                }
            }
        case let .answers(answers):
            VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                ForEach(Array(answers.enumerated()), id: \.offset) { _, answer in
                    VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                        Text(answer.question).font(PickyHUDTypography.status).foregroundStyle(DS.Colors.textTertiary)
                        Text(answer.answer).font(PickyHUDTypography.body).foregroundStyle(DS.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                }
            }
        case let .list(items):
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    VStack(alignment: .leading, spacing: 0) {
                        Text(item.title).font(PickyHUDTypography.body).foregroundStyle(DS.Colors.textPrimary).lineLimit(2)
                        if let detail = item.detail {
                            Text(detail).font(PickyHUDTypography.status).foregroundStyle(DS.Colors.textTertiary)
                        }
                    }
                    .textSelection(.enabled)
                }
            }
        case let .prose(lines):
            Text(verbatim: lines.prefix(Self.lineLimit).joined(separator: "\n"))
                .font(PickyHUDTypography.body)
                .foregroundStyle(DS.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
    }

    /// One Text for all lines: a 2,000-line file stays one view, and columns line up.
    private func code(_ lines: [String], firstLineNumber: Int?) -> some View {
        let shown = Array(lines.prefix(Self.lineLimit))
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            PickyToolCallCodeBox {
                HStack(alignment: .top, spacing: DS.Spacing.space3) {
                    if let firstLineNumber {
                        Text(verbatim: shown.indices.map { String(firstLineNumber + $0) }.joined(separator: "\n"))
                            .font(Self.codeFont)
                            .foregroundStyle(DS.Colors.textTertiary)
                            .multilineTextAlignment(.trailing)
                            .fixedSize()
                            .accessibilityHidden(true)
                    }
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(verbatim: shown.joined(separator: "\n"))
                            .font(Self.codeFont)
                            .foregroundStyle(card.failed ? DS.Colors.textPrimary : DS.Colors.textSecondary)
                            .fixedSize()
                            .textSelection(.enabled)
                    }
                }
            }
            if lines.count > shown.count {
                Text(L10n.t("hud.toolCall.panel.linesCapped", Int64(shown.count)))
                    .font(PickyHUDTypography.status)
                    .foregroundStyle(DS.Colors.textTertiary)
            }
        }
    }

    private func diff(_ lines: [PickyToolCallCard.DiffLine]) -> some View {
        let shown = Array(lines.prefix(Self.lineLimit))
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(shown.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    Text(verbatim: line.kind == .gap ? "⋯" : line.number)
                        .foregroundStyle(DS.Colors.textTertiary)
                        .frame(minWidth: PickyHUDTypography.Size.status * 2.5, alignment: .trailing)
                    Text(verbatim: line.kind == .added ? "+" : line.kind == .removed ? "−" : " ")
                        .foregroundStyle(line.kind == .added ? DS.Colors.successText : DS.Colors.destructiveText)
                    Text(verbatim: line.text.isEmpty ? " " : line.text)
                        .foregroundStyle(line.kind == .context ? DS.Colors.textSecondary : DS.Colors.textBody)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 0)
                }
                .font(Self.codeFont)
                .padding(.horizontal, DS.Spacing.space3)
                .background(line.kind == .added ? DS.Colors.diffAdditionBackground
                            : line.kind == .removed ? DS.Colors.diffDeletionBackground : Color.clear)
            }
        }
        .textSelection(.enabled)
        .padding(.vertical, DS.Spacing.space2)
        .background(DS.Colors.CodeBlock.background)
        .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                .strokeBorder(DS.Colors.CodeBlock.border, lineWidth: 0.5)
        )
    }
}

/// The image a read call looked at, read from disk once. Temporary screenshots are often gone by now.
private struct PickyToolCallImage: View {
    let path: String
    @State private var image: NSImage?
    @State private var missing = false

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if let image {
                Image(nsImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous))
                PickyToolCallOpenFileButton(path: path, label: L10n.t("hud.toolCall.panel.openFile"))
                    .font(PickyHUDTypography.status)
            } else if missing {
                Text(L10n.t("hud.toolCall.panel.fileMissing"))
                    .font(PickyHUDTypography.status)
                    .foregroundStyle(DS.Colors.textTertiary)
            }
        }
        .task(id: path) {
            let path = path
            let data = await Task.detached(priority: .userInitiated) { FileManager.default.contents(atPath: path) }.value
            image = data.flatMap(NSImage.init(data:))
            missing = image == nil
        }
    }
}
