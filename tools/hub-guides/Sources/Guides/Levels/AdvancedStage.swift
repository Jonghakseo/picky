// Non-Picky pieces the advanced guides stage around production views: a terminal
// window, a text editor, a macOS menu, and a popover frame. Every Picky surface
// they sit next to is still a production component rendered with mock data.
import AppKit
import SwiftUI
@testable import Picky

// MARK: - Terminal window (staged)

enum AdvTermStyle { case command, user, agent, dim, notice }

struct AdvTermLine {
    let text: String
    var style: AdvTermStyle = .agent
}

/// A dark terminal window with traffic lights and monospaced lines.
struct AdvTerminalWindow: View {
    static let margin: CGFloat = 40
    let title: String
    let lines: [AdvTermLine]
    var size = CGSize(width: 680, height: 400)
    /// A block cursor after the last line while the user is typing.
    var showsCaret = false

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Color(white: 0.17)
                HStack { TrafficLights().padding(.leading, 14); Spacer() }
                Text(title).font(.system(size: 12, weight: .medium)).foregroundStyle(Color.white.opacity(0.6))
            }
            .frame(height: 30)
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    HStack(alignment: .top, spacing: 0) {
                        Text(line.text)
                            .font(.system(size: 13, design: .monospaced))
                            .foregroundStyle(color(line.style))
                            .fixedSize(horizontal: false, vertical: true)
                        if showsCaret && index == lines.count - 1 {
                            Rectangle().fill(Color.white.opacity(0.8)).frame(width: 7, height: 15).padding(.leading, 1)
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(14)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color(red: 0.07, green: 0.08, blue: 0.10))
        }
        .frame(width: size.width, height: size.height)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.white.opacity(0.12), lineWidth: 0.5))
        .shadow(color: .black.opacity(0.4), radius: 24, x: 0, y: 12)
        .padding(Self.margin)
        .environment(\.colorScheme, .dark)
    }

    static func layerSize(_ size: CGSize) -> CGSize {
        CGSize(width: size.width + margin * 2, height: size.height + margin * 2)
    }

    private func color(_ style: AdvTermStyle) -> Color {
        switch style {
        case .command: Color.white
        case .user: Color(red: 0.62, green: 0.82, blue: 1.0)
        case .agent: Color.white.opacity(0.82)
        case .dim: Color.white.opacity(0.42)
        case .notice: Color(red: 0.52, green: 0.90, blue: 0.62)
        }
    }
}

// MARK: - Text editor window (staged)

struct AdvEditorLine {
    enum Kind { case heading, body, added, gap }
    let text: String
    var kind: Kind = .body
}

/// A plain text editor showing a few lines of a file, with the added lines tinted.
struct AdvEditorWindow: View {
    static let margin: CGFloat = 40
    let title: String
    let lines: [AdvEditorLine]
    var size = CGSize(width: 640, height: 300)

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Color(white: 0.17)
                HStack { TrafficLights().padding(.leading, 14); Spacer() }
                Text(title).font(.system(size: 12, weight: .medium)).foregroundStyle(Color.white.opacity(0.6))
            }
            .frame(height: 30)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    HStack(alignment: .top, spacing: 12) {
                        Text("\(index + 1)").font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(Color.white.opacity(0.3)).frame(width: 22, alignment: .trailing)
                        Text(line.text.isEmpty ? " " : line.text)
                            .font(.system(size: 14, weight: line.kind == .heading ? .semibold : .regular, design: .monospaced))
                            .foregroundStyle(color(line.kind))
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 3).padding(.horizontal, 12)
                    .background(line.kind == .added ? Color(red: 0.2, green: 0.55, blue: 0.35).opacity(0.28) : Color.clear)
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 8)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color(red: 0.09, green: 0.10, blue: 0.12))
        }
        .frame(width: size.width, height: size.height)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.white.opacity(0.12), lineWidth: 0.5))
        .shadow(color: .black.opacity(0.4), radius: 24, x: 0, y: 12)
        .padding(Self.margin)
        .environment(\.colorScheme, .dark)
    }

    static func layerSize(_ size: CGSize) -> CGSize {
        CGSize(width: size.width + margin * 2, height: size.height + margin * 2)
    }

    private func color(_ kind: AdvEditorLine.Kind) -> Color {
        switch kind {
        case .heading: Color(red: 0.62, green: 0.82, blue: 1.0)
        case .body: Color.white.opacity(0.82)
        case .added: Color.white
        case .gap: Color.white.opacity(0.35)
        }
    }
}

// MARK: - macOS menu (staged)

/// The popup the card's ellipsis opens. SwiftUI `Menu` cannot render offscreen, so
/// the rows are staged with the app's own localized strings.
struct AdvMacMenu: View {
    enum Row {
        case header(String)
        case item(String, highlighted: Bool = false, checked: Bool = false, disabled: Bool = false)
        case separator
    }

    static let margin: CGFloat = 24
    /// Width of `conversationMenu`: a native menu is as wide as its longest item, and the English
    /// "Report completion to the main agent" needs more room than 250 points to stay on one line.
    static var conversationMenuWidth: CGFloat { StageLang.isEnglish ? 290 : 250 }
    /// Layer size of `conversationMenu`, margins included.
    static var conversationMenuSize: CGSize { CGSize(width: conversationMenuWidth + margin * 2, height: 416) }
    let rows: [Row]
    var width: CGFloat = 250

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                switch row {
                case .header(let text):
                    Text(text).font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.white.opacity(0.45))
                        .padding(.horizontal, 22).padding(.top, 6).padding(.bottom, 2)
                case .item(let text, let highlighted, let checked, let disabled):
                    HStack(spacing: 6) {
                        Text(checked ? "✓" : "").font(.system(size: 12, weight: .semibold)).frame(width: 12)
                        Text(text).font(.system(size: 13))
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(Color.white.opacity(disabled ? 0.35 : 1))
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(RoundedRectangle(cornerRadius: 5, style: .continuous)
                        .fill(highlighted ? Color(red: 0.04, green: 0.45, blue: 0.98) : Color.clear))
                    .padding(.horizontal, 5)
                case .separator:
                    Rectangle().fill(Color.white.opacity(0.14)).frame(height: 1).padding(.vertical, 5).padding(.horizontal, 10)
                }
            }
        }
        .padding(.vertical, 5)
        .frame(width: width, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color(white: 0.2).opacity(0.97)))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.white.opacity(0.16), lineWidth: 0.5))
        .shadow(color: .black.opacity(0.45), radius: 16, x: 0, y: 8)
        .padding(Self.margin)
        .environment(\.colorScheme, .dark)
    }

    /// The card's conversation menu (`PickyConversationMenu`), one row per item, for a finished
    /// Pickle with a session file: Stop task is disabled (`canStop`), the rest are enabled.
    static func conversationMenu(highlight: String?) -> AdvMacMenu {
        let copy = L10n.t("hud.menu.copyResume")
        let sync = L10n.t("hud.menu.syncFromPi")
        return AdvMacMenu(rows: [
            .header(L10n.t("hud.menu.section.quick")),
            .item(copy, highlighted: highlight == "copy"),
            .item(sync, highlighted: highlight == "sync"),
            .separator,
            .header(L10n.t("hud.menu.section.settings")),
            .item(L10n.t("hud.menu.notifyMainOnCompletion"), checked: true),
            .item(L10n.t("hud.menu.notifyMacOSOnCompletion")),
            .item(L10n.t("hud.menu.marksUnreadOnCompletion"), checked: true),
            .separator,
            .header(L10n.t("hud.menu.section.session")),
            .item(L10n.t("hud.menu.duplicate")),
            .item(L10n.t("hud.menu.rewind"), highlighted: highlight == "rewind"),
            .item(L10n.t("hud.menu.compact")),
            .item(L10n.t("hud.menu.stopSession"), disabled: true),
            .item(L10n.t("hud.menu.archive")),
        ], width: conversationMenuWidth)
    }
}

/// Popover frame around a production detail view (NSPopover cannot render offscreen).
enum AdvPopover { static let margin: CGFloat = 30 }

struct AdvPopoverFrame<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        content()
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(white: 0.16)))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.14), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.45), radius: 22, x: 0, y: 10)
            .padding(AdvPopover.margin)
            .environment(\.colorScheme, .dark)
    }
}

// MARK: - Hub window (production sidebar and pages)

/// Mirrors `PickyHubRootView`'s shell around one page view so pages whose tab or
/// data comes from view-local state can still be shown with production parts.
struct AdvHubShell<Content: View>: View {
    let hub: StageHubFixture
    @ViewBuilder var content: () -> Content
    @FocusState private var focus: String?

    var body: some View {
        let deps = hub.dependencies
        PickyHubModalOverlay(host: deps.modalHost) {
            HStack(spacing: 0) {
                PickyHubSidebarView(navigator: hub.navigator, inbox: deps.inbox, meetings: deps.meetings, remoteLock: .none, restartRequirement: .none, backgroundHost: deps.backgroundHost, dockDisplayIDProvider: { nil },
                                    focusedControl: $focus, onFeedbackTapped: {})
                GeometryReader { viewport in
                    content()
                        .frame(width: viewport.size.width, height: viewport.size.height, alignment: .topLeading)
                        .environment(\.pickyHubContentWidth, PickyHubGridPolicy.contentWidth(forViewportWidth: viewport.size.width))
                }
                .background(PickyHubTheme.Colors.canvas)
            }
        }
        .background(PickyHubTheme.Colors.canvas)
        .environmentObject(hub.navigator)
        .environmentObject(deps.modalHost)
        .environmentObject(deps.statisticsStore)
        .environmentObject(deps.pluginCatalog)
        .environment(\.pickyHubTextSelectionEnabled, true)
        .environment(\.pickyHubTypographyEnabled, true)
    }
}

extension StageLayers {
    /// Renders `content` as a Hub window layer: rounded corners, traffic lights, and room for the shadow.
    @discardableResult
    static func renderHubWindow<Content: View>(_ name: String, hub: StageHubFixture, page: PickyHubPage, dark: Bool = true,
                                               size: CGSize = PickyHubTheme.Layout.defaultWindowSize, settle: Bool = false,
                                               inWindow: Bool = false, @ViewBuilder _ content: () -> Content) throws -> NSImage {
        hub.navigator.select(page)
        let shell = content()
        return try render(name, dark: dark, size: size, pad: 0, settle: settle, inWindow: inWindow) {
            hubWindow(hub: hub, dark: dark, shell)
        }
    }

    /// The same window, kept mounted while the page's own tasks finish (a list that refreshes when it appears).
    static func renderHubWindowMounted<Content: View>(_ name: String, hub: StageHubFixture, page: PickyHubPage, dark: Bool = true,
                                                      size: CGSize = PickyHubTheme.Layout.defaultWindowSize, inWindow: Bool = false,
                                                      beforeCapture: ((NSWindow, NSView) async throws -> Void)? = nil,
                                                      @ViewBuilder _ content: () -> Content) async throws {
        hub.navigator.select(page)
        let shell = content()
        try await StageMountedRenderer.render(name, size: size, dark: dark, inWindow: inWindow, beforeCapture: beforeCapture) {
            hubWindow(hub: hub, dark: dark, shell)
        }
    }

    private static func hubWindow<Content: View>(hub: StageHubFixture, dark: Bool, _ content: Content) -> some View {
        PickyAppFontScaleRoot(store: hub.fontScaleStore) {
            AdvHubShell(hub: hub) { content }
                .environmentObject(hub.appearanceStore)
                .environmentObject(hub.hudVisibilityStore)
                .environmentObject(hub.updaterController)
                .environmentObject(hub.pluginReloadController)
                .preferredColorScheme(dark ? .dark : .light)
        }
        .overlay(alignment: .topLeading) { TrafficLights().padding(.leading, 14).padding(.top, 14) }
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.16), lineWidth: 0.5))
    }
}
