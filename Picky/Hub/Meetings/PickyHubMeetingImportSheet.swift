//
//  PickyHubMeetingImportSheet.swift
//  Picky
//
//  The confirmation before a file becomes a meeting (docs/meeting-mode-plan.md 4.3 and the approved mockup, scene 11): the file's
//  name, length and size, the planned meetings its recording time overlaps, and the transcriber (the setting, in one line,
//  unless the user opens the choices and picks another). A text transcript (txt, md, srt, vtt) has nothing to transcribe, so it says so instead of offering a choice.
//

import AVFoundation
import SwiftUI

/// What the sheet shows about the chosen file.
struct PickyHubMeetingImportFile: Equatable {
    let url: URL
    let bytes: Int
    let durationMs: Int?
    let recordedAt: Date?

    var name: String { url.lastPathComponent }
    var isText: Bool { PickyHubMeetingsPresentation.isTextTranscript(url) }

    /// Reads the file's size and dates, and the length of audio or video. Nothing is copied or changed.
    static func inspect(_ url: URL) async -> PickyHubMeetingImportFile {
        let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
        let bytes = (attributes?[.size] as? Int) ?? 0
        let fileDate = (attributes?[.creationDate] as? Date) ?? (attributes?[.modificationDate] as? Date)
        guard !PickyHubMeetingsPresentation.isTextTranscript(url) else {
            return PickyHubMeetingImportFile(url: url, bytes: bytes, durationMs: nil, recordedAt: nil)
        }
        let asset = AVURLAsset(url: url)
        let seconds = (try? await asset.load(.duration))?.seconds
        let durationMs = seconds.flatMap { $0.isFinite && $0 > 0 ? Int($0 * 1_000) : nil }
        // A recording's own time (its metadata) is better than when the file reached this Mac.
        var recordedAt = fileDate
        if let item = try? await asset.load(.creationDate), let date = try? await item.load(.dateValue) { recordedAt = date }
        return PickyHubMeetingImportFile(url: url, bytes: bytes, durationMs: durationMs, recordedAt: recordedAt)
    }
}

struct PickyHubMeetingImportSheet: View {
    let file: PickyHubMeetingImportFile
    /// Planned meetings whose time overlaps the recording, best first.
    let suggestions: [PickyMeetingSummary]
    let initialTranscriber: String
    let onCancel: () -> Void
    let onImport: (PickyHubMeetingsPresentation.ImportArguments) -> Void

    @State private var plannedID: String?
    @State private var transcriber: String
    /// Whether the three transcribers are listed; the sheet opens on the one it starts with.
    @State private var isChoosingTranscriber = false

    init(
        file: PickyHubMeetingImportFile,
        suggestions: [PickyMeetingSummary],
        initialTranscriber: String,
        onCancel: @escaping () -> Void,
        onImport: @escaping (PickyHubMeetingsPresentation.ImportArguments) -> Void
    ) {
        self.file = file
        self.suggestions = suggestions
        self.initialTranscriber = initialTranscriber
        self.onCancel = onCancel
        self.onImport = onImport
        _plannedID = State(initialValue: suggestions.first?.id)
        _transcriber = State(initialValue: initialTranscriber)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            Text(l10n: "hub.meetings.import.panel.title")
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            fileRow
            if !suggestions.isEmpty { scheduleChoices }
            if file.isText { textNote } else { transcriberChoices }
            Text(l10n: file.isText ? "hub.meetings.import.sheet.note.text" : "hub.meetings.import.sheet.note")
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(title: "hub.meetings.import.sheet.confirm", role: .primary, keyboardShortcut: .defaultAction) { onImport(arguments) }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset + 4)
    }

    private var arguments: PickyHubMeetingsPresentation.ImportArguments {
        let planned = suggestions.first { $0.id == plannedID }?.event
        return PickyHubMeetingsPresentation.importArguments(isText: file.isText, plannedEvent: planned, transcriber: transcriber, recordedAt: file.recordedAt)
    }

    private var fileRow: some View {
        HStack(spacing: 10) {
            Image(systemName: file.isText ? "doc.text" : "waveform")
                .pickyFont(size: 16, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.action)
                .frame(width: 34, height: 34)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(PickyHubTheme.Colors.actionTint))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: file.name)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(verbatim: PickyHubMeetingsPresentation.importMeta(durationMs: file.durationMs, bytes: file.bytes, recordedAt: file.recordedAt))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }

    private var scheduleChoices: some View {
        VStack(alignment: .leading, spacing: 6) {
            groupTitle("hub.meetings.import.sheet.event")
            ForEach(suggestions) { meeting in
                PickyHubMeetingImportRadio(
                    isOn: plannedID == meeting.id,
                    title: meeting.event.map { "\(PickyHubMeetingsPresentation.eventWhenText($0)) \(meeting.title)" } ?? meeting.title,
                    detail: eventDetail(meeting)
                ) { plannedID = meeting.id }
            }
            PickyHubMeetingImportRadio(
                isOn: plannedID == nil,
                title: L10n.t("hub.meetings.import.sheet.noEvent"),
                detail: L10n.t("hub.meetings.import.sheet.noEvent.detail")
            ) { plannedID = nil }
        }
    }

    private func eventDetail(_ meeting: PickyMeetingSummary) -> String {
        let count = meeting.people.count
        guard count > 0 else { return L10n.t("hub.meetings.import.sheet.overlaps") }
        return L10n.t("hub.meetings.import.sheet.overlapsAttendees", count)
    }

    /// The transcriber the import starts on, in one line with a way to change it. The three choices open only on request: most
    /// imports keep the one from the settings.
    @ViewBuilder private var transcriberChoices: some View {
        if isChoosingTranscriber {
            VStack(alignment: .leading, spacing: 6) {
                groupTitle("hub.meetings.import.sheet.transcriber")
                ForEach(PickyHubMeetingsPresentation.transcriberChoices, id: \.self) { choice in
                    PickyHubMeetingImportRadio(
                        isOn: transcriber == choice,
                        title: PickyHubMeetingsPresentation.transcriberName(choice),
                        detail: transcriberDetail(choice)
                    ) { transcriber = choice }
                }
            }
        } else {
            HStack(spacing: 10) {
                groupTitle("hub.meetings.import.sheet.transcriber")
                Text(verbatim: PickyHubMeetingsPresentation.transcriberName(transcriber))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                Spacer(minLength: 0)
                PickyHubTextLink(title: "hub.meetings.import.sheet.transcriber.change") { isChoosingTranscriber = true }
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 40)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .stroke(PickyHubTheme.Colors.borderSoft, lineWidth: 1)
            )
            .accessibilityElement(children: .contain)
        }
    }

    private func transcriberDetail(_ choice: String) -> String {
        switch choice {
        case PickyMeetingTranscriber.apple: L10n.t("hub.meetings.import.sheet.transcriber.apple")
        case PickyMeetingTranscriber.groqAccurate: L10n.t("hub.meetings.import.sheet.transcriber.groqAccurate")
        default: L10n.t("hub.meetings.import.sheet.transcriber.groqTurbo")
        }
    }

    /// A text file is read as it is: there is no choice to make, so the sheet says so.
    private var textNote: some View {
        VStack(alignment: .leading, spacing: 4) {
            groupTitle("hub.meetings.import.sheet.transcriber")
            Text(l10n: "hub.meetings.import.sheet.textOnly")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
        }
    }

    private func groupTitle(_ key: PickyL10nKey) -> some View {
        Text(l10n: key)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .accessibilityAddTraits(.isHeader)
    }
}

private struct PickyHubMeetingImportRadio: View {
    let isOn: Bool
    let title: String
    let detail: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: isOn ? "largecircle.fill.circle" : "circle")
                    .pickyFont(size: 13)
                    .foregroundColor(isOn ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                    .padding(.top, 1)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(verbatim: detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .stroke(isOn ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.borderSoft, lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? [.isSelected] : [])
    }
}
