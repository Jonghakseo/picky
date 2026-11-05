import AppKit
import SwiftUI
@testable import Picky

// Proposal only. Production code is unchanged.
// Reuses PickyHubTheme, PickyHubButton, PickyHubModalHeader, PickyHubInlineStatus,
// pickyHubCard, and pickyHubInputChrome. The modal chrome (radius, fill, border)
// copies PickyHubModalOverlay; dialog width 560pt matches presentAddDialog.
// Menu pickers and text fields are drawn as static faces so the offscreen render is stable.

// MARK: - Small building blocks

struct FieldLabel: View {
    let title: String
    var hint: String? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            if let hint {
                Text(verbatim: hint)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct StaticInput: View {
    let text: String
    var placeholder = false
    var mono = true
    var focused = false
    var trailing: String? = nil
    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: text)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular, design: mono ? .monospaced : .default)
                .foregroundColor(placeholder ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 0)
            if let trailing {
                Text(Image(systemName: trailing))
                    .pickyFont(size: 11, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
        .pickyHubInputChrome(isFocused: focused)
    }
}

struct StaticMenu: View {
    let text: String
    var body: some View {
        HStack(spacing: 8) {
            Text(verbatim: text)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Text(Image(systemName: "chevron.down"))
                .pickyFont(size: 10, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
        }
        .pickyHubInputChrome(isFocused: false)
        .fixedSize()
    }
}

struct ScopeRow: View {
    var value = "메인 에이전트와 피클"
    var body: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Text(verbatim: "사용 범위")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            StaticMenu(text: value)
        }
    }
}

/// Two-tab switch at the top of the add dialog.
struct ModeTabs: View {
    let selected: Int
    var body: some View {
        HStack(spacing: 2) {
            tab("Picky에게 부탁", symbol: "sparkles", index: 0)
            tab("직접 입력", symbol: "curlybraces", index: 1)
        }
        .padding(3)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control + 2, style: .continuous).fill(PickyHubTheme.Colors.navHighlight))
        .fixedSize()
    }
    private func tab(_ title: String, symbol: String, index: Int) -> some View {
        let on = index == selected
        return HStack(spacing: 5) {
            Text(Image(systemName: symbol)).pickyFont(size: 11, weight: .medium)
            Text(verbatim: title).pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: on ? .semibold : .medium)
        }
        .foregroundColor(on ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
        .padding(.horizontal, 12)
        .frame(height: 26)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
            .fill(on ? PickyHubTheme.Colors.modal : Color.clear)
            .shadow(color: on ? PickyHubTheme.Shadow.subtleColor : .clear, radius: 3, y: 1))
    }
}

struct Chip: View {
    let text: String
    var body: some View {
        Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, 10)
            .frame(height: 24)
            .background(Capsule().fill(PickyHubTheme.Colors.surface))
            .overlay(Capsule().stroke(PickyHubTheme.Colors.border, lineWidth: 1))
    }
}

/// One row of the "this is what will be written" summary.
struct SummaryRow: View {
    let label: String
    let value: String
    var mono = true
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(verbatim: label)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: 64, alignment: .leading)
            Text(verbatim: value)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular, design: mono ? .monospaced : .default)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
    }
}

struct SummaryBox<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface)
    }
}

struct SecretField: View {
    let key: String
    let filled: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(Image(systemName: "key.fill"))
                    .pickyFont(size: 11, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.warning)
                Text(verbatim: key)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: "직접 넣어 주세요")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            StaticInput(text: filled ? "••••••••••••••••••••" : "ghp_로 시작하는 토큰", placeholder: !filled, mono: filled, focused: !filled, trailing: filled ? "eye" : nil)
            Text(verbatim: "Picky에게 보내지 않고 설정 파일에만 저장해요. 토큰 만드는 곳: github.com/settings/tokens")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

enum StepState { case done, running, pending, failed }

struct StepRow: View {
    let title: String
    var detail: String? = nil
    let state: StepState
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Group {
                switch state {
                case .done: Text(Image(systemName: "checkmark.circle.fill")).foregroundColor(PickyHubTheme.Colors.success)
                case .running: Text(Image(systemName: "circle.dotted")).foregroundColor(PickyHubTheme.Colors.action)
                case .pending: Text(Image(systemName: "circle")).foregroundColor(PickyHubTheme.Colors.muted)
                case .failed: Text(Image(systemName: "exclamationmark.triangle.fill")).foregroundColor(DS.Colors.destructiveText)
                }
            }
            .pickyFont(size: 12, weight: .medium)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: state == .running ? .semibold : .regular)
                    .foregroundColor(state == .pending ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary)
                if let detail {
                    Text(verbatim: detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
    }
}

struct DiffRow: View {
    let label: String
    let before: String
    let after: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: label)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            line("−", before, DS.Colors.destructiveText, PickyHubTheme.Colors.dangerTint)
            line("+", after, PickyHubTheme.Colors.success, PickyHubTheme.Colors.successBackground.opacity(0.6))
        }
    }
    private func line(_ sign: String, _ text: String, _ tint: Color, _ fill: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: sign).foregroundColor(tint)
            Text(verbatim: text).foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(fill))
    }
}

struct Footer: View {
    var leading: String? = nil
    var secondary: String? = "common.cancel"
    let primary: String
    var primaryBusy = false
    var primaryEnabled = true
    var body: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            if let leading {
                Text(verbatim: leading)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.action)
            }
            Spacer(minLength: 0)
            if let secondary {
                PickyHubButton(title: secondary, role: .secondary, titleIsLiteral: secondary != "common.cancel", action: {})
            }
            PickyHubButton(title: primary, role: .primary, isBusy: primaryBusy, isEnabled: primaryEnabled, titleIsLiteral: true, action: {})
        }
    }
}

/// Modal chrome copied from PickyHubModalOverlay.
struct ModalChrome<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) { content }
            .padding(PickyHubTheme.Spacing.cardInset)
            .frame(width: 560, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).fill(PickyHubTheme.Colors.modal))
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).stroke(PickyHubTheme.Colors.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous))
    }
}

// MARK: - Add dialog

enum AddStep {
    case askEmpty, askTyped, working, reviewOAuth, reviewSecret, verifying, fixed, connected, manual
}

struct AddDialog: View {
    let step: AddStep
    var body: some View {
        ModalChrome {
            PickyHubModalHeader(title: "MCP 서버 추가", onClose: {})
            switch step {
            case .askEmpty, .askTyped: ask
            case .working: working
            case .reviewOAuth: reviewOAuth
            case .reviewSecret: reviewSecret
            case .verifying: verifying
            case .fixed: fixed
            case .connected: connected
            case .manual: manual
            }
        }
    }

    private var ask: some View {
        let typed = step == .askTyped
        return VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            ModeTabs(selected: 0)
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                FieldLabel(title: "무엇을 연결할까요?")
                Text(verbatim: typed
                     ? "Sentry 연결해줘. 조직은 orbitlab이고 이슈랑 이벤트 조회만 되면 돼."
                     : "서비스 이름, 설치 문서 링크, README 내용 무엇이든 괜찮아요.")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(typed ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
                    .frame(maxWidth: .infinity, minHeight: 72, alignment: .topLeading)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubInputChrome(isFocused: true, isMultiline: true)
                if !typed {
                    HStack(spacing: 6) {
                        Chip(text: "Sentry")
                        Chip(text: "Linear")
                        Chip(text: "GitHub")
                        Chip(text: "Figma")
                        Chip(text: "내 컴퓨터 폴더 읽기")
                    }
                }
            }
            PickyHubInlineStatus(tone: .neutral, message: "Picky가 공식 문서를 찾아 설정을 만들어요. 저장하기 전에 무엇을 바꾸는지 보여 드리고, 토큰은 마지막에 직접 넣어요.")
            Footer(primary: "부탁하기", primaryEnabled: typed)
        }
    }

    private var working: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            Text(verbatim: "“Sentry 연결해줘. 조직은 orbitlab이고…”")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            SummaryBox {
                StepRow(title: "공식 문서 찾기", detail: "docs.sentry.io › Sentry MCP Server", state: .done)
                StepRow(title: "설정 만들기", detail: "원격 서버(HTTP)와 OAuth 로그인 방식을 고르는 중", state: .running)
                StepRow(title: "연결해서 도구 확인하기", state: .pending)
            }
            PickyHubInlineStatus(tone: .neutral, message: "창을 닫아도 계속 준비해요. 준비되면 MCP 목록에서 검토할 수 있어요.")
            Footer(secondary: "그만두기", primary: "창 닫기")
        }
    }

    private var reviewOAuth: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            FieldLabel(title: "이렇게 연결할게요", hint: "아직 저장하지 않았어요. 연결을 누르면 설정 파일에 추가하고 바로 연결해 봐요.")
            SummaryBox {
                SummaryRow(label: "이름", value: "sentry")
                SummaryRow(label: "방식", value: "원격 서버(HTTP) · Sentry 계정으로 로그인", mono: false)
                SummaryRow(label: "주소", value: "https://mcp.sentry.dev/mcp")
                SummaryRow(label: "근거", value: "docs.sentry.io/product/sentry-mcp", mono: false)
            }
            PickyHubInlineStatus(tone: .neutral, message: "연결하면 브라우저에서 Sentry 로그인을 한 번 해야 해요. 토큰을 따로 만들 필요는 없어요.")
            ScopeRow()
            Footer(leading: "JSON으로 보기", secondary: "다시 부탁", primary: "연결")
        }
    }

    private var reviewSecret: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            FieldLabel(title: "이렇게 연결할게요", hint: "아직 저장하지 않았어요. 토큰을 넣고 연결을 누르면 추가하고 바로 연결해 봐요.")
            SummaryBox {
                SummaryRow(label: "이름", value: "github")
                SummaryRow(label: "방식", value: "내 Mac에서 실행(stdio)", mono: false)
                SummaryRow(label: "명령", value: "npx -y @modelcontextprotocol/server-github")
                SummaryRow(label: "근거", value: "github.com/github/github-mcp-server", mono: false)
            }
            SecretField(key: "GITHUB_PERSONAL_ACCESS_TOKEN", filled: false)
            ScopeRow()
            Footer(leading: "JSON으로 보기", secondary: "다시 부탁", primary: "연결", primaryEnabled: false)
        }
    }

    private var verifying: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            SummaryBox {
                StepRow(title: "공식 문서 찾기", state: .done)
                StepRow(title: "설정 만들기", state: .done)
                StepRow(title: "연결해서 도구 확인하기", detail: "github 서버를 시작하는 중이에요. 처음에는 패키지를 내려받느라 조금 걸려요.", state: .running)
            }
            Footer(secondary: nil, primary: "창 닫기")
        }
    }

    private var fixed: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubInlineStatus(tone: .warning, message: "처음 설정으로는 연결되지 않아서 Picky가 고쳤어요.")
            SummaryBox {
                Text(verbatim: "오류: npm ERR! 404 '@modelcontextprotocol/server-github' is deprecated")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: "이 패키지는 더 이상 배포되지 않아서 GitHub 공식 원격 서버로 바꿨어요. 토큰은 그대로 써요.")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                DiffRow(label: "방식", before: "stdio · npx -y @modelcontextprotocol/server-github", after: "HTTP · https://api.githubcopilot.com/mcp/")
                DiffRow(label: "토큰 위치", before: "env.GITHUB_PERSONAL_ACCESS_TOKEN", after: "headers.Authorization")
            }
            Footer(secondary: "그만두기", primary: "고친 설정으로 연결")
        }
    }

    private var connected: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(spacing: 10) {
                Text(Image(systemName: "checkmark.circle.fill"))
                    .pickyFont(size: 22, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.success)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "sentry 연결됨")
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text(verbatim: "도구 12개를 쓸 수 있어요 · 메인 에이전트와 피클")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
            SummaryBox {
                Text(verbatim: "search_issues · get_issue_details · search_events · find_organizations · find_projects · get_trace_details 외 6개")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            PickyHubInlineStatus(tone: .neutral, message: "이제 “orbitlab 최근 에러 보여줘”처럼 말하면 Picky가 이 도구를 써요.")
            Footer(secondary: nil, primary: "완료")
        }
    }

    private var manual: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            ModeTabs(selected: 1)
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                FieldLabel(title: "이름")
                StaticInput(text: "sentry", placeholder: true)
                Text(verbatim: "영문, 숫자, _, -만 쓸 수 있어요. 붙여 넣은 설정에 이름이 있으면 비워 두세요.")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                FieldLabel(title: "설정(JSON)")
                Text(verbatim: "")
                    .frame(maxWidth: .infinity, minHeight: 150)
                    .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas)
                Text(verbatim: "stdio 서버는 command와 args를, HTTP 서버는 url을 넣어 주세요. mcpServers 블록을 통째로 붙여 넣어도 돼요.")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ScopeRow()
            Footer(primary: "추가")
        }
    }
}

// MARK: - Edit dialog

enum EditMode { case stdio, http, json, askReview }

struct EditDialog: View {
    let mode: EditMode
    var body: some View {
        ModalChrome {
            PickyHubModalHeader(meta: meta, title: title, onClose: {})
            askBar
            switch mode {
            case .stdio: stdioForm
            case .http: httpForm
            case .json: jsonForm
            case .askReview: askReview
            }
        }
    }

    private var title: String { mode == .http ? "sentry 편집" : "github 편집" }
    private var meta: String {
        switch mode {
        case .http: "HTTP · 연결됨 · 도구 12개"
        default: "stdio · 연결됨 · 도구 26개"
        }
    }

    /// Natural-language edits share the add flow's review step.
    private var askBar: some View {
        HStack(spacing: 8) {
            Text(Image(systemName: "sparkles"))
                .pickyFont(size: 12, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.action)
            Text(verbatim: mode == .askReview ? "회사 GitHub Enterprise 주소로 바꿔줘" : "바꾸고 싶은 걸 말로 적어도 돼요")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(mode == .askReview ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
            Spacer(minLength: 0)
            Text(verbatim: "부탁")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.action)
        }
        .pickyHubInputChrome(isFocused: false)
    }

    private var stdioForm: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                FieldLabel(title: "실행 명령")
                StaticInput(text: "docker")
            }
            VStack(alignment: .leading, spacing: 6) {
                FieldLabel(title: "인자", hint: "한 줄에 하나씩 적어요. 위에서부터 순서대로 넘겨요.")
                Text(verbatim: "run\n-i\n--rm\n-e\nGITHUB_PERSONAL_ACCESS_TOKEN\nghcr.io/github/github-mcp-server")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineSpacing(3)
                    .frame(maxWidth: .infinity, alignment: .topLeading)
                    .pickyHubInputChrome(isFocused: false, isMultiline: true)
            }
            VStack(alignment: .leading, spacing: 6) {
                FieldLabel(title: "환경 변수", hint: "값은 가려서 보여 줘요. 눈 모양을 누르면 잠깐 보여요.")
                keyValue("GITHUB_PERSONAL_ACCESS_TOKEN", "••••••••••••••••••••", secret: true)
                keyValue("GITHUB_TOOLSETS", "repos,issues,pull_requests", secret: false)
                addLink("환경 변수 추가")
            }
            ScopeRow()
            PickyHubInlineStatus(tone: .neutral, message: "저장하면 이 서버를 다시 연결해요.")
            Footer(leading: "원본 JSON", primary: "저장")
        }
    }

    private var httpForm: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                FieldLabel(title: "서버 주소")
                StaticInput(text: "https://mcp.sentry.dev/mcp/orbitlab", focused: true)
            }
            VStack(alignment: .leading, spacing: 6) {
                FieldLabel(title: "헤더", hint: "Authorization 헤더가 없으면 Sentry 계정 로그인으로 연결해요.")
                Text(verbatim: "헤더 없음")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                addLink("헤더 추가")
            }
            ScopeRow(value: "메인 에이전트만")
            PickyHubInlineStatus(tone: .warning, message: "주소를 바꾸면 Sentry에 다시 로그인해야 할 수 있어요.")
            Footer(leading: "원본 JSON", primary: "저장")
        }
    }

    private var jsonForm: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                FieldLabel(title: "원본 JSON", hint: "github 항목만 보여요. 다른 서버 설정은 그대로 둬요.")
                Text(verbatim: """
                {
                  "command": "docker",
                  "args": ["run", "-i", "--rm", "-e",
                           "GITHUB_PERSONAL_ACCESS_TOKEN",
                           "ghcr.io/github/github-mcp-server"],
                  "env": {
                    "GITHUB_PERSONAL_ACCESS_TOKEN": "••••••••",
                    "GITHUB_TOOLSETS": "repos,issues,pull_requests"
                  }
                }
                """)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .padding(PickyHubTheme.Spacing.related + 2)
                    .frame(maxWidth: .infinity, alignment: .topLeading)
                    .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas)
                Text(verbatim: "가린 값(••••)을 그대로 두면 기존 값을 유지해요.")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            Footer(leading: "입력 칸으로 보기", primary: "저장")
        }
    }

    private var askReview: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            FieldLabel(title: "이렇게 바꿀게요", hint: "아직 저장하지 않았어요.")
            SummaryBox {
                DiffRow(label: "인자에 추가", before: "(없음)", after: "-e GITHUB_HOST")
                DiffRow(label: "환경 변수", before: "(없음)", after: "GITHUB_HOST = https://github.orbitlab.example")
                Text(verbatim: "토큰은 Enterprise 서버에서 새로 만들어야 해요.")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            SecretField(key: "GITHUB_PERSONAL_ACCESS_TOKEN", filled: true)
            Footer(secondary: "되돌리기", primary: "저장하고 다시 연결")
        }
    }

    private func addLink(_ text: String) -> some View {
        HStack(spacing: 4) {
            Text(Image(systemName: "plus"))
            Text(verbatim: text)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
        .foregroundColor(PickyHubTheme.Colors.action)
    }

    private func keyValue(_ key: String, _ value: String, secret: Bool) -> some View {
        HStack(spacing: 6) {
            StaticInput(text: key).frame(width: 236)
            StaticInput(text: value, trailing: secret ? "eye" : nil)
            Text(Image(systemName: "minus.circle"))
                .pickyFont(size: 13, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
        }
    }
}

// MARK: - Server list (Integrations page section)

struct ServerCard: View {
    let name: String
    let state: String
    let symbol: String
    let tint: Color
    let transport: String
    var pending = false
    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: name)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                HStack(spacing: 4) {
                    Text(Image(systemName: symbol)).pickyFont(size: 11, weight: .medium).foregroundColor(tint)
                    Text(verbatim: state)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                }
                Spacer(minLength: 0)
                if !pending {
                    Capsule().fill(PickyHubTheme.Colors.action).frame(width: 32, height: 18)
                        .overlay(Circle().fill(.white).frame(width: 14).offset(x: 7))
                }
            }
            Text(verbatim: transport)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .lineLimit(1).truncationMode(.middle)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if pending {
                    Text(verbatim: "Picky가 설정을 만들었어요. 저장 전에 확인해 주세요.")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    Spacer(minLength: 0)
                    PickyHubButton(title: "그만두기", role: .secondary, titleIsLiteral: true, action: {})
                    PickyHubButton(title: "검토하기", role: .primary, titleIsLiteral: true, action: {})
                } else {
                    Text(verbatim: "사용 범위").pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    StaticMenu(text: "메인 에이전트와 피클")
                    Spacer(minLength: 0)
                    PickyHubButton(title: "hub.mcp.tools.view", role: .secondary, action: {})
                    PickyHubButton(title: "편집", role: .secondary, systemImage: "slider.horizontal.3", titleIsLiteral: true, action: {})
                    PickyHubButton(title: "hub.plugins.card.remove", role: .danger, action: {})
                }
            }
            .padding(.top, PickyHubTheme.Spacing.related)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: pending ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.surface,
                      border: pending ? PickyHubTheme.Colors.action.opacity(0.5) : PickyHubTheme.Colors.border)
    }
}

struct ListScene: View {
    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text("hub.mcp.intro")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    PickyHubButton(title: "hub.mcp.add", role: .primary, systemImage: "plus", action: {})
                    PickyHubButton(title: "hub.stats.refresh", role: .secondary, systemImage: "arrow.clockwise", action: {})
                    PickyHubButton(title: "hub.mcp.openConfig", role: .secondary, action: {})
                }
                .padding(.top, PickyHubTheme.Spacing.related)
            }
            .padding(PickyHubTheme.Spacing.cardInset)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.surface)
            ServerCard(name: "linear", state: "검토 대기", symbol: "sparkles", tint: PickyHubTheme.Colors.action,
                       transport: "https://mcp.linear.app/mcp", pending: true)
            ServerCard(name: "github", state: "연결됨 · 도구 26개", symbol: "checkmark.circle.fill", tint: PickyHubTheme.Colors.success,
                       transport: "docker run -i --rm -e GITHUB_PERSONAL_ACCESS_TOKEN ghcr.io/github/github-mcp-server")
            ServerCard(name: "sentry", state: "연결됨 · 도구 12개", symbol: "checkmark.circle.fill", tint: PickyHubTheme.Colors.success,
                       transport: "https://mcp.sentry.dev/mcp")
        }
        .frame(width: 780)
    }
}

// MARK: - Render

struct SceneSpec {
    let id: String
    let title: String
    let note: String
    let view: AnyView
    let width: CGFloat
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)

        let dialog: CGFloat = 560 + 48
        let specs: [SceneSpec] = [
            .init(id: "00-list", title: "MCP 목록: 편집 버튼과 검토 대기 카드", note: "각 서버 카드에 편집을 더합니다. Picky가 준비를 끝낸 추가 요청은 저장 전까지 목록 맨 위에 검토 대기 카드로 남습니다. 토글은 정적 그림입니다.", view: AnyView(ListScene()), width: 780 + 48),
            .init(id: "01-ask-empty", title: "추가: Picky에게 부탁 (기본 탭)", note: "JSON 대신 자연어 입력이 기본입니다. 칩은 예시이며 누르면 입력란에 채웁니다.", view: AnyView(AddDialog(step: .askEmpty)), width: dialog),
            .init(id: "02-ask-typed", title: "추가: 부탁을 적음", note: "조직·권한 같은 조건도 같이 적을 수 있습니다.", view: AnyView(AddDialog(step: .askTyped)), width: dialog),
            .init(id: "03-working", title: "추가: 준비 중", note: "메인 에이전트 Task로 실행합니다. 창을 닫아도 계속되고, 끝나면 목록의 검토 대기 카드로 이어집니다.", view: AnyView(AddDialog(step: .working)), width: dialog),
            .init(id: "04-review-oauth", title: "추가: 검토 (OAuth 서버)", note: "저장 전에 무엇을 쓸지 보여 줍니다. 근거 문서를 함께 적어 LLM이 지어낸 설정인지 확인할 수 있게 합니다.", view: AnyView(AddDialog(step: .reviewOAuth)), width: dialog),
            .init(id: "05-review-secret", title: "추가: 검토 (토큰이 필요한 서버)", note: "에이전트는 변수 자리만 만들고, 값은 사용자가 이 칸에 넣습니다. 값이 비어 있으면 연결 버튼이 꺼져 있습니다.", view: AnyView(AddDialog(step: .reviewSecret)), width: dialog),
            .init(id: "06-verifying", title: "추가: 연결 확인 중", note: "저장 후 실제 연결과 도구 목록까지 확인합니다.", view: AnyView(AddDialog(step: .verifying)), width: dialog),
            .init(id: "07-fixed", title: "추가: 실패 후 Picky가 고친 설정", note: "연결 오류를 읽고 한 번 고친 안을 변경점으로 보여 줍니다. 자동 재시도는 한 번만, 다시 저장하려면 사용자가 눌러야 합니다.", view: AnyView(AddDialog(step: .fixed)), width: dialog),
            .init(id: "08-connected", title: "추가: 연결됨", note: "도구 수와 쓰는 예를 보여 주고 끝냅니다.", view: AnyView(AddDialog(step: .connected)), width: dialog),
            .init(id: "09-manual", title: "추가: 직접 입력 탭", note: "현재 JSON 입력 화면을 두 번째 탭으로 그대로 유지합니다.", view: AnyView(AddDialog(step: .manual)), width: dialog),
            .init(id: "10-edit-stdio", title: "편집: stdio 서버", note: "실행 명령, 인자(한 줄에 하나), 환경 변수(값 가림), 범위. 위에 말로 부탁하는 줄이 있습니다.", view: AnyView(EditDialog(mode: .stdio)), width: dialog),
            .init(id: "11-edit-http", title: "편집: HTTP 서버", note: "주소와 헤더. Authorization이 없으면 OAuth로 연결한다는 지금 규칙(usesOAuth)을 문구로 알립니다.", view: AnyView(EditDialog(mode: .http)), width: dialog),
            .init(id: "12-edit-json", title: "편집: 원본 JSON", note: "파일 전체가 아니라 이 서버 항목만 편집합니다. 비밀값은 가린 채로 보이고, 가린 값을 그대로 두면 유지합니다.", view: AnyView(EditDialog(mode: .json)), width: dialog),
            .init(id: "13-edit-ask", title: "편집: 말로 수정 부탁 후 검토", note: "추가 흐름과 같은 검토 단계를 씁니다. 새 토큰이 필요하면 비밀값 칸을 함께 띄웁니다.", view: AnyView(EditDialog(mode: .askReview)), width: dialog),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for spec in specs {
                for light in [false, true] {
                    try render(spec, light: light, fontScale: 1, output: output, manifest: &manifest)
                }
            }
            try render(specs[5], light: false, fontScale: 1.3, output: output, manifest: &manifest)
            try render(specs[10], light: false, fontScale: 1.3, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyHubTheme, PickyHubButton, PickyHubModalHeader, PickyHubInlineStatus, pickyHubCard, pickyHubInputChrome",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(_ spec: SceneSpec, light: Bool, fontScale: CGFloat, output: URL, manifest: inout [[String: Any]]) throws {
        let view = spec.view
            .padding(24)
            .frame(width: spec.width, alignment: .topLeading)
            .background(light ? PickyHubTheme.Colors.canvas : PickyHubTheme.Colors.canvas)
            .environment(\.pickyAppFontScale, fontScale)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: view)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let size = host.fittingSize
        guard abs(size.width - spec.width) < 1, size.height > 0 else { throw NSError(domain: "Invalid geometry \(spec.id) \(size)", code: 1) }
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
