//
//  PickyHubMeetingTranscriberChooser.swift
//  Picky
//
//  The transcriber a transcription is about to run with, in one line with a way to change it. The three choices (Apple on this
//  Mac, Groq fast, Groq accurate) open only on request: most runs keep the one they start on. The import sheet and the dialog that
//  asks to transcribe again after the speaker count changed share it.
//

import SwiftUI

struct PickyHubMeetingTranscriberChooser: View {
    @Binding var transcriber: String
    /// Whether the three transcribers are listed; it opens on the one it starts with.
    @State private var isChoosing: Bool

    /// `startsOpen` lists the choices from the start, for a place where choosing is the point (and for renders, which cannot press 바꾸기).
    init(transcriber: Binding<String>, startsOpen: Bool = false) {
        _transcriber = transcriber
        _isChoosing = State(initialValue: startsOpen)
    }

    var body: some View {
        if isChoosing {
            VStack(alignment: .leading, spacing: 6) {
                title
                ForEach(PickyHubMeetingsPresentation.transcriberChoices, id: \.self) { choice in
                    PickyHubMeetingImportRadio(
                        isOn: transcriber == choice,
                        title: PickyHubMeetingsPresentation.transcriberName(choice),
                        detail: Self.detail(choice)
                    ) { transcriber = choice }
                }
            }
        } else {
            HStack(spacing: 10) {
                title
                Text(verbatim: PickyHubMeetingsPresentation.transcriberName(transcriber))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                Spacer(minLength: 0)
                PickyHubTextLink(title: "hub.meetings.import.sheet.transcriber.change") { isChoosing = true }
            }
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .frame(minHeight: 40)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .stroke(PickyHubTheme.Colors.borderSoft, lineWidth: 1)
            )
            .accessibilityElement(children: .contain)
        }
    }

    private var title: some View {
        Text(l10n: "hub.meetings.import.sheet.transcriber")
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .accessibilityAddTraits(.isHeader)
    }

    private static func detail(_ choice: String) -> String {
        switch choice {
        case PickyMeetingTranscriber.apple: L10n.t("hub.meetings.import.sheet.transcriber.apple")
        case PickyMeetingTranscriber.groqAccurate: L10n.t("hub.meetings.import.sheet.transcriber.groqAccurate")
        default: L10n.t("hub.meetings.import.sheet.transcriber.groqTurbo")
        }
    }
}
