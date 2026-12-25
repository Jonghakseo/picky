//
//  PickyHubComponents.swift
//  Picky
//
//  Shared building blocks for hub pages: page/section headings, card chrome,
//  buttons, pills, and empty/error states. Every page composes these so the
//  seven screens read as one product.
//

import AppKit
import SwiftUI

// MARK: - Content measure

private struct PickyMainAgentNameKey: EnvironmentKey {
    static let defaultValue = PickyMainAgentNamePolicy.defaultName
}

private struct PickyHubContentWidthKey: EnvironmentKey {
    static let defaultValue: CGFloat = PickyHubTheme.Layout.contentMaxWidth
}

private struct PickyHubTextSelectionEnabledKey: EnvironmentKey {
    static let defaultValue = false
}

private struct PickyHubTypographyEnabledKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// Shared content opts into Hub typography without restyling standalone panels.
    var pickyHubTypographyEnabled: Bool {
        get { self[PickyHubTypographyEnabledKey.self] }
        set { self[PickyHubTypographyEnabledKey.self] = newValue }
    }

    /// The user's name for the main agent, provided by the hub root. Copy that names the main agent as the one
    /// talking or working reads it; copy about the app itself stays "Picky".
    var pickyMainAgentName: String {
        get { self[PickyMainAgentNameKey.self] }
        set { self[PickyMainAgentNameKey.self] = newValue }
    }

    /// Width of the main content column, provided above each page by the hub
    /// root so page-level grid policies receive the current window width.
    var pickyHubContentWidth: CGFloat {
        get { self[PickyHubContentWidthKey.self] }
        set { self[PickyHubContentWidthKey.self] = newValue }
    }

    /// Enables only text explicitly marked as read-only Hub content. This is
    /// separate from SwiftUI's global textSelection environment so controls,
    /// navigation labels, and clickable cards never inherit selection.
    var pickyHubTextSelectionEnabled: Bool {
        get { self[PickyHubTextSelectionEnabledKey.self] }
        set { self[PickyHubTextSelectionEnabledKey.self] = newValue }
    }
}

private struct PickyHubSelectableTextModifier: ViewModifier {
    let isSelectable: Bool
    @Environment(\.pickyHubTextSelectionEnabled) private var isEnabled

    @ViewBuilder
    func body(content: Content) -> some View {
        if isEnabled && isSelectable {
            content.textSelection(.enabled)
        } else {
            content
        }
    }
}

extension View {
    /// Marks read-only body, path, error, or statistics text as selectable when
    /// rendered inside the Hub without changing control-label interaction.
    ///
    /// Each selectable `Text` is backed by its own AppKit view, so text in rows
    /// that mount while scrolling pass `false` unless it is worth copying.
    func pickyHubSelectableText(_ isSelectable: Bool = true) -> some View {
        modifier(PickyHubSelectableTextModifier(isSelectable: isSelectable))
    }
}

/// Column count policy shared by every card grid in the hub.
enum PickyHubGridPolicy {
    static func contentWidth(forViewportWidth width: CGFloat) -> CGFloat {
        max(0, min(PickyHubTheme.Layout.contentMaxWidth, width - PickyHubTheme.Layout.contentHorizontalPadding * 2))
    }

    /// Pass `itemCount` for a fixed set of cards (summary tiles) so the last row
    /// is never left with a lone card when fewer columns fit the same number of
    /// rows: 4 cards become 2+2, 5 become 3+2, 6 become 3+3. The row count never
    /// grows, so a count that cannot be split evenly (7 in three columns) keeps
    /// its short last row. Open-ended lists (plugins, guides) omit it.
    static func columnCount(
        for contentWidth: CGFloat,
        maximum: Int = 3,
        minimumCardWidth: CGFloat = 0,
        spacing: CGFloat = 0,
        itemCount: Int? = nil
    ) -> Int {
        let widest = widestColumnCount(for: contentWidth, maximum: maximum, minimumCardWidth: minimumCardWidth, spacing: spacing)
        guard let itemCount, itemCount > 0 else { return widest }
        let rows = (itemCount + widest - 1) / widest
        return (itemCount + rows - 1) / rows
    }

    private static func widestColumnCount(for contentWidth: CGFloat, maximum: Int, minimumCardWidth: CGFloat, spacing: CGFloat) -> Int {
        let count: Int
        if contentWidth >= PickyHubTheme.Layout.threeColumnMinWidth {
            count = 3
        } else if contentWidth >= PickyHubTheme.Layout.twoColumnMinWidth {
            count = 2
        } else {
            count = 1
        }
        let fittingCount = minimumCardWidth > 0 ? max(1, Int((max(0, contentWidth) + spacing) / (minimumCardWidth + spacing))) : count
        return max(1, min(count, maximum, fittingCount))
    }
}

/// Standard scrolling page body: centered column, mockup insets, and the
/// measured width published into the environment. Pages that need their own
/// scroll ownership (the conversation page) do not use this.
struct PickyHubPageScroll<Content: View>: View {
    let page: PickyHubPage
    var showsIndicators = false
    @ViewBuilder var content: () -> Content
    @State private var scrollCoordinator = PickyHubPageScrollCoordinator()

    var body: some View {
        ScrollView(.vertical, showsIndicators: showsIndicators) {
            VStack(alignment: .leading, spacing: 0) {
                content()
            }
                .frame(maxWidth: PickyHubTheme.Layout.contentMaxWidth, alignment: .leading)
                .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
                .padding(.top, PickyHubTheme.Layout.contentTopPadding)
                .padding(.bottom, PickyHubTheme.Layout.contentBottomPadding)
                .frame(maxWidth: .infinity)
                .background {
                    PickyHubEnclosingScrollViewResolver { scrollView in
                        scrollCoordinator.attach(to: scrollView)
                    }
                }
        }
        .onPickyHubNavigatorChange(of: \.pageScrollResetRequest, initial: true) { navigator, request in
            guard let request, request.page == page, navigator.selectedPage == page else { return }
            scrollCoordinator.scrollToTop()
        }
    }
}

@MainActor
private final class PickyHubPageScrollCoordinator {
    private weak var scrollView: NSScrollView?

    func attach(to scrollView: NSScrollView) {
        self.scrollView = scrollView
    }

    func scrollToTop() {
        guard let scrollView else { return }
        let clipView = scrollView.contentView
        clipView.scroll(to: CGPoint(x: clipView.bounds.origin.x, y: -scrollView.contentInsets.top))
        scrollView.reflectScrolledClipView(clipView)
    }
}

struct PickyHubEnclosingScrollViewResolver: NSViewRepresentable {
    let onResolve: (NSScrollView) -> Void

    func makeNSView(context: Context) -> PickyHubScrollHostView {
        let view = PickyHubScrollHostView()
        view.onResolve = onResolve
        return view
    }

    func updateNSView(_ nsView: PickyHubScrollHostView, context: Context) {
        nsView.onResolve = onResolve
        nsView.resolve()
    }

    static func dismantleNSView(_ nsView: PickyHubScrollHostView, coordinator: ()) {
        nsView.onResolve = nil
    }
}

final class PickyHubScrollHostView: NSView {
    var onResolve: ((NSScrollView) -> Void)?

    override func viewDidMoveToSuperview() {
        super.viewDidMoveToSuperview()
        resolve()
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        resolve()
    }

    func resolve() {
        guard let scrollView = enclosingScrollView else { return }
        onResolve?(scrollView)
    }
}

/// Hub-wide selector chrome backed by the shared native popup implementation.
/// This preserves AppKit menu, keyboard, focus, and accessibility behavior.
struct PickyHubMenuPicker<Value: Hashable>: View {
    let title: String
    @Binding var selection: Value
    let options: [PickyNativeMenuOption<Value>]

    var body: some View {
        PickyNativeMenuPicker(title: title, selection: $selection, options: options)
            .environment(\.pickyUsesSubtleMenuChrome, true)
            .environment(\.pickySubtleMenuPalette, .hub)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
    }
}

// MARK: - Headings

struct PickyHubPageHeader: View {
    let title: PickyL10nKey
    let subtitle: PickyL10nKey

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(l10n: title)
                .pickyFont(size: PickyHubTheme.Typography.pageTitle, weight: .semibold)
                .tracking(-0.8)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            Text(l10n: subtitle)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, PickyHubTheme.Layout.sectionSpacing)
    }
}

/// Section heading with the mockup's blue glyph above the title and an
/// optional trailing text link ("모두 보기").
struct PickyHubSectionHeading: View {
    let systemImage: String?
    let title: LocalizedStringKey
    var linkTitle: PickyL10nKey?
    var linkAction: (() -> Void)?

    init(systemImage: String? = nil, title: LocalizedStringKey, linkTitle: PickyL10nKey? = nil, linkAction: (() -> Void)? = nil) {
        self.systemImage = systemImage
        self.title = title
        self.linkTitle = linkTitle
        self.linkAction = linkAction
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: 12) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                if let systemImage {
                    Image(systemName: systemImage)
                        .pickyFont(size: 26, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.action)
                        .frame(height: 31)
                        .accessibilityHidden(true)
                }
                Text(title)
                    .pickyFont(size: PickyHubTheme.Typography.sectionTitle, weight: .semibold)
                    .tracking(-1)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
            }
            Spacer(minLength: 8)
            if let linkTitle, let linkAction {
                PickyHubTextLink(title: linkTitle, action: linkAction)
                    .padding(.bottom, 4)
            }
        }
        .padding(.bottom, PickyHubTheme.Layout.sectionHeadingBottom)
    }
}

/// Smaller heading used inside pages (mockup `.section h2`, 18px).
struct PickyHubSubsectionTitle: View {
    let title: LocalizedStringKey
    var body: some View {
        Text(title)
            .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
            .tracking(-0.5)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .accessibilityAddTraits(.isHeader)
            .padding(.bottom, 12)
    }
}

struct PickyHubTextLink: View {
    let title: PickyL10nKey
    /// The accent color, or a quieter one for a link that sits beside a primary one.
    var color: Color = PickyHubTheme.Colors.link
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            Text(l10n: title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(color)
                .underline(isHovering)
                .padding(.horizontal, DS.Spacing.space1)
                .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
    }
}

// MARK: - Tabs

/// One tab of a small text tab row.
struct PickyHubTabButton: View {
    let title: String
    let isSelected: Bool
    let action: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            Text(verbatim: title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .monospacedDigit()
                .foregroundColor(isSelected ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                .background(
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                        .fill(isSelected || isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
                )
                .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }
}

// MARK: - Card chrome

struct PickyHubCardStyle: ViewModifier {
    var radius: CGFloat = PickyHubTheme.Radius.card
    var fill: Color = PickyHubTheme.Colors.cardBackground
    var border: Color = PickyHubTheme.Colors.border
    var shadow = false

    func body(content: Content) -> some View {
        content
            .background(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(fill)
            )
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .stroke(border, lineWidth: 1)
            )
            .modifier(OptionalShadow(enabled: shadow))
    }

    private struct OptionalShadow: ViewModifier {
        let enabled: Bool
        func body(content: Content) -> some View {
            if enabled { content.pickyHubSubtleShadow() } else { content }
        }
    }
}

extension View {
    func pickyHubCard(
        radius: CGFloat = PickyHubTheme.Radius.card,
        fill: Color = PickyHubTheme.Colors.cardBackground,
        border: Color = PickyHubTheme.Colors.border,
        shadow: Bool = false
    ) -> some View {
        modifier(PickyHubCardStyle(radius: radius, fill: fill, border: border, shadow: shadow))
    }
}

// MARK: - Text input chrome

/// Frame for every Hub text field: the shared control height and inset,
/// control radius, canvas fill, and border, so a field lines up with the
/// 32pt buttons beside it. A rejected entry swaps the border for the danger
/// tone, and keyboard focus uses the ring of the other custom Hub controls.
/// The call site keeps the text role, because names, URLs, and identifiers
/// use different fonts.
struct PickyHubInputChrome: ViewModifier {
    let isFocused: Bool
    var isInvalid = false
    /// A field that grows to several lines keeps a vertical inset; a single
    /// line is centered in the control height instead.
    var isMultiline = false
    @Environment(\.isEnabled) private var isEnabled

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .padding(.vertical, isMultiline ? DS.Spacing.space2 : 0)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .pickyHubCard(
                radius: PickyHubTheme.Radius.control,
                fill: PickyHubTheme.Colors.canvas,
                border: isInvalid ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.border
            )
            .opacity(isEnabled ? 1 : PickyHubTheme.Control.disabledOpacity)
            .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control, always: true)
    }
}

extension View {
    /// Apply to a `.plain` text field, or to a row that holds one with an icon.
    func pickyHubInputChrome(isFocused: Bool, isInvalid: Bool = false, isMultiline: Bool = false) -> some View {
        modifier(PickyHubInputChrome(isFocused: isFocused, isInvalid: isInvalid, isMultiline: isMultiline))
    }
}

// MARK: - Buttons

/// Outline pill with Action Blue text (mockup `.action-button`).
struct PickyHubPillButton: View {
    /// Localized copy shown on the button.
    let label: String
    var systemImage: String?
    var isBusy = false
    let action: () -> Void

    init(title: PickyL10nKey, systemImage: String? = nil, isBusy: Bool = false, action: @escaping () -> Void) {
        self.init(localizedTitle: title.resolved, systemImage: systemImage, isBusy: isBusy, action: action)
    }

    /// For copy that is already localized, such as `L10n.t(key, args...)`.
    init(localizedTitle: String, systemImage: String? = nil, isBusy: Bool = false, action: @escaping () -> Void) {
        label = localizedTitle
        self.systemImage = systemImage
        self.isBusy = isBusy
        self.action = action
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if isBusy {
                    ProgressView().controlSize(.mini)
                } else if let systemImage {
                    Image(systemName: systemImage)
                        .pickyFont(size: 10, weight: .medium)
                }
                Text(pickyLocalized: label)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundColor(PickyHubTheme.Colors.action)
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .padding(.vertical, PickyHubTheme.Spacing.related)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .background(
                Capsule(style: .continuous)
                    .fill(isHovering ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.canvas)
            )
            .overlay(
                Capsule(style: .continuous)
                    .stroke(isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, lineWidth: 1)
            )
            .contentShape(Capsule())
        }
        .buttonStyle(PickyHubPressStyle())
        .disabled(isBusy)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.pill)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
    }
}

enum PickyHubButtonRole {
    case primary
    case secondary
    case danger
}

/// Rectangular button in three roles (mockup `.primary-button`,
/// `.secondary-button`, `.danger-button`).
struct PickyHubButton: View {
    let title: String
    var role: PickyHubButtonRole = .primary
    var systemImage: String?
    var isBusy = false
    var isEnabled = true
    var minWidth: CGFloat? = nil
    /// True when `title` is final text (it may carry a user-chosen name), so it
    /// is shown and announced as-is instead of being looked up as a key.
    var titleIsLiteral = false
    /// A key the button answers to (`.defaultAction`, `.cancelAction`). The face is drawn over a native button that takes the press,
    /// so the key is carried by a hidden SwiftUI button beside it.
    var keyboardShortcut: KeyboardShortcut? = nil
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var parentEnabled
    @State private var isHovering = false
    @State private var isFocused = false
    @State private var isPressed = false

    var body: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            if isBusy {
                ProgressView().controlSize(.mini)
            } else if let systemImage {
                Image(systemName: systemImage)
                    .pickyFont(size: 11, weight: .medium)
            }
            titleText
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundColor(foreground)
        .frame(minWidth: minWidth)
        .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
        .padding(.vertical, PickyHubTheme.Spacing.related)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .fill(background)
        )
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .stroke(borderColor, lineWidth: 1)
        )
        .opacity(parentEnabled && !isBusy && isEnabled ? (isPressed ? 0.8 : 1) : PickyHubTheme.Control.disabledOpacity)
        .offset(y: isPressed && !reduceMotion ? 1 : 0)
        .overlay {
            PickyHubNativeButton(accessibilityLabel: titleIsLiteral ? title : L10n.t(title),
                                 onPress: action,
                                 onFocusChanged: { isFocused = $0 },
                                 onPressedChanged: { isPressed = $0 })
        }
        .disabled(isBusy || !isEnabled)
        .background {
            if let keyboardShortcut {
                Button(action: action) { EmptyView() }
                    .keyboardShortcut(keyboardShortcut)
                    .disabled(isBusy || !isEnabled || !parentEnabled)
                    .frame(width: 0, height: 0)
                    .opacity(0)
                    .accessibilityHidden(true)
            }
        }
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
    }

    private var titleText: Text {
        titleIsLiteral ? Text(verbatim: title) : Text(l10n: PickyL10nKey(title))
    }

    private var foreground: Color {
        switch role {
        case .primary: PickyHubTheme.Colors.textOnAction
        case .secondary: PickyHubTheme.Colors.textSecondary
        case .danger: PickyHubTheme.Colors.danger
        }
    }

    private var background: Color {
        switch role {
        case .primary: isHovering ? PickyHubTheme.Colors.actionHover : PickyHubTheme.Colors.buttonBackground
        case .secondary: isHovering ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.canvas
        case .danger: isHovering ? PickyHubTheme.Colors.dangerTint : PickyHubTheme.Colors.canvas
        }
    }

    private var borderColor: Color {
        switch role {
        case .primary: isHovering ? PickyHubTheme.Colors.actionHover : PickyHubTheme.Colors.buttonBackground
        case .secondary: isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border
        case .danger: PickyHubTheme.Colors.danger
        }
    }
}

/// Circular 34pt icon button (mockup `.icon-button`).
struct PickyHubIconCircleButton: View {
    var systemImage: String = ""
    let accessibilityLabel: LocalizedStringKey
    var textSymbol: String? = nil
    var fill: Color = PickyHubTheme.Colors.canvas
    var foreground: Color = PickyHubTheme.Colors.textSecondary
    var border: Color = PickyHubTheme.Colors.border
    var hoverForeground: Color = PickyHubTheme.Colors.action
    var size: CGFloat = 34
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            Group {
                if let textSymbol {
                    Text(verbatim: textSymbol)
                } else {
                    Image(systemName: systemImage)
                }
            }
                .pickyFont(size: 14, weight: .medium)
                .foregroundColor(isHovering ? hoverForeground : foreground)
                .frame(width: size, height: size)
                .background(Circle().fill(fill))
                .overlay(Circle().stroke(isHovering ? hoverForeground : border, lineWidth: 1))
                .contentShape(Circle())
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: size / 2)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .help(Text(accessibilityLabel))
        .accessibilityLabel(Text(accessibilityLabel))
    }
}

/// Press feedback shared by hub buttons: 1pt sink, no colour change (colour is
/// owned by the hover state of each button).
struct PickyHubPressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : PickyHubTheme.Control.disabledOpacity)
            .offset(y: configuration.isPressed && !reduceMotion ? 1 : 0)
            .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: configuration.isPressed)
    }
}

// MARK: - Pills / badges

/// Small outlined chip (mockup `.stat-badge`, `.insight-badge`).
struct PickyHubBadgePill: View {
    let text: String
    var onAccent = false

    var body: some View {
        Text(text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .monospacedDigit()
            .foregroundColor(onAccent ? PickyHubTheme.Colors.textOnAction : PickyHubTheme.Colors.textPrimary)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(
                Capsule(style: .continuous)
                    .fill(onAccent ? Color.white.opacity(0.16) : PickyHubTheme.Colors.canvas)
            )
            .overlay(
                Capsule(style: .continuous)
                    .stroke(onAccent ? Color.white.opacity(0.46) : PickyHubTheme.Colors.border.opacity(0.9), lineWidth: 1)
            )
            .fixedSize()
    }
}

// MARK: - States

/// Centered empty state (mockup `.empty-state`).
struct PickyHubEmptyState: View {
    var systemImage: String = "tray"
    let title: Text
    let message: Text
    var actionTitle: String?
    /// True when `actionTitle` is already-final text (it carries a user-chosen
    /// name) instead of a localization key.
    var actionTitleIsLiteral = false
    var actionSystemImage: String?
    var actionIsBusy = false
    var actionIsEnabled = true
    var action: (() -> Void)?

    init(
        systemImage: String = "tray",
        title: LocalizedStringKey,
        message: LocalizedStringKey,
        actionTitle: String? = nil,
        actionSystemImage: String? = nil,
        action: (() -> Void)? = nil
    ) {
        self.systemImage = systemImage
        self.title = Text(title)
        self.message = Text(message)
        self.actionTitle = actionTitle
        self.actionSystemImage = actionSystemImage
        self.action = action
    }

    /// For copy that already contains a user-chosen name. The text is shown
    /// as-is, never looked up as a localization key.
    init(
        systemImage: String = "tray",
        literalTitle: String,
        literalMessage: String,
        literalActionTitle: String? = nil,
        actionSystemImage: String? = nil,
        actionIsBusy: Bool = false,
        actionIsEnabled: Bool = true,
        action: (() -> Void)? = nil
    ) {
        self.systemImage = systemImage
        self.title = Text(verbatim: literalTitle)
        self.message = Text(verbatim: literalMessage)
        self.actionTitle = literalActionTitle
        self.actionTitleIsLiteral = true
        self.actionSystemImage = actionSystemImage
        self.actionIsBusy = actionIsBusy
        self.actionIsEnabled = actionIsEnabled
        self.action = action
    }

    var body: some View {
        VStack(spacing: PickyHubTheme.Spacing.field) {
            Image(systemName: systemImage)
                .pickyFont(size: 22, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.action)
                .frame(width: 52, height: 52)
                .background(Circle().fill(PickyHubTheme.Colors.actionTint))
                .accessibilityHidden(true)
            title
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .tracking(-0.4)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .multilineTextAlignment(.center)
            message
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 360)
                .pickyHubSelectableText()
            if let actionTitle, let action {
                PickyHubButton(
                    title: actionTitle,
                    role: .primary,
                    systemImage: actionSystemImage,
                    isBusy: actionIsBusy,
                    isEnabled: actionIsEnabled,
                    titleIsLiteral: actionTitleIsLiteral,
                    action: action
                )
                .padding(.top, 8)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
        .padding(.horizontal, 24)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
    }
}

enum PickyHubInlineStatusTone {
    case neutral
    case success
    case error
    case warning
}

/// Inline status/error line with an optional action (typically "다시 시도").
struct PickyHubInlineStatus: View {
    let tone: PickyHubInlineStatusTone
    let message: String
    var actionTitle: PickyL10nKey?
    var action: (() -> Void)?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: icon)
                .pickyFont(size: 11, weight: .medium)
                .foregroundColor(color)
                .accessibilityHidden(true)
            Text(message)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(tone == .error ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            if let actionTitle, let action {
                PickyHubTextLink(title: actionTitle, action: action)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var icon: String {
        switch tone {
        case .neutral: "info.circle"
        case .success: "checkmark.circle.fill"
        case .error: "exclamationmark.triangle.fill"
        case .warning: "exclamationmark.circle"
        }
    }

    private var color: Color {
        switch tone {
        case .neutral: PickyHubTheme.Colors.textTertiary
        case .success: PickyHubTheme.Colors.success
        case .error: PickyHubTheme.Colors.danger
        case .warning: PickyHubTheme.Colors.warning
        }
    }
}

/// Loading placeholder for asynchronous sections.
struct PickyHubLoadingRow: View {
    let message: LocalizedStringKey
    var body: some View {
        HStack(spacing: 10) {
            ProgressView().controlSize(.small)
            Text(message)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .pickyHubSelectableText()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .pickyHubCard()
    }
}

/// Neutral placeholder block that stands in for a thumbnail.
struct PickyHubPlaceholderVisual: View {
    var cornerRadius: CGFloat = PickyHubTheme.Radius.control
    var systemImage: String?
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(PickyHubTheme.Colors.muted)
            if let systemImage {
                Image(systemName: systemImage)
                    .pickyFont(size: 22, weight: .medium)
                    .foregroundColor(Color.white.opacity(0.85))
            }
        }
        .accessibilityHidden(true)
    }
}
