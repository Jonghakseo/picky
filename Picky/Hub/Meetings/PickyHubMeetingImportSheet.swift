//
//  PickyHubMeetingImportSheet.swift
//  Picky
//
//  The confirmation before a file becomes a meeting (docs/meeting-mode-plan.md 4.3 and the approved mockup, scene 11): the file's
//  name, length and size, the planned meetings its recording time overlaps, and the transcriber (the setting, in one line,
//  unless the user opens the choices and picks another). A text transcript (txt, md, srt, vtt) has nothing to transcribe, so it has
//  no transcriber row and says so in a note.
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
            // A text file is read as it is, so there is no transcriber to choose; the notes say so.
            if !file.isText { PickyHubMeetingTranscriberChooser(transcriber: $transcriber) }
            note(file.isText ? "hub.meetings.import.sheet.note.text" : "hub.meetings.import.sheet.note")
            if file.isText { note("hub.meetings.import.sheet.note.text.event") }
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
                .pickyFont(size: 16, weight: .semibold) // design-token-exception: the file's icon inside its 34pt tile
                .foregroundColor(PickyHubTheme.Colors.action)
                .frame(width: 34, height: 34)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.actionTint))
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

    private func note(_ key: PickyL10nKey) -> some View {
        Text(l10n: key)
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func groupTitle(_ key: PickyL10nKey) -> some View {
        Text(l10n: key)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .accessibilityAddTraits(.isHeader)
    }
}

/// One choice of a short list in a meeting sheet: a radio with a line of detail under its title.
struct PickyHubMeetingImportRadio: View {
    let isOn: Bool
    let title: String
    let detail: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: isOn ? "largecircle.fill.circle" : "circle")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(isOn ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                    .padding(.top, 1) // design-token-exception: centers the radio circle on the first line of its title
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
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .padding(.vertical, DS.Spacing.space2)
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
