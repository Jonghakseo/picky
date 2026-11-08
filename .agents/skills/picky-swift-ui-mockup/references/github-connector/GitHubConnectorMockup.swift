import AppKit
import SwiftUI
@testable import Picky

// Proposal only (docs/github-connector-plan.md section 7). Production code is unchanged.
// The card reuses the production Hub theme, PickyHubButton, PickyHubInlineStatus,
// PickyHubConnectorStateLabel, and pickyHubCard; the Notion and Google cards in the
// page scene are the production PickyHubConnectorCard.

enum GitHubCardState {
    case notInstalled
    case installing(received: String, total: String, fraction: Double)
    case installFailed
    case signedOut
    case signingIn(code: String, remaining: String)
    case missingScopes(account: String)
    case connected(account: String, notice: String?, rows: [FollowedPR])
}

struct FollowedPR: Identifiable {
    enum Tone { case neutral, warning, success }
    var id: String { number }
    let number: String
    let title: String
    let detail: String
    let status: String
    let tone: Tone
    let symbol: String
}

struct ProposedGitHubCard: View {
    let state: GitHubCardState
    @State private var following = true

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Text(verbatim: "Pickle이 올린 PR을 지켜보다가 리뷰나 CI 결과가 오면 그 Pickle 카드에 알려요.")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, PickyHubTheme.Spacing.field)
            content
            if hasActions {
                Spacer(minLength: PickyHubTheme.Spacing.field)
                actions.padding(.top, PickyHubTheme.Spacing.field)
            }
            if let tool = toolLine {
                Text(verbatim: tool)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
    }

    private var header: some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
            Group {
                if let logo = MockAssets.image("github-logo") {
                    Image(nsImage: logo).renderingMode(.original).resizable().scaledToFit()
                } else {
                    Text(Image(systemName: "chevron.left.forwardslash.chevron.right")).foregroundColor(.black)
                }
            }
            .frame(width: 22, height: 22)
            .frame(width: 34, height: 34)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).fill(Color.white))
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).stroke(Color.black.opacity(0.12), lineWidth: 1))
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "GitHub")
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                if let label = stateLabel {
                    PickyHubConnectorStateLabel(label: label)
                } else {
                    Text(verbatim: "gh 로그인으로 연결 · 브라우저에서 로그인")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
            Spacer(minLength: 0)
        }
    }

    private var stateLabel: PickyConnectorCardPresentation.StateLabel? {
        switch state {
        case .installing, .signingIn:
            return .init(systemImage: "arrow.triangle.2.circlepath", text: "연결 중", accessibilityText: "연결 중", tone: .neutral)
        case .missingScopes:
            return .init(systemImage: "person.badge.key", text: "권한 추가 필요", accessibilityText: "권한 추가 필요", tone: .warning)
        case .connected(let account, _, _):
            return .init(systemImage: "checkmark.circle.fill", text: "@\(account)", accessibilityText: "연결됨 · @\(account)", tone: .success)
        default:
            return nil
        }
    }

    @ViewBuilder private var content: some View {
        switch state {
        case .notInstalled:
            status(.neutral, "이 Mac에 GitHub 도구(gh)가 없어요. 준비하기를 누르면 GitHub 공식 배포본(약 14MB)을 받아 Picky에서 써요.")
        case .installing(let received, let total, let fraction):
            VStack(alignment: .leading, spacing: 6) {
                ProgressView(value: fraction)
                    .progressViewStyle(.linear)
                    .tint(PickyHubTheme.Colors.action)
                Text(verbatim: "GitHub 도구를 받는 중이에요 · \(received) / \(total)")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            .padding(.top, PickyHubTheme.Spacing.field)
        case .installFailed:
            status(.error, "받은 파일이 GitHub 공식 배포본인지 확인하지 못해서 지웠어요. 네트워크를 확인하고 다시 시도하세요.")
        case .signedOut:
            status(.neutral, "GitHub 계정으로 로그인하면 연결돼요. 터미널은 열지 않아도 돼요.")
        case .signingIn(let code, let remaining):
            codePanel(code: code, remaining: remaining)
        case .missingScopes(let account):
            status(.warning, "@\(account) 계정에 비공개 저장소의 PR을 읽을 권한이 없어요. 권한 추가를 누르면 브라우저에서 한 번 더 승인해요.")
        case .connected(_, let notice, let rows):
            if let notice { status(.neutral, notice) }
            followToggle.padding(.top, PickyHubTheme.Spacing.field)
            if following, !rows.isEmpty {
                followedList(rows).padding(.top, PickyHubTheme.Spacing.field)
            }
        }
    }

    private func status(_ tone: PickyHubInlineStatusTone, _ message: String) -> some View {
        PickyHubInlineStatus(tone: tone, message: message)
            .padding(.top, PickyHubTheme.Spacing.field)
    }

    private func codePanel(code: String, remaining: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: "브라우저에서 이 코드를 입력하세요")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            Text(verbatim: code)
                .pickyFont(size: 26, weight: .semibold, design: .monospaced)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .kerning(2)
            Text(verbatim: "\(remaining) 남음 · 승인하면 자동으로 연결돼요")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas)
        .padding(.top, PickyHubTheme.Spacing.field)
    }

    private var followToggle: some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "PR 지켜보기")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: "Pickle 작업 폴더의 브랜치로 열린 PR을 자동으로 지켜봐요. PR마다 자동관리를 켜려면 Pickle 카드의 PR 배지를 누르세요.")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Toggle("PR 지켜보기", isOn: $following)
                .labelsHidden()
                .toggleStyle(.switch)
                .tint(PickyHubTheme.Colors.action)
        }
    }

    private func followedList(_ rows: [FollowedPR]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: "지켜보는 PR \(rows.count)개")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            ForEach(rows) { row in
                HStack(alignment: .center, spacing: 8) {
                    Text(Image(systemName: "arrow.triangle.pull"))
                        .pickyFont(size: 12, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: "#\(row.number) \(row.title)")
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Text(verbatim: row.detail)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Spacer(minLength: 6)
                    HStack(spacing: 4) {
                        Text(Image(systemName: row.symbol))
                            .pickyFont(size: 11, weight: .medium)
                            .foregroundColor(color(row.tone))
                        Text(verbatim: row.status)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    }
                    .fixedSize()
                }
                .padding(.horizontal, DS.Spacing.space3)
                .padding(.vertical, DS.Spacing.space2)
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.canvas))
                .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).stroke(PickyHubTheme.Colors.borderSoft, lineWidth: 1))
            }
        }
    }

    private func color(_ tone: FollowedPR.Tone) -> Color {
        switch tone {
        case .neutral: PickyHubTheme.Colors.textTertiary
        case .warning: PickyHubTheme.Colors.warning
        case .success: PickyHubTheme.Colors.success
        }
    }

    private var hasActions: Bool {
        if case .connected = state { return false }
        return true
    }

    @ViewBuilder private var actions: some View {
        PickyHubWrappingHStack(spacing: PickyHubTheme.Spacing.related) {
            switch state {
            case .notInstalled:
                PickyHubButton(title: "GitHub 준비하기", role: .primary, titleIsLiteral: true) {}
            case .installing:
                PickyHubButton(title: "GitHub 준비하기", role: .primary, isBusy: true, titleIsLiteral: true) {}
                PickyHubButton(title: "취소", role: .secondary, titleIsLiteral: true) {}
            case .installFailed:
                PickyHubButton(title: "다시 시도", role: .primary, titleIsLiteral: true) {}
            case .signedOut:
                PickyHubButton(title: "GitHub 로그인", role: .primary, titleIsLiteral: true) {}
            case .signingIn:
                PickyHubButton(title: "코드 복사하고 GitHub 열기", role: .primary, systemImage: "arrow.up.right", titleIsLiteral: true) {}
                PickyHubButton(title: "취소", role: .secondary, titleIsLiteral: true) {}
            case .missingScopes:
                PickyHubButton(title: "권한 추가", role: .primary, titleIsLiteral: true) {}
            case .connected:
                EmptyView()
            }
        }
    }

    private var toolLine: String? {
        switch state {
        case .notInstalled, .installing, .installFailed: nil
        case .signedOut, .signingIn, .missingScopes: "gh 2.99.0 · Homebrew"
        case .connected: "gh 2.103.3 · Picky가 받은 도구"
        }
    }
}

enum MockAssets {
    /// The harness bundle has no asset catalog; read the logos from the Debug Picky.app the module came from.
    static let pickyApp: Bundle? = {
        let dd = ProcessInfo.processInfo.environment["PICKY_DERIVED_DATA_PATH"]
            ?? (NSHomeDirectory() + "/Library/Caches/Picky/AgentDD")
        return Bundle(path: dd + "/Build/Products/Debug/Picky.app")
    }()
    static func image(_ name: String) -> NSImage? { pickyApp?.image(forResource: name) }
}

struct SceneSpec {
    let id: String
    let title: String
    let note: String
    let state: GitHubCardState?
    var page = false
}

struct CardScene: View {
    let spec: SceneSpec
    let width: CGFloat

    var body: some View {
        Group {
            if spec.page { page } else if let state = spec.state { ProposedGitHubCard(state: state) }
        }
        .padding(24)
        .frame(width: width, alignment: .topLeading)
        .background(PickyHubTheme.Colors.canvas)
    }

    /// The services grid as the Integrations page lays it out at its 780pt content width.
    private var page: some View {
        let notion = PickyConnectorCardPresentation.make(PickyConnectorStatus(id: .notion, state: .connected, toolCount: 14), isConnecting: false)
        let google = PickyConnectorCardPresentation.make(PickyConnectorStatus(id: .google, state: .disconnected), isConnecting: false)
        return VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            Text("hub.connectors.intro")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            LazyVGrid(
                columns: Array(repeating: GridItem(.flexible(), spacing: PickyHubTheme.Spacing.field, alignment: .top), count: 2),
                alignment: .leading,
                spacing: PickyHubTheme.Spacing.field
            ) {
                PickyHubConnectorCard(id: .notion, presentation: notion, onAction: { _ in })
                PickyHubConnectorCard(id: .google, presentation: google, onAction: { _ in })
                ProposedGitHubCard(state: .signedOut)
            }
        }
    }
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        // Production cards look their logos up in the main bundle; give the harness the Debug app's catalog
        // before AppKit loads the (empty) one.
        if let source = MockAssets.pickyApp?.url(forResource: "Assets", withExtension: "car"),
           let resources = Bundle.main.resourceURL {
            do { try FileManager.default.copyItem(at: source, to: resources.appendingPathComponent("Assets.car")) }
            catch { print("asset catalog copy failed: \(error)") }
        }
        _ = NSApplication.shared // Never activate, show a window, or launch Picky.
        NSApp.setActivationPolicy(.prohibited)

        let rows = [
            FollowedPR(number: "812", title: "결제 캐시 플래그 정리", detail: "orbitlab/api · 결제 캐시 정리 Pickle", status: "리뷰 2개", tone: .neutral, symbol: "text.bubble"),
            FollowedPR(number: "809", title: "리마인더 첨부 보관 위치 변경", detail: "Jonghakseo/picky · 리마인더 Pickle", status: "CI 실패", tone: .warning, symbol: "xmark.octagon"),
            FollowedPR(number: "801", title: "독 레이아웃 이동 기준 정리", detail: "Jonghakseo/picky · 독 정리 Pickle", status: "승인됨", tone: .success, symbol: "checkmark.circle"),
        ]
        var changedRows = rows
        changedRows[1] = FollowedPR(number: "809", title: "리마인더 첨부 보관 위치 변경", detail: "Jonghakseo/picky · 리마인더 Pickle", status: "볼 수 없어요", tone: .warning, symbol: "eye.slash")

        let specs: [SceneSpec] = [
            .init(id: "00-page", title: "통합 페이지 배치", note: "Notion·Google은 production 카드, GitHub만 제안 카드입니다. 로그인 필요 상태를 넣었습니다.", state: nil, page: true),
            .init(id: "01-not-installed", title: "gh 없음", note: "Homebrew나 관리자 암호 없이 공식 배포본을 받는다는 사실만 알립니다.", state: .notInstalled),
            .init(id: "02-installing", title: "준비 중", note: "내려받기 진행률. 확인(SHA256, GitHub 서명)까지 이 상태에 포함합니다.", state: .installing(received: "8.6MB", total: "14MB", fraction: 0.62)),
            .init(id: "03-install-failed", title: "준비 실패", note: "확인에 실패한 파일은 지우고 그대로 실패로 알립니다.", state: .installFailed),
            .init(id: "04-signed-out", title: "로그인 필요", note: "gh는 있지만 github.com에 로그인된 계정이 없을 때. 아래에 어떤 gh를 쓰는지 표시합니다.", state: .signedOut),
            .init(id: "05-signing-in", title: "로그인 중", note: "gh가 stderr로 준 일회용 코드를 크게 보여 줍니다. 브라우저는 버튼을 눌렀을 때만 엽니다. 5분 제한.", state: .signingIn(code: "8F2C-41DA", remaining: "4:12")),
            .init(id: "06-missing-scopes", title: "권한 부족", note: "토큰 범위에 repo가 없을 때만 나타납니다. 웹 로그인 사용자는 거의 보지 않습니다.", state: .missingScopes(account: "Jonghakseo")),
            .init(id: "07-connected", title: "연결됨, PR 지켜보기 켬", note: "연결 해제 버튼은 두지 않습니다(로그아웃은 gh의 일). 지켜보는 PR의 최근 상태를 보여 줍니다.", state: .connected(account: "Jonghakseo", notice: nil, rows: rows)),
            .init(id: "08-account-changed", title: "gh 계정이 바뀜", note: "gh auth switch를 감지하면 한 번 알리고, 새 계정이 읽을 수 없는 PR은 행에 \"볼 수 없어요\"로 표시합니다. 이유는 위 안내 줄이 말합니다.", state: .connected(account: "orbitlab-dev", notice: "gh 계정이 @Jonghakseo에서 @orbitlab-dev로 바뀌었어요. 이제 이 계정으로 PR을 확인해요.", rows: changedRows)),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for spec in specs {
                let width: CGFloat = spec.page ? 780 + 48 : 382 + 48
                for light in [false, true] {
                    try render(spec, light: light, width: width, fontScale: 1, output: output, manifest: &manifest)
                }
            }
            try render(specs[5], light: false, width: 382 + 48, fontScale: 1.3, output: output, manifest: &manifest)
            try render(specs[8], light: false, width: 382 + 48, fontScale: 1.3, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyHubTheme, PickyHubButton, PickyHubInlineStatus, PickyHubConnectorStateLabel, PickyHubConnectorCard (Notion, Google)",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(_ spec: SceneSpec, light: Bool, width: CGFloat, fontScale: CGFloat, output: URL, manifest: inout [[String: Any]]) throws {
        let view = CardScene(spec: spec, width: width)
            .environment(\.pickyAppFontScale, fontScale)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: view)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let size = host.fittingSize
        guard abs(size.width - width) < 1, size.height > 0 else { throw NSError(domain: "Invalid geometry \(size)", code: 1) }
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
