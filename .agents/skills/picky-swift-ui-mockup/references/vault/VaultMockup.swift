import AppKit
import SwiftUI
@testable import Picky

// Proposal only for docs/vault-plan.md. Production code is unchanged.
//
// Reused production pieces
//   Hub: PickyHubTheme, PickyHubButton, PickyHubModalHeader, PickyHubInlineStatus, PickyHubBadgePill,
//        pickyHubCard, pickyHubInputChrome, PickyHubSettingsRowDivider. Modal chrome copies PickyHubModalOverlay
//        (radius, fill, border); dialog width 560pt matches the MCP add dialog. Page column 780pt.
//   HUD: PickyAskUserQuestionFormBody and PickyQuestion*ButtonStyle inside the approval card,
//        PickyQuestionBubbleView for the "as it would look today" reference scene,
//        PickyHUDNoticeCard (the "use after N seconds" card, same family as the Chrome allow card),
//        PickyQuestionMarkdown, PickyConversationBubbleLayout, DS, PickyHUDTypography.
// Drawn for this proposal: the Vault page, its rows, dialogs, the sidebar copy, the approval card's
// header and footer (Deny / Allow, the wait line), the one-time value card.
// Menus, switches, text fields, and checkboxes are static faces so the offscreen render is stable.

// MARK: - Text and glyph helpers

struct Tx: View {
    let text: String
    var size: CGFloat = PickyHubTheme.Typography.bodySmall
    var weight: Font.Weight = .regular
    var color: Color = PickyHubTheme.Colors.textPrimary
    var mono = false
    var lines: Int? = nil
    init(_ text: String, size: CGFloat = PickyHubTheme.Typography.bodySmall, weight: Font.Weight = .regular,
         color: Color = PickyHubTheme.Colors.textPrimary, mono: Bool = false, lines: Int? = nil) {
        self.text = text; self.size = size; self.weight = weight; self.color = color; self.mono = mono; self.lines = lines
    }
    var body: some View {
        Text(verbatim: text)
            .pickyFont(size: size, weight: weight, design: mono ? .monospaced : .default)
            .foregroundColor(color)
            .lineLimit(lines)
            .truncationMode(.tail)
            .fixedSize(horizontal: false, vertical: lines == nil)
    }
}

struct Sym: View {
    let name: String
    var size: CGFloat = 12
    var weight: Font.Weight = .medium
    var color: Color = PickyHubTheme.Colors.textSecondary
    init(_ name: String, size: CGFloat = 12, weight: Font.Weight = .medium, color: Color = PickyHubTheme.Colors.textSecondary) {
        self.name = name; self.size = size; self.weight = weight; self.color = color
    }
    var body: some View {
        Text(Image(systemName: name)).pickyFont(size: size, weight: weight).foregroundColor(color)
    }
}

typealias C = PickyHubTheme.Colors
typealias Ty = PickyHubTheme.Typography
typealias Sp = PickyHubTheme.Spacing

// MARK: - Static controls

struct StaticInput: View {
    let text: String
    var placeholder = false
    var mono = false
    var focused = false
    var trailing: String? = nil
    var leading: String? = nil
    var body: some View {
        HStack(spacing: 6) {
            if let leading { Sym(leading, size: 11, color: C.textTertiary) }
            Tx(text, color: placeholder ? C.textTertiary : C.textPrimary, mono: mono, lines: 1)
            Spacer(minLength: 0)
            if let trailing { Sym(trailing, size: 11, color: C.textTertiary) }
        }
        .pickyHubInputChrome(isFocused: focused)
    }
}

struct StaticMenu: View {
    let text: String
    var width: CGFloat? = nil
    var dimmed = false
    var body: some View {
        HStack(spacing: 8) {
            Tx(text, weight: .medium, color: dimmed ? C.textTertiary : C.textPrimary, lines: 1)
            if width != nil { Spacer(minLength: 0) }
            Sym("chevron.up.chevron.down", size: 9, weight: .semibold, color: C.textSecondary)
        }
        .frame(width: width.map { $0 - PickyHubTheme.Control.horizontalInset * 2 })
        .pickyHubInputChrome(isFocused: false)
        .fixedSize()
    }
}

struct StaticToggle: View {
    let on: Bool
    var body: some View {
        Capsule().fill(on ? C.action : C.muted.opacity(0.45)).frame(width: 32, height: 18)
            .overlay(Circle().fill(.white).frame(width: 14).offset(x: on ? 7 : -7))
    }
}

struct StaticCheck: View {
    let on: Bool
    var body: some View {
        Sym(on ? "checkmark.square.fill" : "square", size: 14, weight: .regular, color: on ? C.action : C.muted)
    }
}

struct StaticRadio: View {
    let on: Bool
    var body: some View {
        Circle().stroke(on ? C.action : C.muted, lineWidth: 1.5).frame(width: 14, height: 14)
            .overlay(Circle().fill(on ? C.action : .clear).frame(width: 7, height: 7))
    }
}

struct Segmented: View {
    let options: [String]
    let selected: Int
    var body: some View {
        HStack(spacing: 2) {
            ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                let on = index == selected
                Tx(option, weight: on ? .semibold : .medium, color: on ? C.textPrimary : C.textSecondary, lines: 1)
                    .padding(.horizontal, 12)
                    .frame(height: 26)
                    .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                        .fill(on ? C.modal : Color.clear)
                        .shadow(color: on ? PickyHubTheme.Shadow.subtleColor : .clear, radius: 3, y: 1))
            }
        }
        .padding(3)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control + 2, style: .continuous).fill(C.navHighlight))
        .fixedSize()
    }
}

struct FieldLabel: View {
    let title: String
    var hint: String? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Tx(title, weight: .semibold)
            if let hint { Tx(hint, size: Ty.caption, color: C.textTertiary) }
        }
    }
}

struct Field<Content: View>: View {
    let title: String
    var hint: String? = nil
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: Sp.related) {
            FieldLabel(title: title, hint: hint)
            content
        }
    }
}

/// Small tinted label for a protection level or a state that needs a word beside the color.
struct ToneBadge: View {
    enum Tone { case neutral, success, warning, action }
    let text: String
    var symbol: String? = nil
    var tone: Tone = .neutral
    private var color: Color {
        switch tone {
        case .neutral: C.badgeText
        case .success: C.success
        case .warning: C.warning
        case .action: C.action
        }
    }
    var body: some View {
        HStack(spacing: 4) {
            if let symbol { Sym(symbol, size: 9.5, weight: .semibold, color: color) }
            Tx(text, size: 11, weight: .medium, color: color, lines: 1)
        }
        .padding(.horizontal, 7)
        .frame(height: 20)
        .background(Capsule().fill(color.opacity(0.12)))
        .fixedSize()
    }
}

struct LinkText: View {
    let text: String
    var body: some View { Tx(text, weight: .medium, color: C.action, lines: 1) }
}

struct SectionTitle: View {
    let text: String
    var body: some View { Tx(text, size: Ty.body, weight: .semibold) }
}

struct SummaryRow<Trailing: View>: View {
    let label: String
    let value: String
    var mono = true
    @ViewBuilder var trailing: Trailing
    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            Tx(label, size: Ty.caption, color: C.textTertiary).frame(width: 64, alignment: .leading)
            Tx(value, mono: mono, lines: 1)
            Spacer(minLength: 0)
            trailing
        }
        .frame(minHeight: 22)
    }
}

extension SummaryRow where Trailing == EmptyView {
    init(label: String, value: String, mono: Bool = true) {
        self.init(label: label, value: value, mono: mono) { EmptyView() }
    }
}

struct SummaryBox<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) { content }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: C.surface)
    }
}

struct ModalChrome<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: Sp.field) { content }
            .padding(Sp.cardInset)
            .frame(width: 560, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).fill(C.modal))
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).stroke(C.border, lineWidth: 1))
    }
}

struct ModalFooter: View {
    var leading: AnyView? = nil
    let cancel: String
    let confirm: String
    var confirmEnabled = true
    var body: some View {
        HStack(spacing: 8) {
            if let leading { leading }
            Spacer(minLength: 0)
            PickyHubButton(title: cancel, role: .secondary, titleIsLiteral: true, action: {})
            PickyHubButton(title: confirm, role: .primary, isEnabled: confirmEnabled, titleIsLiteral: true, action: {})
        }
    }
}

// MARK: - Model fixture

enum VaultKind {
    case login, token, value
    var symbol: String {
        switch self {
        case .login: "person.crop.rectangle"
        case .token: "key.horizontal"
        case .value: "text.badge.checkmark"
        }
    }
    var name: String {
        switch self {
        case .login: "웹 로그인"
        case .token: "API 토큰"
        case .value: "그 밖의 값"
        }
    }
}

enum Approval {
    case instant, notify(Int), ask, askDeny(String)
    var label: String {
        switch self {
        case .instant: "바로 쓰기"
        case .notify(let seconds): "알리고 \(seconds)초 뒤 사용"
        case .ask: "물어보고 쓰기"
        case .askDeny(let wait): "물어보고, \(wait) 뒤 거절"
        }
    }
}

struct VaultItem: Identifiable {
    let id: String
    let name: String
    let kind: VaultKind
    let target: String
    var onePassword = false
    var otp = false
    var commandPath = false
    var enabled = true
    var scope = "둘 다"
    var approval: Approval = .ask
    var lastUsed: String? = nil
}

enum Fx {
    static let items: [VaultItem] = [
        .init(id: "sentry", name: "Sentry API", kind: .token, target: "sentry.io", scope: "둘 다", approval: .instant, lastUsed: "12분 전"),
        .init(id: "linear", name: "Linear API", kind: .token, target: "api.linear.app", scope: "피클만", approval: .notify(5), lastUsed: "어제"),
        .init(id: "github", name: "GitHub", kind: .login, target: "github.com · me@example.com", onePassword: true, otp: true, scope: "Picky만", approval: .ask, lastUsed: "3일 전"),
        .init(id: "aws", name: "AWS 콘솔", kind: .login, target: "signin.aws.amazon.com · ops@example.com", otp: true, scope: "둘 다", approval: .askDeny("30초"), lastUsed: "오늘 14:02"),
        .init(id: "admin", name: "사내 어드민", kind: .login, target: "admin.example.com · me@example.com", scope: "피클만", approval: .ask),
        .init(id: "npm", name: "npm 배포 토큰", kind: .value, target: "명령에 넘김", commandPath: true, scope: "피클만", approval: .ask, lastUsed: "지난주"),
        .init(id: "notion", name: "Notion (개인)", kind: .login, target: "notion.so · me@example.com", enabled: false),
        .init(id: "groupware", name: "그룹웨어", kind: .login, target: "gw.example.com · me@example.com", otp: true, enabled: false),
    ]
    static let imported: [VaultItem] = [
        .init(id: "i1", name: "accounts.google.com", kind: .login, target: "accounts.google.com · me@example.com", enabled: false),
        .init(id: "i2", name: "figma.com", kind: .login, target: "www.figma.com · me@example.com", enabled: false),
        .init(id: "i3", name: "id.atlassian.com", kind: .login, target: "id.atlassian.com · me@example.com", enabled: false),
        .init(id: "i4", name: "nid.naver.com", kind: .login, target: "nid.naver.com · me_personal", enabled: false),
        .init(id: "i5", name: "slack.com", kind: .login, target: "example.slack.com · me@example.com", enabled: false),
        .init(id: "i6", name: "vercel.com", kind: .login, target: "vercel.com · me@example.com", enabled: false),
    ]
}

// MARK: - Vault page

struct KindIcon: View {
    let kind: VaultKind
    var dimmed = false
    var body: some View {
        Sym(kind.symbol, size: 13, color: dimmed ? C.textTertiary : C.textSecondary)
            .frame(width: 30, height: 30)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(C.navHighlight))
    }
}

struct VaultRow: View {
    let item: VaultItem
    var divider = true
    @Environment(\.pickyAppFontScale) private var fontScale
    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            KindIcon(kind: item.kind, dimmed: !item.enabled)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Tx(item.name, size: Ty.body, weight: .medium, color: item.enabled ? C.textPrimary : C.textSecondary, lines: 1)
                    if item.otp { ToneBadge(text: "OTP") }
                    if item.onePassword { ToneBadge(text: "1Password", symbol: "link") }
                    if item.commandPath { ToneBadge(text: "명령이 값을 읽을 수 있음", symbol: "exclamationmark.circle", tone: .warning) }
                }
                // A badge is taller than the name; one line height keeps every row the same.
                .frame(minHeight: 20)
                Tx(item.lastUsed.map { "\(item.target) · 마지막 사용 \($0)" } ?? item.target, size: Ty.caption, color: C.textTertiary, lines: 1)
            }
            Spacer(minLength: 8)
            if item.enabled {
                Tx(item.scope, size: Ty.caption, color: C.textSecondary, lines: 1).fixedSize()
                StaticMenu(text: item.approval.label, width: 178 * fontScale)
            }
            StaticToggle(on: item.enabled)
            Sym("chevron.right", size: 10, weight: .semibold, color: C.textTertiary)
        }
        .padding(.horizontal, Sp.rowHorizontal)
        .padding(.vertical, Sp.rowVertical)
        .overlay(alignment: .bottom) { if divider { PickyHubSettingsRowDivider() } }
    }
}

struct VaultList: View {
    let items: [VaultItem]
    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                VaultRow(item: item, divider: index < items.count - 1)
            }
        }
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
    }
}

struct PageHeader: View {
    var body: some View {
        VStack(alignment: .leading, spacing: Sp.related) {
            Text(verbatim: "인증 정보")
                .pickyFont(size: Ty.pageTitle, weight: .semibold).tracking(-0.8)
                .foregroundColor(C.textPrimary)
            Tx("로그인, 토큰, OTP를 보관하고 Picky와 피클이 쓸 항목을 정해요. 값은 대화에 넣지 않고 Picky가 대신 입력하거나 요청에 붙여요.",
               size: Ty.body, color: C.textSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct PageToolbar: View {
    var tabs: [String] = ["전체 8", "사용 중 6", "꺼짐 2"]
    var selectedTab = 0
    var search = "이름이나 사이트로 찾기"
    var searching = false
    @Environment(\.pickyAppFontScale) private var fontScale
    var body: some View {
        HStack(spacing: Sp.related) {
            Segmented(options: tabs, selected: selectedTab)
            Spacer(minLength: 8)
            StaticInput(text: search, placeholder: !searching, leading: "magnifyingglass").frame(width: 200 * fontScale)
            PickyHubButton(title: "가져오기", role: .secondary, systemImage: "square.and.arrow.down", titleIsLiteral: true, action: {})
            PickyHubButton(title: "추가", role: .primary, systemImage: "plus", titleIsLiteral: true, action: {})
        }
    }
}

struct PageFootnote: View {
    var body: some View {
        Tx("값은 이 Mac의 키체인에 보관해요. 꺼 둔 항목은 Picky와 피클의 목록에 나오지 않아요.", size: Ty.caption, color: C.textTertiary)
    }
}

/// The page column: header, toolbar, list.
struct VaultPage: View {
    enum Mode { case normal, imported, empty, menuOpen }
    let mode: Mode
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PageHeader().padding(.bottom, PickyHubTheme.Layout.sectionSpacing)
            switch mode {
            case .normal:
                PageToolbar().padding(.bottom, Sp.field)
                VaultList(items: Fx.items)
                PageFootnote().padding(.top, Sp.field)
            case .menuOpen:
                PageToolbar().padding(.bottom, Sp.field)
                VaultList(items: Array(Fx.items.prefix(5)))
                    .overlay(alignment: .topTrailing) { ApprovalMenu().offset(x: -74, y: 112) }
                Color.clear.frame(height: 84)
            case .imported:
                ImportedBanner().padding(.bottom, Sp.field)
                PageToolbar(tabs: ["전체 316", "사용 중 6", "꺼짐 310"], selectedTab: 2).padding(.bottom, Sp.field)
                VaultList(items: Fx.imported)
            case .empty:
                EmptyVault()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct ImportedBanner: View {
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Sym("checkmark.circle.fill", size: 14, color: C.success)
            VStack(alignment: .leading, spacing: 4) {
                Tx("Chrome에서 308개를 가져왔어요", size: Ty.body, weight: .semibold)
                Tx("모두 꺼진 채로 들어왔어요. Picky와 피클이 쓸 항목만 켜세요. 이미 있던 4개는 건너뛰었어요.", color: C.textSecondary)
            }
            Spacer(minLength: 0)
            Sym("xmark", size: 10, weight: .semibold, color: C.textTertiary)
        }
        .padding(Sp.rowHorizontal)
        .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: C.successBackground.opacity(0.45), border: C.success.opacity(0.35))
    }
}

struct EmptyVault: View {
    private func entry(_ symbol: String, _ title: String, _ detail: String, _ action: String, primary: Bool) -> some View {
        VStack(alignment: .leading, spacing: Sp.related) {
            Sym(symbol, size: 18, color: C.action).frame(height: 24)
            Tx(title, size: Ty.body, weight: .semibold)
            Tx(detail, size: Ty.caption, color: C.textSecondary)
            Spacer(minLength: 4)
            PickyHubButton(title: action, role: primary ? .primary : .secondary, titleIsLiteral: true, action: {})
        }
        .padding(Sp.cardInset)
        .frame(maxWidth: .infinity, minHeight: 176, alignment: .topLeading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: Sp.field) {
            Tx("아직 보관한 인증 정보가 없어요", size: Ty.cardTitle, weight: .semibold)
            HStack(alignment: .top, spacing: Sp.field) {
                entry("plus.circle", "직접 추가", "로그인이나 API 토큰을 하나씩 넣어요.", "추가", primary: true)
                entry("link", "1Password 연결", "값은 1Password에 두고, 쓸 때마다 가져와요.", "1Password에서 고르기", primary: false)
                entry("square.and.arrow.down", "Chrome에서 가져오기", "Chrome에 저장한 비밀번호를 읽어 와요.", "Chrome에서 읽기", primary: false)
            }
            PageFootnote()
        }
    }
}

/// A drawn copy of the native popup menu behind the approval control. Not a real NSMenu.
struct ApprovalMenu: View {
    private func item(_ title: String, checked: Bool = false) -> some View {
        HStack(spacing: 6) {
            Sym("checkmark", size: 9.5, weight: .semibold, color: checked ? C.textPrimary : .clear).frame(width: 12)
            Tx(title, color: C.textPrimary, lines: 1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 8)
        .frame(height: 24)
    }
    private var rule: some View {
        Rectangle().fill(C.border).frame(height: 1).padding(.horizontal, 10).padding(.vertical, 4)
    }
    private func caption(_ text: String) -> some View {
        Tx(text, size: 11, weight: .medium, color: C.textTertiary).padding(.horizontal, 26).frame(height: 20)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            item("바로 쓰기")
            rule
            caption("알리고, 멈추지 않으면 사용")
            item("알리고 3초 뒤 사용")
            item("알리고 5초 뒤 사용", checked: true)
            item("알리고 10초 뒤 사용")
            rule
            caption("허용해야 사용")
            item("물어보고 쓰기")
            item("물어보고, 30초 뒤 거절")
            item("물어보고, 1분 뒤 거절")
            item("물어보고, 5분 뒤 거절")
        }
        .padding(.vertical, 5)
        .frame(width: 224)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(C.modal))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(C.border, lineWidth: 1))
        .shadow(color: PickyHubTheme.Shadow.modalColor.opacity(0.6), radius: 14, y: 8)
    }
}

// MARK: - Hub window (sidebar copy + page)

struct SidebarCopy: View {
    private struct Row: Identifiable { let id: String; let title: String; let symbol: String; var selected = false; var badge = 0 }
    private var rows: [Row] {
        var result: [Row] = []
        for page in PickyHubPage.sidebarPages {
            result.append(Row(id: page.rawValue, title: page.title, symbol: page.systemImage, badge: page == .inbox ? 2 : 0))
            if page == .integrations { result.append(Row(id: "vault", title: "인증 정보", symbol: "key.horizontal", selected: true)) }
        }
        return result
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Circle().fill(Color(hex: "#FF5F57")).frame(width: 12, height: 12)
                Circle().fill(Color(hex: "#FEBC2E")).frame(width: 12, height: 12)
                Circle().fill(Color(hex: "#28C840")).frame(width: 12, height: 12)
            }
            .padding(.top, 20).padding(.leading, 4)
            Image("PickyHubBrandLogo").resizable().scaledToFit().frame(width: 128)
                .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                .padding(.horizontal, DS.Spacing.space1)
                .padding(.top, 20)
            VStack(alignment: .leading, spacing: 2) {
                ForEach(rows) { row in
                    HStack(spacing: DS.Spacing.space2) {
                        Sym(row.symbol, size: 14, color: row.selected ? C.textPrimary : C.textSecondary).frame(width: 18, height: 18)
                        Tx(row.title, size: Ty.nav, weight: row.selected ? .semibold : .regular,
                           color: row.selected ? C.textPrimary : C.textSecondary, lines: 1)
                        Spacer(minLength: 0)
                        if row.badge > 0 {
                            Tx("\(row.badge)", size: 11, weight: .semibold, color: C.textOnAction)
                                .padding(.horizontal, 6).frame(minWidth: 18, minHeight: 18)
                                .background(Capsule().fill(C.action))
                        }
                    }
                    .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                    .padding(.vertical, DS.Spacing.space1)
                    .frame(minHeight: PickyHubTheme.Layout.navRowMinHeight)
                    .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous)
                        .fill(row.selected ? C.navHighlight : Color.clear))
                }
            }
            .padding(.top, Sp.group)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .frame(width: PickyHubTheme.Layout.sidebarWidth, alignment: .topLeading)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(C.surface)
        .overlay(alignment: .trailing) { Rectangle().fill(C.borderSoft).frame(width: 1) }
    }
}

struct HubWindow: View {
    var body: some View {
        let size = PickyHubTheme.Layout.defaultWindowSize
        HStack(spacing: 0) {
            SidebarCopy()
            VaultPage(mode: .normal)
                .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
                .padding(.top, PickyHubTheme.Layout.contentTopPadding)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(C.canvas)
        }
        .frame(width: size.width, height: size.height)
        .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.window, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.window, style: .continuous).stroke(C.border, lineWidth: 1))
    }
}

// MARK: - Item detail dialog

struct UsageLogRow: View {
    enum Result { case allowed, denied, used }
    let when: String
    let who: String
    let what: String
    let result: Result
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(verbatim: when).pickyFont(size: Ty.caption, weight: .regular).monospacedDigit()
                .foregroundColor(C.textTertiary).lineLimit(1).frame(width: 78, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                Tx(who, weight: .medium)
                Tx(what, size: Ty.caption, color: C.textSecondary)
            }
            Spacer(minLength: 8)
            switch result {
            case .allowed: ToneBadge(text: "허용", symbol: "checkmark", tone: .success)
            case .used: ToneBadge(text: "사용", symbol: "checkmark", tone: .success)
            case .denied: ToneBadge(text: "거절", symbol: "xmark", tone: .neutral)
            }
        }
    }
}

struct ApprovalChoice: View {
    let title: String
    let detail: String
    let on: Bool
    var accessory: AnyView? = nil
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            StaticRadio(on: on).padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
                Tx(title, weight: on ? .semibold : .medium)
                Tx(detail, size: Ty.caption, color: C.textSecondary)
                if on, let accessory { accessory.padding(.top, 5) }
            }
            Spacer(minLength: 0)
        }
    }
}

/// The "who may use it and how" block shared by every item kind.
struct AgentUseSection: View {
    var enabled = true
    var scope = 2
    var approval: Approval = .ask
    var showsOTP = false
    var commandPath = false
    /// A linked 1Password item still needs 1Password's own approval on this Mac.
    var onePassword = false
    private var approvalIndex: Int {
        switch approval {
        case .instant: 0
        case .notify: 1
        case .ask, .askDeny: 2
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: Sp.field) {
            HStack {
                SectionTitle(text: "Picky와 피클이 쓰기")
                Spacer(minLength: 0)
                StaticToggle(on: enabled)
            }
            HStack(spacing: 12) {
                Tx("쓸 수 있는 쪽", weight: .medium).frame(width: 96, alignment: .leading)
                Segmented(options: ["Picky만", "피클만", "둘 다"], selected: scope)
            }
            HStack(alignment: .top, spacing: 12) {
                Tx("쓰기 전에", weight: .medium).frame(width: 96, alignment: .leading).padding(.top, 1)
                VStack(alignment: .leading, spacing: 12) {
                    ApprovalChoice(title: "바로 쓰기",
                                   detail: onePassword ? "Picky는 묻지 않아요. 1Password 승인은 그대로 필요해요." : "묻지 않고 써요. 화면이 없는 예약 작업도 쓸 수 있어요.",
                                   on: approvalIndex == 0)
                    if !commandPath {
                        ApprovalChoice(title: "알리고, 멈추지 않으면 쓰기", detail: "화면 구석에 알리고 기다렸다가 써요. 그사이 취소할 수 있어요.", on: approvalIndex == 1,
                                       accessory: AnyView(HStack(spacing: 8) { StaticMenu(text: "5초 뒤 사용"); Spacer(minLength: 0) }))
                    }
                    ApprovalChoice(title: "물어보고 쓰기", detail: "대화에서 허용해야 써요. 폰에서도 답할 수 있어요.", on: approvalIndex == 2,
                                   accessory: AnyView(HStack(spacing: 8) {
                                       Tx("답이 없으면", size: Ty.caption, color: C.textSecondary)
                                       StaticMenu(text: { if case .askDeny(let wait) = approval { return "\(wait) 뒤 거절" } else { return "계속 기다리기" } }())
                                       Spacer(minLength: 0)
                                   }))
                }
            }
            if showsOTP {
                HStack(spacing: 12) {
                    Tx("OTP 입력 전에", weight: .medium).frame(width: 96, alignment: .leading)
                    StaticMenu(text: "물어보고 쓰기")
                    Tx("비밀번호와 따로 정해요.", size: Ty.caption, color: C.textTertiary)
                    Spacer(minLength: 0)
                }
            }
        }
    }
}

struct DetailDialog: View {
    enum Mode { case login, token, onePassword }
    let mode: Mode

    private var loginValues: some View {
        SummaryBox {
            SummaryRow(label: "사이트", value: "signin.aws.amazon.com")
            SummaryRow(label: "아이디", value: "ops@example.com")
            SummaryRow(label: "비밀번호", value: "••••••••••••••") {
                HStack(spacing: 10) { Sym("eye", size: 11, color: C.textTertiary); LinkText(text: "바꾸기") }
            }
            SummaryRow(label: "OTP", value: "482 913") {
                HStack(spacing: 10) {
                    HStack(spacing: 4) { Sym("timer", size: 10, color: C.textTertiary); Tx("18초", size: Ty.caption, color: C.textTertiary, mono: true) }
                    LinkText(text: "복사")
                }
            }
        }
    }

    private var tokenValues: some View {
        VStack(alignment: .leading, spacing: Sp.field) {
            SummaryBox {
                SummaryRow(label: "토큰", value: "••••••••••••••••••••••••") {
                    HStack(spacing: 10) { Sym("eye", size: 11, color: C.textTertiary); LinkText(text: "바꾸기") }
                }
                SummaryRow(label: "보낼 곳", value: "sentry.io")
                SummaryRow(label: "붙일 자리", value: "Authorization: Bearer <토큰>")
                SummaryRow(label: "허용 요청", value: "GET, POST · /api/0/*")
            }
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "쓰는 방식")
                HStack(alignment: .top, spacing: 10) {
                    StaticCheck(on: true).padding(.top, 1)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) { Tx("요청에 붙이기", weight: .medium); ToneBadge(text: "값을 넘기지 않음", symbol: "lock", tone: .success) }
                        Tx("Picky가 sentry.io로 요청을 대신 보내고 응답만 돌려줘요.", size: Ty.caption, color: C.textSecondary)
                    }
                }
                HStack(alignment: .top, spacing: 10) {
                    StaticCheck(on: false).padding(.top, 1)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) { Tx("명령에 넘기기", weight: .medium); ToneBadge(text: "명령이 값을 읽을 수 있음", symbol: "exclamationmark.circle", tone: .warning) }
                        Tx("sentry-cli 같은 명령을 실행할 때 값을 넘겨요. 켜면 쓸 때마다 물어봐요.", size: Ty.caption, color: C.textSecondary)
                    }
                }
            }
        }
    }

    private var onePasswordValues: some View {
        VStack(alignment: .leading, spacing: Sp.related) {
            SummaryBox {
                SummaryRow(label: "사이트", value: "github.com")
                SummaryRow(label: "아이디", value: "me@example.com")
                SummaryRow(label: "비밀번호", value: "op://Personal/GitHub/password")
                SummaryRow(label: "OTP", value: "op://Personal/GitHub/one-time password")
            }
            PickyHubInlineStatus(tone: .warning, message: "쓸 때마다 이 Mac에서 1Password가 승인을 요청해요.")
            Tx("자리에 없을 때도 쓰려면 Picky에 저장하는 항목으로 바꾸세요.", size: Ty.caption, color: C.textSecondary)
            HStack(spacing: Sp.related) {
                PickyHubButton(title: "1Password에서 열기", role: .secondary, titleIsLiteral: true, action: {})
                PickyHubButton(title: "Picky에 저장으로 바꾸기", role: .secondary, titleIsLiteral: true, action: {})
            }
        }
    }

    var body: some View {
        ModalChrome {
            switch mode {
            case .login:
                PickyHubModalHeader(meta: "웹 로그인 · Picky에 저장", title: "AWS 콘솔", onClose: {})
                loginValues
                Tx("사이트 주소가 다른 페이지에는 입력하지 않아요.", size: Ty.caption, color: C.textTertiary)
                PickyHubSettingsRowDivider()
                AgentUseSection(scope: 2, approval: .askDeny("30초"), showsOTP: true)
                PickyHubSettingsRowDivider()
                VStack(alignment: .leading, spacing: 12) {
                    HStack { SectionTitle(text: "최근 사용"); Spacer(minLength: 0); LinkText(text: "전체 기록") }
                    UsageLogRow(when: "오늘 14:02", who: "‘배포 점검’ 피클", what: "로그인 입력 · 이번만 허용", result: .allowed)
                    UsageLogRow(when: "오늘 09:30", who: "예약 작업 ‘아침 비용 확인’", what: "화면이 없어 물어볼 수 없었어요", result: .denied)
                    UsageLogRow(when: "어제 18:11", who: "Picky", what: "30초 동안 답이 없었어요", result: .denied)
                }
            case .token:
                PickyHubModalHeader(meta: "API 토큰 · Picky에 저장", title: "Sentry API", onClose: {})
                tokenValues
                PickyHubSettingsRowDivider()
                AgentUseSection(scope: 2, approval: .instant)
                PickyHubSettingsRowDivider()
                VStack(alignment: .leading, spacing: 12) {
                    HStack { SectionTitle(text: "최근 사용"); Spacer(minLength: 0); LinkText(text: "전체 기록") }
                    UsageLogRow(when: "오늘 15:48", who: "‘에러 리포트 정리’ 피클", what: "GET sentry.io/api/0/projects/…/issues/", result: .used)
                    UsageLogRow(when: "오늘 08:00", who: "예약 작업 ‘아침 에러 요약’", what: "GET sentry.io/api/0/organizations/…/stats/", result: .used)
                }
            case .onePassword:
                PickyHubModalHeader(meta: "웹 로그인 · 1Password 연결 (개인 보관함)", title: "GitHub", onClose: {})
                onePasswordValues
                PickyHubSettingsRowDivider()
                AgentUseSection(scope: 0, approval: .ask, showsOTP: true, onePassword: true)
            }
            ModalFooter(leading: AnyView(PickyHubButton(title: "삭제", role: .danger, titleIsLiteral: true, action: {})), cancel: "닫기", confirm: "저장")
        }
    }
}

// MARK: - Add dialogs

struct AddDialog: View {
    enum Mode { case login, token }
    let mode: Mode
    var body: some View {
        ModalChrome {
            PickyHubModalHeader(title: "인증 정보 추가", onClose: {})
            Segmented(options: ["웹 로그인", "API 토큰", "그 밖의 값"], selected: mode == .login ? 0 : 1)
            switch mode {
            case .login:
                Field(title: "이름") { StaticInput(text: "사내 어드민") }
                Field(title: "사이트 주소", hint: "이 주소의 페이지에만 입력해요.") { StaticInput(text: "https://admin.example.com", mono: true) }
                HStack(alignment: .top, spacing: Sp.field) {
                    Field(title: "아이디") { StaticInput(text: "me@example.com") }
                    Field(title: "비밀번호") { StaticInput(text: "••••••••••••", mono: true, focused: true, trailing: "eye") }
                }
                HStack(spacing: Sp.related) {
                    FieldLabel(title: "OTP", hint: "로그인에 인증 앱 코드가 필요하면 추가하세요.")
                    Spacer(minLength: 0)
                    PickyHubButton(title: "OTP 추가", role: .secondary, systemImage: "plus", titleIsLiteral: true, action: {})
                }
            case .token:
                Field(title: "이름") { StaticInput(text: "Linear API") }
                Field(title: "토큰") { StaticInput(text: "lin_api_로 시작하는 값", placeholder: true, focused: true) }
                Field(title: "보낼 곳", hint: "이 주소로 가는 요청에만 붙여요. 한 줄에 하나씩 적어요.") { StaticInput(text: "api.linear.app", mono: true) }
                Field(title: "붙일 자리") {
                    HStack(spacing: Sp.related) { StaticMenu(text: "Authorization: Bearer <토큰>"); Spacer(minLength: 0) }
                }
            }
            PickyHubSettingsRowDivider()
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Tx("Picky와 피클이 쓰기", weight: .semibold)
                    Tx("추가한 뒤 항목에서 자세히 바꿀 수 있어요.", size: Ty.caption, color: C.textTertiary)
                }
                Spacer(minLength: 0)
                StaticMenu(text: "둘 다")
                StaticMenu(text: "물어보고 쓰기")
                StaticToggle(on: true)
            }
            ModalFooter(cancel: "취소", confirm: "추가", confirmEnabled: mode == .login)
        }
    }
}

struct DropZone: View {
    let symbol: String
    let title: String
    let detail: String
    var action: String? = nil
    var body: some View {
        VStack(spacing: Sp.related) {
            Sym(symbol, size: 22, weight: .regular, color: C.textTertiary)
            Tx(title, weight: .medium)
            Tx(detail, size: Ty.caption, color: C.textTertiary)
            if let action { PickyHubButton(title: action, role: .secondary, titleIsLiteral: true, action: {}).padding(.top, 4) }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 22)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous).fill(C.surface))
        .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous)
            .strokeBorder(C.border, style: StrokeStyle(lineWidth: 1, dash: [5, 4])).allowsHitTesting(false))
    }
}

enum StepState { case done, running, pending }

struct StepRow: View {
    let title: String
    var detail: String? = nil
    let state: StepState
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            switch state {
            case .done: Sym("checkmark.circle.fill", size: 12, color: C.success)
            case .running: Sym("circle.dotted", size: 12, color: C.action)
            case .pending: Sym("circle", size: 12, color: C.muted)
            }
            VStack(alignment: .leading, spacing: 2) {
                Tx(title, weight: state == .running ? .semibold : .regular, color: state == .pending ? C.textTertiary : C.textPrimary)
                if let detail { Tx(detail, size: Ty.caption, color: C.textSecondary) }
            }
            Spacer(minLength: 0)
        }
    }
}

struct OTPDialog: View {
    enum Mode { case start, read, delegated }
    var mode: Mode = .start

    private var askPicky: some View {
        VStack(alignment: .leading, spacing: Sp.related) {
            HStack(spacing: 6) { Sym("sparkles", size: 12, color: C.action); Tx("Picky에게 맡기기", size: Ty.body, weight: .semibold) }
            Tx("Picky가 Chrome에서 AWS 콘솔의 2단계 인증 설정을 열고, QR을 읽어 등록하고, 확인 코드까지 입력해요. 대화에서 “AWS 콘솔 OTP 등록해 줘”라고 말해도 돼요.", color: C.textSecondary)
            Tx("설정 화면에 나오는 키는 그동안 Picky도 보게 돼요.", size: Ty.caption, color: C.textTertiary)
            HStack { PickyHubButton(title: "Picky에게 맡기기", role: .primary, titleIsLiteral: true, action: {}); Spacer(minLength: 0) }
                .padding(.top, 4)
        }
        .padding(Sp.rowHorizontal)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.cardCompact, fill: C.actionTint, border: C.action.opacity(0.4))
    }
    private var keepApp: some View {
        PickyHubInlineStatus(tone: .warning, message: "지금 쓰는 인증 앱은 지우지 마세요. 이 Mac을 잃으면 여기 보관한 OTP도 같이 사라져요.")
    }

    var body: some View {
        ModalChrome {
            PickyHubModalHeader(meta: "AWS 콘솔", title: "OTP 추가", onClose: {})
            switch mode {
            case .start:
                askPicky
                SectionTitle(text: "직접 넣기")
                Segmented(options: ["QR 이미지", "설정 키", "1Password"], selected: 0)
                DropZone(symbol: "qrcode.viewfinder", title: "QR 이미지를 여기에 놓으세요", detail: "사이트의 2단계 인증 설정 화면에 나오는 QR이에요.", action: "화면에서 QR 찾기")
                keepApp
                ModalFooter(cancel: "취소", confirm: "추가", confirmEnabled: false)
            case .read:
                HStack(spacing: Sp.related) {
                    PickyHubInlineStatus(tone: .success, message: "QR을 읽었어요.")
                    LinkText(text: "다른 이미지로 바꾸기")
                }
                SummaryBox {
                    SummaryRow(label: "발급자", value: "Amazon Web Services", mono: false)
                    SummaryRow(label: "계정", value: "ops@example.com")
                    SummaryRow(label: "방식", value: "시간 기반 · 6자리 · 30초", mono: false)
                    SummaryRow(label: "현재 코드", value: "482 913") {
                        HStack(spacing: 4) { Sym("timer", size: 10, color: C.textTertiary); Tx("18초", size: Ty.caption, color: C.textTertiary, mono: true) }
                    }
                }
                keepApp
                Tx("사이트가 확인 코드를 요구하면 위의 현재 코드를 입력하세요.", size: Ty.caption, color: C.textTertiary)
                ModalFooter(cancel: "취소", confirm: "추가")
            case .delegated:
                Tx("Picky가 등록하고 있어요", size: Ty.body, weight: .semibold)
                VStack(alignment: .leading, spacing: 12) {
                    StepRow(title: "Chrome에서 AWS 콘솔의 2단계 인증 설정 열기", state: .done)
                    StepRow(title: "화면의 QR 읽기", state: .done)
                    StepRow(title: "확인 코드 입력", detail: "사이트가 코드 두 개를 차례로 요구해서 다음 코드를 기다리고 있어요.", state: .running)
                    StepRow(title: "이 항목에 OTP 붙이기", state: .pending)
                }
                Tx("창을 닫아도 계속해요. 로그인이나 허용이 필요하면 대화에서 물어봐요.", size: Ty.caption, color: C.textTertiary)
                keepApp
                HStack(spacing: 8) {
                    PickyHubButton(title: "그만두기", role: .secondary, titleIsLiteral: true, action: {})
                    Spacer(minLength: 0)
                    PickyHubButton(title: "닫기", role: .secondary, titleIsLiteral: true, action: {})
                    PickyHubButton(title: "대화 열기", role: .primary, titleIsLiteral: true, action: {})
                }
            }
        }
    }
}

// MARK: - Import dialogs

struct OnePasswordImportDialog: View {
    private func row(_ name: String, _ detail: String, on: Bool, otp: Bool = false, last: Bool = false) -> some View {
        HStack(spacing: 12) {
            StaticCheck(on: on)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) { Tx(name, weight: .medium, lines: 1); if otp { ToneBadge(text: "OTP") } }
                Tx(detail, size: Ty.caption, color: C.textTertiary, lines: 1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Sp.rowHorizontal)
        .padding(.vertical, 9)
        .overlay(alignment: .bottom) { if !last { PickyHubSettingsRowDivider() } }
    }
    var body: some View {
        ModalChrome {
            PickyHubModalHeader(meta: "me@example.com 계정", title: "1Password에서 연결", onClose: {})
            Tx("값을 복사하지 않고 항목만 연결해요. 1Password에서 비밀번호를 바꾸면 다음부터 바뀐 값을 써요.", color: C.textSecondary)
            HStack(spacing: Sp.related) {
                StaticMenu(text: "개인 보관함")
                StaticInput(text: "항목 찾기", placeholder: true, leading: "magnifyingglass")
            }
            VStack(spacing: 0) {
                row("GitHub", "github.com · me@example.com", on: true, otp: true)
                row("AWS (개인)", "signin.aws.amazon.com · me@example.com", on: true, otp: true)
                row("Cloudflare", "dash.cloudflare.com · me@example.com", on: false, otp: true)
                row("Figma", "www.figma.com · me@example.com", on: false)
                row("OpenAI API 키", "API 자격 증명", on: false, last: true)
            }
            .pickyHubCard(radius: PickyHubTheme.Radius.cardCompact)
            ModalFooter(leading: AnyView(Tx("2개 선택 · 꺼진 채로 들어와요", size: Ty.caption, color: C.textTertiary)), cancel: "취소", confirm: "연결")
        }
    }
}

struct ChromeImportDialog: View {
    enum Step { case direct, waiting, denied, review, file, fileReview }
    let step: Step
    private var usesFile: Bool { step == .file || step == .fileReview }
    private func guideRow(_ number: Int, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Tx("\(number)", size: Ty.caption, weight: .semibold, color: C.textSecondary)
                .frame(width: 20, height: 20).background(Circle().fill(C.navHighlight))
            Tx(text)
        }
    }
    private var profile: some View {
        HStack(spacing: 12) {
            Tx("Chrome 프로필", weight: .semibold)
            StaticMenu(text: "개인 (me@example.com)")
            Spacer(minLength: 0)
        }
    }
    private func summary(file: Bool) -> some View {
        SummaryBox {
            if file { SummaryRow(label: "파일", value: "~/Downloads/Chrome 비밀번호.csv") }
            else { SummaryRow(label: "프로필", value: "개인 (me@example.com)", mono: false) }
            SummaryRow(label: "읽은 항목", value: "로그인 312개", mono: false)
            SummaryRow(label: "건너뜀", value: "이미 있는 4개", mono: false)
        }
    }
    var body: some View {
        ModalChrome {
            PickyHubModalHeader(title: "Chrome에서 가져오기", onClose: {})
            Segmented(options: ["Chrome에서 바로 읽기", "내보낸 파일로"], selected: usesFile ? 1 : 0)
            switch step {
            case .direct:
                profile
                VStack(alignment: .leading, spacing: 10) {
                    guideRow(1, "‘Chrome에서 읽기’를 누르면 macOS가 키체인의 ‘Chrome Safe Storage’를 써도 되는지 물어봐요.")
                    guideRow(2, "Mac 암호를 넣고 ‘허용’을 누르세요. ‘항상 허용’은 누르지 않아도 돼요.")
                }
                PickyHubInlineStatus(tone: .neutral, message: "이 키로 Chrome에 저장한 비밀번호를 풀어요. 가져온 뒤에는 키를 보관하지 않아요.")
                Tx("패스키와 OTP는 가져오지 않아요.", size: Ty.caption, color: C.textTertiary)
                ModalFooter(cancel: "취소", confirm: "Chrome에서 읽기")
            case .waiting:
                profile
                VStack(alignment: .leading, spacing: 12) {
                    StepRow(title: "프로필의 비밀번호 저장소 찾기", state: .done)
                    StepRow(title: "키체인 허용 기다리는 중", detail: "macOS 창에서 Mac 암호를 넣고 ‘허용’을 누르세요.", state: .running)
                    StepRow(title: "비밀번호 읽기", state: .pending)
                }
                ModalFooter(cancel: "취소", confirm: "가져오기", confirmEnabled: false)
            case .denied:
                profile
                PickyHubInlineStatus(tone: .error, message: "키체인 접근을 허용하지 않아 읽지 못했어요.")
                Tx("가져온 것은 없어요. 다시 시도하거나, Chrome이 내보낸 파일로 가져올 수 있어요.", color: C.textSecondary)
                HStack(spacing: 8) {
                    PickyHubButton(title: "내보낸 파일로 가져오기", role: .secondary, titleIsLiteral: true, action: {})
                    Spacer(minLength: 0)
                    PickyHubButton(title: "취소", role: .secondary, titleIsLiteral: true, action: {})
                    PickyHubButton(title: "다시 시도", role: .primary, titleIsLiteral: true, action: {})
                }
            case .review:
                summary(file: false)
                Tx("308개가 꺼진 채로 들어와요. 가져온 뒤 Picky와 피클이 쓸 항목만 켜세요.", color: C.textSecondary)
                Tx("Chrome에서 비밀번호를 바꿔도 여기에는 반영되지 않아요. 바꾼 뒤에는 다시 가져오세요.", size: Ty.caption, color: C.textTertiary)
                ModalFooter(cancel: "취소", confirm: "308개 가져오기")
            case .file:
                VStack(alignment: .leading, spacing: 10) {
                    guideRow(1, "Chrome에서 Google 비밀번호 관리자 > 설정을 여세요.")
                    guideRow(2, "‘비밀번호 내보내기’에서 파일을 내려받으세요. Mac 암호를 물어봐요.")
                    guideRow(3, "받은 파일을 아래에 놓으세요.")
                }
                HStack { PickyHubButton(title: "비밀번호 관리자 열기", role: .secondary, systemImage: "arrow.up.right", titleIsLiteral: true, action: {}); Spacer(minLength: 0) }
                DropZone(symbol: "doc.badge.arrow.up", title: "Chrome 비밀번호.csv를 여기에 놓으세요", detail: "패스키와 OTP는 이 파일에 들어 있지 않아요.", action: "파일 고르기")
                ModalFooter(cancel: "취소", confirm: "가져오기", confirmEnabled: false)
            case .fileReview:
                summary(file: true)
                Tx("308개가 꺼진 채로 들어와요. 가져온 뒤 Picky와 피클이 쓸 항목만 켜세요.", color: C.textSecondary)
                HStack(alignment: .top, spacing: 10) {
                    StaticCheck(on: true).padding(.top, 1)
                    VStack(alignment: .leading, spacing: 3) {
                        Tx("가져온 뒤 이 파일을 휴지통으로 옮기기", weight: .medium)
                        Tx("파일에는 비밀번호가 그대로 적혀 있어요. 휴지통도 비워 주세요.", size: Ty.caption, color: C.textSecondary)
                    }
                }
                ModalFooter(cancel: "취소", confirm: "308개 가져오기")
            }
        }
    }
}

// MARK: - HUD: approval, countdown card, one-time value card

@MainActor final class HUDFixture {
    let client = FakePickyAgentClient()
    lazy var commands = PickySessionListViewModel(client: client)
}

struct ApprovalSpec {
    let title: String
    let detail: String
    var options: [PickyExtensionUiQuestionOption] = []
    /// Shown at the footer's leading edge while the item denies itself after a wait.
    var wait: String? = nil
    /// A condition the user must know before allowing.
    var warning: String? = nil
    var primary = "허용"

    var question: PickyExtensionUiQuestion {
        PickyExtensionUiQuestion(id: "use", type: .radio, prompt: title, label: "사용 허용", options: options,
                                 allowOther: false, required: true, placeholder: nil, defaultValue: nil)
    }
    var request: PickyExtensionUiRequest {
        PickyExtensionUiRequest(id: "vault-\(title)", sessionId: "proposal", method: "askUserQuestion", description: detail,
                                questions: [question], createdAt: Date(timeIntervalSince1970: 1_800_000_000))
    }
}

enum Ask {
    static let token = ApprovalSpec(
        title: "‘Sentry API’ 토큰을 써도 될까요?",
        detail: "‘에러 리포트 정리’ 피클이 sentry.io로 보내는 요청에 쓰려고 해요. 값은 피클에게 넘기지 않고 Picky가 요청에 붙여요.",
        options: [
            .init(value: "once", label: "이번만"),
            .init(value: "session", label: "이 피클이 끝날 때까지", description: "이 항목은 다시 묻지 않아요"),
            .init(value: "always", label: "항상", description: "이 항목을 ‘바로 쓰기’로 바꿔요"),
        ])
    static let login = ApprovalSpec(
        title: "‘AWS 콘솔’에 로그인해도 될까요?",
        detail: "‘배포 점검’ 피클이 signin.aws.amazon.com에서 아이디, 비밀번호, OTP를 쓰려고 해요. Picky가 대신 입력하고 바로 로그인해요.",
        options: [
            .init(value: "once", label: "이번만"),
            .init(value: "session", label: "이 피클이 끝날 때까지", description: "OTP도 다시 묻지 않아요"),
        ],
        wait: "24초 뒤 거절")
    static let command = ApprovalSpec(
        title: "‘npm 배포 토큰’을 명령에 넘겨도 될까요?",
        detail: "‘릴리즈 준비’ 피클이 `npm publish --access public`에 쓰려고 해요.",
        warning: "이 방식은 피클의 명령이 값을 읽을 수 있어요.",
        primary: "이번만 허용")
    static let otpSetup = ApprovalSpec(
        title: "‘AWS 콘솔’에 OTP를 등록할까요?",
        detail: "Picky가 Chrome에서 2단계 인증 설정을 열고, QR을 읽어 ‘AWS 콘솔’ 항목에 등록하고, 확인 코드를 입력해요.",
        warning: "이미 인증 앱을 쓰고 있다면 사이트가 새 QR을 만들면서 그 앱의 코드가 멈출 수 있어요.",
        primary: "등록")
}

/// The approval card: production question rows, with a Deny / Allow footer instead of Skip / Submit.
struct ApprovalCard: View {
    let spec: ApprovalSpec
    @Environment(\.pickyHUDDetailWidth) private var detailWidth
    @State private var form: PickyAskUserQuestionFormState = {
        var form = PickyAskUserQuestionFormState()
        form.radioValues = ["use": "once"]
        return form
    }()
    @State private var stepper = PickyAskUserQuestionStepper()

    var body: some View {
        HStack(spacing: PickyConversationBubbleLayout.horizontalStackSpacing) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Text(Image(systemName: "key.horizontal")).pickyFont(size: 11, weight: .semibold).foregroundColor(DS.Colors.accentText)
                    Text(verbatim: L10n.t("hud.question.needed")).font(PickyHUDTypography.metaSemibold).foregroundColor(DS.Colors.accentText)
                    Spacer(minLength: 4)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: spec.title).font(PickyHUDTypography.bodySemibold).foregroundColor(DS.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                    PickyQuestionMarkdown.text(spec.detail).font(PickyHUDTypography.supporting).foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let warning = spec.warning {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text(Image(systemName: "exclamationmark.circle")).font(PickyHUDTypography.meta).foregroundColor(DS.Colors.warningText)
                        Text(verbatim: warning).font(PickyHUDTypography.meta).foregroundColor(DS.Colors.warningText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if !spec.options.isEmpty {
                    PickyAskUserQuestionFormBody(questions: [spec.question], form: $form, stepper: $stepper,
                                                 rowFill: DS.Colors.surface1, hidesSinglePrompt: true)
                }
                HStack(spacing: 6) {
                    if let wait = spec.wait {
                        Text(Image(systemName: "timer")).font(PickyHUDTypography.meta).foregroundColor(DS.Colors.textTertiary)
                        Text(verbatim: "답이 없으면 \(wait)").font(PickyHUDTypography.meta).monospacedDigit().foregroundColor(DS.Colors.textTertiary)
                    }
                    Spacer(minLength: 4)
                    Button("거절") {}.buttonStyle(PickyQuestionGhostButtonStyle())
                    Button(spec.primary) {}.buttonStyle(PickyQuestionPrimaryButtonStyle())
                }
            }
            .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 12)
            .frame(maxWidth: PickyConversationBubbleLayout.maxBubbleWidth(forDetailWidth: detailWidth, fraction: 0.88, oppositeSideReserve: 36), alignment: .leading)
            .background(PickyConversationBubbleLayout.bubbleShape(side: .agent).fill(DS.Colors.surface2))
            .overlay(PickyConversationBubbleLayout.bubbleShape(side: .agent).stroke(DS.Colors.accent.opacity(0.45), lineWidth: 1))
            Spacer(minLength: 36)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct HUDStrip<Content: View>: View {
    var width: CGFloat = PickyHUDDockLayout.detailWidth
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content }
            .frame(width: width - PickyHUDDockLayout.detailHorizontalPadding * 2, alignment: .leading)
            .padding(.horizontal, PickyHUDDockLayout.detailHorizontalPadding)
            .padding(.vertical, DS.Spacing.space3)
            .background(DS.Colors.surface1)
            .environment(\.pickyHUDDetailWidth, width)
    }
}

struct AgentLine: View {
    let text: String
    var body: some View {
        Text(verbatim: text).font(PickyHUDTypography.body).foregroundColor(DS.Colors.textPrimary)
            .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4)
    }
}

struct ApprovalScene: View {
    let line: String
    let spec: ApprovalSpec
    var production: HUDFixture? = nil
    var body: some View {
        HUDStrip {
            AgentLine(text: line)
            if let production {
                PickyQuestionBubbleView(request: spec.request, cancelledAt: nil, isActiveRequest: true, commands: production.commands,
                                        draftStore: PickyQuestionDraftStore())
            } else {
                ApprovalCard(spec: spec)
            }
        }
    }
}

struct UserLine: View {
    let text: String
    var body: some View {
        PickyUserBubbleView(message: PickySessionMessage(
            id: "user-\(text)", kind: .userText, createdAt: Date(timeIntervalSince1970: 1_800_000_000), originatedBy: nil, text: text,
            question: nil, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil))
    }
}

struct OTPByPickyScene: View {
    let done: Bool
    var body: some View {
        HUDStrip {
            UserLine(text: "AWS 콘솔 OTP 등록해 줘")
            if done {
                AgentLine(text: "‘AWS 콘솔’에 OTP를 등록했어요. 사이트에 확인 코드 두 개를 입력했고, 2단계 인증이 켜졌어요.")
                AgentLine(text: "이제 이 로그인에는 Picky가 OTP를 입력할 수 있어요. 입력 전 확인은 ‘물어보고 쓰기’로 뒀어요.")
            } else {
                AgentLine(text: "인증 정보에 ‘AWS 콘솔’ 로그인이 있어요. 여기에 OTP를 붙일게요.")
                ApprovalCard(spec: Ask.otpSetup)
            }
        }
    }
}

struct NoticeScene: View {
    enum Mode { case countdown, results }
    let mode: Mode
    private func progress(_ fraction: CGFloat) -> some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(DS.Colors.surface3)
                Capsule().fill(DS.Colors.accent).frame(width: proxy.size.width * fraction)
            }
        }
        .frame(height: 3)
    }
    var body: some View {
        VStack(alignment: .trailing, spacing: 14) {
            switch mode {
            case .countdown:
                PickyHUDNoticeCard(
                    tone: .info, glyph: .symbol("timer"), title: Text(verbatim: "‘Linear API’ 토큰 사용 대기"), titleLineLimit: 2,
                    detail: Text(verbatim: "‘이슈 정리’ 피클이 api.linear.app 요청에 써요. 4초 뒤 사용해요."), detailLineLimit: 3,
                    badge: Text(verbatim: "4초"),
                    buttons: [PickyHUDNoticeButton("사용 취소") {}, PickyHUDNoticeButton("지금 사용", prominent: true) {}]
                ) { progress(0.8) }
            case .results:
                PickyHUDNoticeCard(tone: .success, glyph: .symbol("checkmark.circle.fill"), title: Text(verbatim: "‘Linear API’ 토큰을 썼어요"),
                                   detail: Text(verbatim: "‘이슈 정리’ 피클 · api.linear.app"))
                PickyHUDNoticeCard(tone: .neutral, glyph: .symbol("hand.raised"), title: Text(verbatim: "토큰 사용을 취소했어요"),
                                   detail: Text(verbatim: "‘이슈 정리’ 피클에는 거절했다고 알렸어요."),
                                   buttons: [PickyHUDNoticeButton("항목 설정 열기") {}, PickyHUDNoticeButton("닫기") {}])
            }
        }
        .frame(width: PickyHUDNoticeMetrics.cardContentWidth)
    }
}

/// The one-time value card: the agent asks, the user types outside the conversation text.
struct ValueRequestCard: View {
    enum Mode { case command, save }
    let mode: Mode
    @Environment(\.pickyHUDDetailWidth) private var detailWidth

    private func field(_ text: String, placeholder: Bool) -> some View {
        HStack(spacing: 6) {
            Text(verbatim: text).font(PickyHUDTypography.supporting)
                .foregroundColor(placeholder ? DS.Colors.textTertiary : DS.Colors.textPrimary)
            Spacer(minLength: 0)
            if !placeholder { Text(Image(systemName: "eye")).font(PickyHUDTypography.meta).foregroundColor(DS.Colors.textTertiary) }
        }
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: 28)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.accent.opacity(0.7), lineWidth: 1))
    }
    private func check(_ text: String, on: Bool) -> some View {
        HStack(spacing: 6) {
            Text(Image(systemName: on ? "checkmark.square.fill" : "square")).font(PickyHUDTypography.supporting)
                .foregroundColor(on ? DS.Colors.accentText : DS.Colors.textTertiary)
            Text(verbatim: text).font(PickyHUDTypography.supporting).foregroundColor(DS.Colors.textPrimary)
        }
    }
    private func note(_ symbol: String, _ text: String, warning: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text(Image(systemName: symbol)).font(PickyHUDTypography.meta).foregroundColor(warning ? DS.Colors.warningText : DS.Colors.textTertiary)
            Text(verbatim: text).font(PickyHUDTypography.meta).foregroundColor(warning ? DS.Colors.warningText : DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    var body: some View {
        HStack(spacing: PickyConversationBubbleLayout.horizontalStackSpacing) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Text(Image(systemName: "key.horizontal")).pickyFont(size: 11, weight: .semibold).foregroundColor(DS.Colors.accentText)
                    Text(verbatim: L10n.t("hud.question.needed")).font(PickyHUDTypography.metaSemibold).foregroundColor(DS.Colors.accentText)
                    Spacer(minLength: 4)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: mode == .command ? "Mac 암호가 필요해요" : "Figma 토큰이 필요해요")
                        .font(PickyHUDTypography.bodySemibold).foregroundColor(DS.Colors.textPrimary)
                    PickyQuestionMarkdown.text(mode == .command
                         ? "‘맥 설정 점검’ 피클이 `sudo softwareupdate --install -a`를 실행하려고 해요."
                         : "‘디자인 토큰 동기화’ 피클이 api.figma.com에서 파일을 읽으려고 해요. 토큰은 Figma 설정 > Security에서 만들어요.")
                        .font(PickyHUDTypography.supporting).foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                field(mode == .command ? "••••••••••" : "figd_로 시작하는 토큰", placeholder: mode == .save)
                switch mode {
                case .command:
                    note("exclamationmark.circle", "이 값은 피클의 명령에 넘겨요. 명령이 값을 읽을 수 있어요.", warning: true)
                    note("clock", "대화에는 남지 않고, 이 명령이 끝나면 지워요.", warning: false)
                case .save:
                    note("lock", "대화에는 남지 않아요. Picky가 api.figma.com 요청에만 붙여요.", warning: false)
                    check("인증 정보에 ‘Figma API’로 저장", on: true)
                }
                HStack(spacing: 6) {
                    if mode == .save {
                        Button("1Password에서 고르기") {}.buttonStyle(PickyQuestionGhostButtonStyle())
                    }
                    Spacer(minLength: 4)
                    Button("거절") {}.buttonStyle(PickyQuestionGhostButtonStyle())
                    Button(mode == .command ? "넘기기" : "저장하고 사용") {}
                        .buttonStyle(PickyQuestionPrimaryButtonStyle())
                        .disabled(mode == .save)
                }
            }
            .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 12)
            .frame(maxWidth: PickyConversationBubbleLayout.maxBubbleWidth(forDetailWidth: detailWidth, fraction: 0.88, oppositeSideReserve: 36), alignment: .leading)
            .background(PickyConversationBubbleLayout.bubbleShape(side: .agent).fill(DS.Colors.surface2))
            .overlay(PickyConversationBubbleLayout.bubbleShape(side: .agent).stroke(DS.Colors.accent.opacity(0.45), lineWidth: 1))
            Spacer(minLength: 36)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Render

enum Backdrop { case hub, hud, desktop }

struct SceneSpec {
    let id: String
    let title: String
    let note: String
    let width: CGFloat
    var backdrop: Backdrop = .hub
    var padding: CGFloat = 24
    let view: @MainActor (HUDFixture) -> AnyView
}

enum MockAssets {
    /// The harness bundle has no asset catalog; the sidebar logo comes from the Debug Picky.app the module was built with.
    static let pickyApp: Bundle? = {
        let dd = ProcessInfo.processInfo.environment["PICKY_DERIVED_DATA_PATH"] ?? (NSHomeDirectory() + "/Library/Caches/Picky/AgentDD")
        return Bundle(path: dd + "/Build/Products/Debug/Picky.app")
    }()
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        if let source = MockAssets.pickyApp?.url(forResource: "Assets", withExtension: "car"), let resources = Bundle.main.resourceURL {
            do { try FileManager.default.copyItem(at: source, to: resources.appendingPathComponent("Assets.car")) }
            catch { print("asset catalog copy failed: \(error)") }
        }
        _ = NSApplication.shared // Never activate, show a window, or launch Picky.
        NSApp.setActivationPolicy(.prohibited)

        let page: CGFloat = PickyHubTheme.Layout.contentMaxWidth + 48
        let dialog: CGFloat = 560 + 48
        let hud: CGFloat = PickyHUDDockLayout.detailWidth
        let notice: CGFloat = PickyHUDNoticeMetrics.cardContentWidth + 64
        let specs: [SceneSpec] = [
            .init(id: "01-window", title: "Hub 창: 사이드바의 ‘인증 정보’와 목록",
                  note: "기본 창 1020×720. 통합 아래에 새 메뉴를 둡니다. 사이드바는 같은 토큰으로 다시 그린 것이고 아래쪽 앱 조작 버튼은 뺐습니다. 창 밖 배경은 렌더용입니다.",
                  width: PickyHubTheme.Layout.defaultWindowSize.width + 48, backdrop: .desktop) { _ in AnyView(HubWindow()) },
            .init(id: "02-list", title: "목록: 항목마다 켜기, 쓸 수 있는 쪽, 쓰기 전 확인",
                  note: "행에서 바로 켜고 끄고, 쓰기 전 확인 방식을 바꿉니다. 1Password 연결, OTP, 명령에 넘기는 항목은 이름 옆에 표시합니다. 꺼 둔 항목은 스위치만 남깁니다.",
                  width: page) { _ in AnyView(VaultPage(mode: .normal)) },
            .init(id: "03-approval-menu", title: "목록: 쓰기 전 확인 메뉴",
                  note: "허용, N초 뒤 사용, N초 뒤 거절을 한 메뉴에서 고릅니다. 비허용은 스위치를 끄는 것입니다. 메뉴는 native 팝업을 본뜬 그림입니다.",
                  width: page) { _ in AnyView(VaultPage(mode: .menuOpen)) },
            .init(id: "04-empty", title: "빈 상태: 세 가지 시작",
                  note: "직접 추가, 1Password 연결, Chrome 파일 가져오기.", width: page) { _ in AnyView(VaultPage(mode: .empty)) },
            .init(id: "05-detail-login", title: "항목 상세: 웹 로그인 (OTP 포함)",
                  note: "값, 쓸 수 있는 쪽, 쓰기 전 확인, OTP 확인, 최근 사용. 화면이 없어 거절된 예약 작업도 기록에 남깁니다. OTP 코드와 남은 시간은 고정 값입니다.",
                  width: dialog) { _ in AnyView(DetailDialog(mode: .login)) },
            .init(id: "06-detail-token", title: "항목 상세: API 토큰",
                  note: "보낼 곳과 붙일 자리를 항목이 정합니다. 쓰는 방식마다 값이 넘어가는지 표시합니다.", width: dialog) { _ in AnyView(DetailDialog(mode: .token)) },
            .init(id: "07-detail-1password", title: "항목 상세: 1Password 연결",
                  note: "값 대신 참조만 보입니다. 자리에 없으면 승인할 수 없다는 점과 바꾸는 길을 알립니다.", width: dialog) { _ in AnyView(DetailDialog(mode: .onePassword)) },
            .init(id: "08-add-login", title: "추가: 웹 로그인",
                  note: "종류를 고르고 값을 넣습니다. 사용 설정은 한 줄로 두고 자세한 것은 항목에서 바꿉니다.", width: dialog) { _ in AnyView(AddDialog(mode: .login)) },
            .init(id: "09-add-token", title: "추가: API 토큰",
                  note: "토큰이 비어 있어 추가 버튼이 꺼져 있습니다.", width: dialog) { _ in AnyView(AddDialog(mode: .token)) },
            .init(id: "10-otp", title: "OTP 추가: Picky에게 맡기기와 직접 넣기",
                  note: "맡기기를 먼저 두고, 대화에서 말로 시키는 문장도 알려 줍니다. 아래에 QR 이미지, 설정 키, 1Password 세 가지 직접 넣는 길이 있습니다.", width: dialog) { _ in AnyView(OTPDialog(mode: .start)) },
            .init(id: "10b-otp-delegated", title: "OTP 추가: Picky가 등록하는 중",
                  note: "Gmail 연결의 ‘피클에게 맡기기’와 같은 흐름입니다. 단계 상태는 고정 값입니다.", width: dialog) { _ in AnyView(OTPDialog(mode: .delegated)) },
            .init(id: "10c-otp-read", title: "OTP 추가: QR을 직접 넣은 뒤",
                  note: "읽은 내용과 현재 코드를 보여 줍니다. 코드와 남은 시간은 고정 값입니다.", width: dialog) { _ in AnyView(OTPDialog(mode: .read)) },
            .init(id: "11-import-1password", title: "가져오기: 1Password에서 연결",
                  note: "값 없이 이름만 보여 주는 목록에서 고릅니다. 연결한 항목은 꺼진 채로 들어옵니다.", width: dialog) { _ in AnyView(OnePasswordImportDialog()) },
            .init(id: "12-import-chrome-direct", title: "가져오기: Chrome에서 바로 읽기",
                  note: "파일 없이 Chrome 프로필에서 읽습니다. macOS가 키체인 접근을 묻는다는 것과 무엇을 누르면 되는지 먼저 알립니다.", width: dialog) { _ in AnyView(ChromeImportDialog(step: .direct)) },
            .init(id: "12b-import-chrome-waiting", title: "가져오기: 키체인 허용을 기다리는 중",
                  note: "macOS 창은 Picky가 그리는 것이 아니라 이 장면에 없습니다. 단계 상태는 고정 값입니다.", width: dialog) { _ in AnyView(ChromeImportDialog(step: .waiting)) },
            .init(id: "12c-import-chrome-denied", title: "가져오기: 키체인을 허용하지 않았을 때",
                  note: "가져온 것이 없다는 점과 다시 시도, 파일로 가져오는 길을 줍니다.", width: dialog) { _ in AnyView(ChromeImportDialog(step: .denied)) },
            .init(id: "13-import-chrome-review", title: "가져오기: Chrome에서 읽은 뒤",
                  note: "몇 개가 들어오는지와 꺼진 채로 들어온다는 점. 복사라서 Chrome에서 바꾼 비밀번호는 따라오지 않습니다.", width: dialog) { _ in AnyView(ChromeImportDialog(step: .review)) },
            .init(id: "13b-import-chrome-file", title: "가져오기: 내보낸 파일로",
                  note: "키체인 접근을 주고 싶지 않을 때의 다른 길. Chrome의 내보내기 파일을 받는 세 단계와 놓는 자리.", width: dialog) { _ in AnyView(ChromeImportDialog(step: .file)) },
            .init(id: "13c-import-chrome-file-review", title: "가져오기: 파일을 읽은 뒤",
                  note: "평문 파일을 치우는 선택이 더 있습니다.", width: dialog) { _ in AnyView(ChromeImportDialog(step: .fileReview)) },
            .init(id: "14-imported-list", title: "목록: Chrome에서 가져온 직후",
                  note: "가져온 항목은 모두 꺼져 있고 ‘꺼짐’ 탭으로 엽니다. 310개 가운데 6개만 그렸습니다.", width: page) { _ in AnyView(VaultPage(mode: .imported)) },
            .init(id: "20-ask-token", title: "HUD: 물어보고 쓰기 (API 토큰)",
                  note: "production 질문 행(PickyAskUserQuestionFormBody)에 거절/허용 버튼을 둔 제안 카드입니다. 허용을 얼마나 기억할지 함께 고릅니다.", width: hud, backdrop: .hud, padding: 0) { _ in
                      AnyView(ApprovalScene(line: "지난 24시간 에러를 Sentry에서 가져올게요.", spec: Ask.token)) },
            .init(id: "21-ask-login", title: "HUD: 로그인과 OTP를 한 번에, 30초 뒤 거절",
                  note: "비밀번호와 OTP가 둘 다 물어보기면 한 카드로 묻습니다. 남은 시간은 고정 값이고, 이 줄은 지금 질문 카드에 없는 제안입니다.", width: hud, backdrop: .hud, padding: 0) { _ in
                      AnyView(ApprovalScene(line: "배포 로그를 보려면 AWS 콘솔에 로그인해야 해요.", spec: Ask.login)) },
            .init(id: "22-ask-command", title: "HUD: 명령에 넘기기",
                  note: "값이 명령으로 넘어가는 방식은 카드가 미리 말하고, 기억 범위 없이 이번만 허용합니다.", width: hud, backdrop: .hud, padding: 0) { _ in
                      AnyView(ApprovalScene(line: "빌드가 끝났어요. 패키지를 올릴게요.", spec: Ask.command)) },
            .init(id: "23-notice-countdown", title: "HUD: 알리고 5초 뒤 사용",
                  note: "production 구석 카드(PickyHUDNoticeCard). Chrome 연결 허용 대기와 같은 모양입니다. 뒤 배경은 렌더용입니다.", width: notice, backdrop: .desktop, padding: 32) { _ in
                      AnyView(NoticeScene(mode: .countdown)) },
            .init(id: "24-notice-results", title: "HUD: 쓴 뒤와 취소한 뒤",
                  note: "쓴 뒤에는 버튼 없이 사라지고, 취소하면 항목 설정으로 가는 길을 줍니다.", width: notice, backdrop: .desktop, padding: 32) { _ in
                      AnyView(NoticeScene(mode: .results)) },
            .init(id: "25-value-command", title: "HUD: 한 번 쓰는 값 요청 (명령에 넘김)",
                  note: "새 카드 제안. 값은 대화 밖 입력 칸에 넣고, 명령이 값을 읽을 수 있다는 점을 먼저 알립니다.", width: hud, backdrop: .hud, padding: 0) { _ in
                      AnyView(HUDStrip { AgentLine(text: "시스템 업데이트를 설치하려면 관리자 권한이 필요해요."); ValueRequestCard(mode: .command) }) },
            .init(id: "26-value-save", title: "HUD: 값 요청과 인증 정보에 저장",
                  note: "새 카드 제안. 답하면서 항목으로 저장하거나 1Password 항목을 고를 수 있습니다. 값이 비어 있어 주 버튼이 꺼져 있습니다.", width: hud, backdrop: .hud, padding: 0) { _ in
                      AnyView(HUDStrip { AgentLine(text: "Figma 파일의 색 변수를 읽어 올게요."); ValueRequestCard(mode: .save) }) },
            .init(id: "27-otp-ask-picky", title: "HUD: 말로 OTP 등록을 시켰을 때",
                  note: "사용자 말풍선은 production PickyUserBubbleView입니다. 등록 전에 한 번 묻고, 기존 인증 앱이 멈출 수 있다는 조건을 알립니다.", width: hud, backdrop: .hud, padding: 0) { _ in
                      AnyView(OTPByPickyScene(done: false)) },
            .init(id: "28-otp-done", title: "HUD: OTP 등록을 마친 뒤",
                  note: "한 일과 OTP 입력 전 확인의 기본값을 말합니다. 답 문장은 예시입니다.", width: hud, backdrop: .hud, padding: 0) { _ in
                      AnyView(OTPByPickyScene(done: true)) },
            .init(id: "29-ask-production", title: "참고: 지금 질문 카드에 그대로 넣으면",
                  note: "production PickyQuestionBubbleView에 같은 요청을 넣은 모습입니다. 앱을 바꾸지 않아도 되지만 버튼이 건너뛰기/제출이라 20번 장면의 거절/허용과 다릅니다.", width: hud, backdrop: .hud, padding: 0) { fx in
                      AnyView(ApprovalScene(line: "지난 24시간 에러를 Sentry에서 가져올게요.", spec: Ask.token, production: fx)) },
        ]

        let fixture = HUDFixture()
        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for spec in specs {
                for light in [false, true] {
                    try render(spec, light: light, fontScale: 1, fixture: fixture, output: output, manifest: &manifest)
                }
            }
            for id in ["02-list", "05-detail-login", "12-import-chrome-direct"] {
                if let spec = specs.first(where: { $0.id == id }) {
                    try render(spec, light: false, fontScale: 1.3, fixture: fixture, output: output, manifest: &manifest)
                }
            }
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyHubTheme, PickyHubButton, PickyHubModalHeader, PickyHubInlineStatus, pickyHubCard, pickyHubInputChrome, PickyAskUserQuestionFormBody, PickyQuestionBubbleView, PickyHUDNoticeCard",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection. Commands sent: \(fixture.client.sentCommands.count)")
    }

    @MainActor static func render(_ spec: SceneSpec, light: Bool, fontScale: CGFloat, fixture: HUDFixture, output: URL, manifest: inout [[String: Any]]) throws {
        let fill: Color = switch spec.backdrop {
        case .hub: PickyHubTheme.Colors.canvas
        case .hud: DS.Colors.surface1
        case .desktop: Color(light: Color(hex: "#C9D1DC"), dark: Color(hex: "#2A3038"))
        }
        let view = spec.view(fixture)
            .padding(spec.padding)
            .frame(width: spec.width, alignment: spec.backdrop == .desktop ? .center : .topLeading)
            .background(fill)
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
