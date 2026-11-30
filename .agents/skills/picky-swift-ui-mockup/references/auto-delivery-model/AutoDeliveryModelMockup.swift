import AppKit
import SwiftUI
@testable import Picky

// Proposal only. Production code is unchanged.
// Settings > Models, the "Background work" part of the model card, rebuilt from the same production pieces
// PickyMainAgentSettingsContent uses: PickyHubSettingsCard, PickyHubSettingsSubheading, PickyHubSettingsRow (titleText init),
// PickyHubMenuPicker, pickyHubSettingsMenuWidth, pickySwitch(.hub), PickyHubSettingsDetails. Rows other than the new one keep
// today's localized copy. The model list is a fixed fixture so the render is stable.

let fastPattern = "anthropic/claude-haiku-4-5"
let modelFixture: [PickyNativeMenuOption<String>] = [
    .init(value: "anthropic/claude-haiku-4-5", title: "Claude Haiku 4.5"),
    .init(value: "anthropic/claude-sonnet-4-5", title: "Claude Sonnet 4.5"),
    .init(value: "openai-codex/gpt-5.4-mini", title: "GPT-5.4 mini"),
]

enum Variant { case today, proposalDefault, proposalChosen }

struct ModelMenuRow: View {
    let title: String
    let detail: String
    let followTitle: String
    @State var selection: String
    var divider = true

    var body: some View {
        PickyHubSettingsRow(
            titleText: Text(verbatim: title),
            detailText: Text(verbatim: detail),
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth,
            showsDivider: divider
        ) {
            PickyHubMenuPicker(
                title: title,
                selection: $selection,
                options: [PickyNativeMenuOption(value: "", title: followTitle)] + modelFixture
            )
            .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth)
        }
    }
}

struct PickleNamesRow: View {
    @State private var selection = ""
    var body: some View {
        PickyHubSettingsRow(
            titleText: Text(l10n: "settings.models.pickleNames"),
            detailText: Text(l10n: "settings.models.pickleNames.detail"),
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
        ) {
            HStack(spacing: DS.Spacing.space3) {
                Toggle(L10n.t("settings.models.pickleNames.toggle"), isOn: .constant(true))
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                PickyHubMenuPicker(
                    title: L10n.t("settings.models.pickleNames"),
                    selection: $selection,
                    options: [PickyNativeMenuOption(value: "", title: L10n.t("settings.models.pickleNames.taskFastValue", fastPattern))] + modelFixture
                )
                .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth)
            }
        }
    }
}

/// The lower part of Settings > Models: the background-work subheading, its rows, and the collapsed details.
struct BackgroundWorkSection: View {
    let variant: Variant

    var body: some View {
        PickyHubSettingsCard {
            PickyHubSettingsSubheading("settings.models.section.background")
            ModelMenuRow(title: L10n.t("settings.models.memoryCleanup"), detail: L10n.t("settings.models.memoryCleanup.detail"),
                         followTitle: L10n.t("settings.models.memoryCleanup.taskFastValue", fastPattern), selection: "")
            ModelMenuRow(title: L10n.t("settings.models.meetingNotes"), detail: L10n.t("settings.models.meetingNotes.detail"),
                         followTitle: L10n.t("settings.models.meetingNotes.taskFastValue", fastPattern), selection: "")
            ModelMenuRow(title: L10n.t("settings.models.virtualMeeting"), detail: L10n.t("settings.models.virtualMeeting.detail"),
                         followTitle: L10n.t("settings.models.virtualMeeting.taskFastValue", fastPattern), selection: "")
            PickleNamesRow()
            if variant != .today {
                ModelMenuRow(
                    title: "메시지 자동 전달",
                    detail: "작업 중인 피클에 보낸 메시지를 어떻게 전달할지 고르는 모델이에요. 정해 두지 않으면 작업 모델의 빠름 단계를 따라가요. 자동 전달 플러그인이 켜져 있을 때만 써요.",
                    followTitle: L10n.t("settings.models.pickleNames.taskFastValue", fastPattern),
                    selection: variant == .proposalChosen ? "anthropic/claude-sonnet-4-5" : ""
                )
            }
            PickyHubSettingsDetails(details: [
                "settings.taskModels.details.level",
                "settings.taskModels.details.subagents",
                "settings.taskModels.details.automatic",
                "settings.taskModels.details.apply",
                "settings.field.pickleModel.helpText",
            ])
        }
    }
}

// MARK: - Render

struct SceneSpec {
    let id: String
    let title: String
    let note: String
    let view: AnyView
    var width: CGFloat = 720 // design-token-exception: Hub settings content width the other Hub mockups use
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)

        let specs: [SceneSpec] = [
            .init(id: "01-today", title: "지금: 백그라운드 작업",
                  note: "설정 > 모델 카드의 아래쪽. 자동 전달은 '피클 이름' 행의 모델을 따라 씁니다(이름 설정이 비어 있으면 빠름 단계).",
                  view: AnyView(BackgroundWorkSection(variant: .today))),
            .init(id: "02-proposal-default", title: "제안: 메시지 자동 전달 행 (기본값)",
                  note: "맨 아래에 행 하나를 더합니다. 기본은 '빠름 단계 따르기'이고, 피클 이름 설정은 더 이상 보지 않습니다. 켜고 끄는 스위치는 플러그인 카드에만 둡니다.",
                  view: AnyView(BackgroundWorkSection(variant: .proposalDefault))),
            .init(id: "03-proposal-chosen", title: "제안: 모델을 직접 고른 경우",
                  note: "판단이 틀리면 작업이 끊기니, 이름 짓기보다 좋은 모델을 따로 고를 수 있습니다. thinking은 항상 minimal로 요청합니다.",
                  view: AnyView(BackgroundWorkSection(variant: .proposalChosen))),
            .init(id: "04-proposal-narrow", title: "제안: 좁은 창",
                  note: "Hub를 좁히면 메뉴가 설명 아래로 내려갑니다(production 행 규칙 그대로).",
                  view: AnyView(BackgroundWorkSection(variant: .proposalDefault)), width: 520), // design-token-exception: below stackedRowMinimumWidth (560)
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for spec in specs {
                for light in [false, true] { try render(spec, light: light, fontScale: 1, output: output, manifest: &manifest) }
            }
            try render(specs[1], light: false, fontScale: 1.3, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyHubSettingsCard, PickyHubSettingsSubheading, PickyHubSettingsRow, PickyHubMenuPicker, PickyHubSettingsDetails",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(_ spec: SceneSpec, light: Bool, fontScale: CGFloat, output: URL, manifest: inout [[String: Any]]) throws {
        let base = spec.view
            .environment(\.pickyHubContentWidth, spec.width)
            .frame(width: spec.width, alignment: .topLeading)
            .padding(DS.Spacing.space6)
            .background(PickyHubTheme.Colors.canvas)
            .environment(\.pickyAppFontScale, fontScale)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: base)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let fit = host.fittingSize
        let size = CGSize(width: ceil(fit.width), height: ceil(fit.height))
        guard size.width > 0, size.height > 0 else { throw NSError(domain: "Invalid geometry \(spec.id) \(size)", code: 1) }
        let view = base.frame(width: size.width, height: size.height, alignment: .topLeading)
        let bitmap = PickyRenderGalleryRasterizer.rasterize(view, logicalSize: size, scale: 2, appearance: light ? .aqua : .darkAqua)!
        let png = bitmap.representation(using: .png, properties: [:])!
        let suffix = fontScale == 1 ? "" : "-130"
        let name = "\(spec.id)-\(light ? "light" : "dark")\(suffix).png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        manifest.append(["id": spec.id + suffix, "title": spec.title + (fontScale == 1 ? "" : " (글자 130%)"), "note": spec.note, "file": name,
            "appearance": light ? "light" : "dark", "width": size.width, "height": size.height,
            "scale": fontScale, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh])
        print("\(name): \(Int(size.width))×\(Int(size.height))pt")
    }
}
