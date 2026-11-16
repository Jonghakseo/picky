import AppKit
import SwiftUI

private struct PickyUsesSubtleMenuChromeKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// Opts a native popup into Picky's quiet control chrome while retaining
    /// AppKit's menu, keyboard navigation, accessibility, and focus behavior.
    var pickyUsesSubtleMenuChrome: Bool {
        get { self[PickyUsesSubtleMenuChromeKey.self] }
        set { self[PickyUsesSubtleMenuChromeKey.self] = newValue }
    }

    /// The least height of a popup in the quiet chrome, at 100% app font size. 30pt unless a tight row (the PR popover's
    /// auto-management row) asks for less.
    var pickySubtleMenuControlHeight: CGFloat {
        get { self[PickySubtleMenuControlHeightKey.self] }
        set { self[PickySubtleMenuControlHeightKey.self] = newValue }
    }
}

/// The colors of a popup in the quiet chrome. The same control sits in the dock's popovers and in the Hub;
/// each window draws it with its own colors, so a theme can restyle one without the other.
enum PickySubtleMenuPalette: Equatable {
    case hud
    case hub

    var fill: Color { self == .hub ? PickyHubTheme.Colors.canvas : DS.Colors.surface2 }
    var hoverFill: Color { self == .hub ? PickyHubTheme.Colors.navHighlight : DS.Colors.surface3 }
    var pressedFill: Color { self == .hub ? PickyHubTheme.Colors.navHighlight : DS.Colors.surface4 }
    var disabledFill: Color { self == .hub ? PickyHubTheme.Colors.navHighlight : DS.Colors.disabledBackground }
    var border: Color { self == .hub ? PickyHubTheme.Colors.border : DS.Colors.borderSubtle }
    /// The border when the user asked macOS for more contrast.
    var strongBorder: Color { self == .hub ? PickyHubTheme.Colors.textTertiary : DS.Colors.borderStrong }
    var text: Color { self == .hub ? PickyHubTheme.Colors.textPrimary : DS.Colors.textPrimary }
    var disabledText: Color { self == .hub ? PickyHubTheme.Colors.textTertiary : DS.Colors.disabledText }
}

private struct PickySubtleMenuPaletteKey: EnvironmentKey {
    static let defaultValue = PickySubtleMenuPalette.hud
}

extension EnvironmentValues {
    /// Whose colors a popup in the quiet chrome draws with. The Hub root sets `.hub`.
    var pickySubtleMenuPalette: PickySubtleMenuPalette {
        get { self[PickySubtleMenuPaletteKey.self] }
        set { self[PickySubtleMenuPaletteKey.self] = newValue }
    }
}

private struct PickySubtleMenuControlHeightKey: EnvironmentKey {
    // Component metric: 30pt at 100% gives settings menus a stable target without
    // making them read like large buttons. It scales with the user's app font size.
    static let defaultValue: CGFloat = 30
}

struct PickyNativeMenuOption<Value: Hashable>: Equatable {
    let value: Value
    let title: String
}

/// Keeps AppKit's keyboard/accessibility behavior without SwiftUI rebuilding
/// attributed menu labels when the window's focus environment changes.
struct PickyNativeMenuPicker<Value: Hashable>: NSViewRepresentable {
    let title: String
    @Binding var selection: Value
    let options: [PickyNativeMenuOption<Value>]
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.controlSize) private var controlSize
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyUsesSubtleMenuChrome) private var usesSubtleMenuChrome
    @Environment(\.pickySubtleMenuControlHeight) private var subtleControlHeight
    @Environment(\.pickySubtleMenuPalette) private var palette

    func makeCoordinator() -> Coordinator { Coordinator(selection: $selection) }

    func makeNSView(context: Context) -> NSPopUpButton {
        let button = PickySubtleMenuPopUpButton(frame: .zero, pullsDown: false)
        button.menu = NSMenu()
        button.menu?.autoenablesItems = false
        button.target = context.coordinator
        button.action = #selector(Coordinator.selectionChanged(_:))
        button.setContentHuggingPriority(.defaultLow, for: .horizontal)
        return button
    }

    func updateNSView(_ button: NSPopUpButton, context: Context) {
        context.coordinator.apply(
            to: button, title: title, selection: $selection, options: options,
            isEnabled: isEnabled, controlSize: nativeControlSize, fontScale: fontScale,
            usesSubtleMenuChrome: usesSubtleMenuChrome, subtleControlHeight: subtleControlHeight, palette: palette
        )
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSPopUpButton, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? nsView.intrinsicContentSize.width, height: nsView.intrinsicContentSize.height)
    }

    private var nativeControlSize: NSControl.ControlSize {
        switch controlSize {
        case .mini: .mini
        case .small: .small
        case .large, .extraLarge: .large
        default: .regular
        }
    }

    final class Coordinator: NSObject {
        private var selection: Binding<Value>
        private var appliedOptions: [PickyNativeMenuOption<Value>] = []
        private var appliedTitle: String?
        private var appliedControlSize: NSControl.ControlSize?
        private var appliedFontScale: CGFloat?

        init(selection: Binding<Value>) { self.selection = selection }

        /// The menu and its items are retained on focus-only, selection-only,
        /// enabled-state, and chrome-only updates. This is a tested native-work contract.
        func apply(
            to button: NSPopUpButton,
            title: String,
            selection: Binding<Value>,
            options: [PickyNativeMenuOption<Value>],
            isEnabled: Bool,
            controlSize: NSControl.ControlSize,
            fontScale: CGFloat,
            usesSubtleMenuChrome: Bool,
            subtleControlHeight: CGFloat = 30,
            palette: PickySubtleMenuPalette = .hud
        ) {
            self.selection = selection
            if appliedOptions != options {
                PickyPerf.interval("settings_native_menu_update") {
                    if appliedOptions.map(\.value) == options.map(\.value) {
                        for (index, option) in options.enumerated() where appliedOptions[index].title != option.title {
                            button.item(at: index)?.title = option.title
                        }
                    } else {
                        button.removeAllItems()
                        // addItem(withTitle:) deduplicates equal titles. Distinct values
                        // may legitimately share a display name, so append NSMenuItems.
                        for option in options {
                            button.menu?.addItem(NSMenuItem(title: option.title, action: nil, keyEquivalent: ""))
                        }
                    }
                }
                (button as? PickySubtleMenuPopUpButton)?.menuItemsDidChange()
                appliedOptions = options
            }
            let index = options.firstIndex { $0.value == selection.wrappedValue } ?? -1
            if button.indexOfSelectedItem != index { button.selectItem(at: index) }
            let enabled = isEnabled && !options.isEmpty
            if button.isEnabled != enabled { button.isEnabled = enabled }
            if appliedTitle != title {
                button.setAccessibilityLabel(title)
                appliedTitle = title
            }
            if appliedControlSize != controlSize || appliedFontScale != fontScale {
                button.controlSize = controlSize
                // design-token-exception: retain native popup metrics at the user's app font scale
                let font = NSFont.systemFont(ofSize: NSFont.systemFontSize(for: controlSize) * fontScale)
                button.font = font
                button.menu?.font = font
                (button as? PickySubtleMenuPopUpButton)?.menuItemsDidChange()
                appliedControlSize = controlSize
                appliedFontScale = fontScale
            }
            // Chrome updates are visual-only. Calling this on every update also keeps
            // its component metric proportional to a changed app font scale.
            (button as? PickySubtleMenuPopUpButton)?.setUsesSubtleMenuChrome(
                usesSubtleMenuChrome, fontScale: fontScale, controlHeight: subtleControlHeight, palette: palette)
            (button as? PickySubtleMenuPopUpButton)?.updateTruncationToolTip()
        }

        @objc func selectionChanged(_ button: NSPopUpButton) {
            let index = button.indexOfSelectedItem
            guard button.isEnabled, appliedOptions.indices.contains(index) else { return }
            let value = appliedOptions[index].value
            guard value != selection.wrappedValue else { return }
            selection.wrappedValue = value
        }
    }
}

/// The standard `NSPopUpButton` interaction is intentionally retained. This subclass
/// only replaces its drawing when the enclosing SwiftUI view opts in to quiet chrome.
private final class PickySubtleMenuPopUpButton: NSPopUpButton {
    /// The least height in the quiet chrome at 100% (`pickySubtleMenuControlHeight`).
    private var baseControlHeight: CGFloat = 30

    /// The subtle chrome draws inside the bounds only, and says so. A view that does not clip to its bounds (the default since
    /// macOS 14) has the whole scroll viewport as its visible rect, so each scroll step handed every visible button the newly
    /// exposed strip to redraw: 7,986 draws for 152 buttons made in 8 s of scrolling the Vault's list, and 599 with this
    /// (docs/perf-profiling.md, 2026-11 Vault list). The native drawing keeps AppKit's default: its focus ring and shadow reach
    /// past the bounds.
    private var usesSubtleMenuChrome = false {
        didSet { clipsToBounds = usesSubtleMenuChrome }
    }
    private var fontScale: CGFloat = 1
    private var palette = PickySubtleMenuPalette.hud
    private var isHovered = false
    private var trackingArea: NSTrackingArea?
    /// AppKit sizes a popup by measuring every menu item, and that call can
    /// re-enter a pending SwiftUI layout. Hub settings hold menus with every
    /// available model, and re-measuring them on each SwiftUI update showed up
    /// as about 80 ms of a 390 ms hang when Settings was reopened
    /// (docs/perf-profiling.md, 2026-10 Hub settings entry). The width depends
    /// only on the items and font, so keep it until one of those changes.
    private var measuredMenuSize: NSSize?
    private var measuredSelectedTitle: (title: String, font: NSFont?, width: CGFloat)?

    /// What a menu's size depends on. Every button made here is a plain pop-up of text items, so the titles, the font, and the
    /// control size are all of it.
    private struct MenuSizeKey: Hashable {
        let titles: [String]
        let fontName: String
        let fontSize: CGFloat
        let controlSize: UInt
    }

    /// Menu sizes shared by every button with the same items. A list gives each row the same two menus, and rows are made as they
    /// scroll into view: with one measurement per button, AppKit's `intrinsicContentSize` was 17% of the main thread while the
    /// Vault's list scrolled (docs/perf-profiling.md, 2026-11 Vault list). Kept until the app quits; a display setting that changes
    /// control metrics without changing the font would leave a stale width, which only matters to the unstyled button.
    private static var sharedMenuSizes: [MenuSizeKey: NSSize] = [:]

    /// Call after changing menu items, their titles, the font, or the control size.
    func menuItemsDidChange() {
        measuredMenuSize = nil
        measuredSelectedTitle = nil
        invalidateIntrinsicContentSize()
    }

    private var menuSize: NSSize {
        if let measuredMenuSize { return measuredMenuSize }
        let key = MenuSizeKey(
            titles: itemTitles, fontName: font?.fontName ?? "", fontSize: font?.pointSize ?? 0, controlSize: controlSize.rawValue
        )
        let size: NSSize
        if let shared = Self.sharedMenuSizes[key] {
            size = shared
        } else {
            size = super.intrinsicContentSize
            // Settings menus list every model; a few hundred distinct menus is far more than a session makes.
            if Self.sharedMenuSizes.count >= 512 { Self.sharedMenuSizes.removeAll(keepingCapacity: true) }
            Self.sharedMenuSizes[key] = size
        }
        measuredMenuSize = size
        return size
    }

    /// Asked for on every SwiftUI update and layout pass, so the string is measured once per title and font.
    private var selectedTitleWidth: CGFloat {
        let title = titleOfSelectedItem ?? ""
        if let measured = measuredSelectedTitle, measured.title == title, measured.font == font { return measured.width }
        let width = (title as NSString)
            .size(withAttributes: [.font: font ?? NSFont.systemFont(ofSize: NSFont.systemFontSize)])
            .width
        measuredSelectedTitle = (title, font, width)
        return width
    }

    private var subtleChromeTitleInset: CGFloat {
        (DS.Spacing.space2 + DS.Spacing.space5) * fontScale
    }

    func setUsesSubtleMenuChrome(_ enabled: Bool, fontScale: CGFloat, controlHeight: CGFloat, palette: PickySubtleMenuPalette = .hud) {
        let changed = usesSubtleMenuChrome != enabled || self.fontScale != fontScale || baseControlHeight != controlHeight
        usesSubtleMenuChrome = enabled
        self.fontScale = fontScale
        baseControlHeight = controlHeight
        if changed {
            invalidateIntrinsicContentSize()
            needsDisplay = true
        }
        if self.palette != palette {
            self.palette = palette
            needsDisplay = true
        }
    }

    override var intrinsicContentSize: NSSize {
        let size = menuSize
        guard usesSubtleMenuChrome else { return size }
        let contentWidth = selectedTitleWidth + subtleChromeTitleInset
        return NSSize(width: max(size.width, ceil(contentWidth)), height: max(size.height, baseControlHeight * fontScale))
    }

    override func layout() {
        super.layout()
        updateTruncationToolTip()
    }

    /// The selected title is already visible on the button, so it is repeated as a
    /// tooltip only when the row is too narrow to show it in full.
    func updateTruncationToolTip() {
        let title = titleOfSelectedItem ?? ""
        // Only the selected title has to fit; measuring the whole menu here ran
        // on every SwiftUI update and every layout pass.
        let neededWidth = usesSubtleMenuChrome ? selectedTitleWidth + subtleChromeTitleInset : menuSize.width
        let isTruncated = !title.isEmpty && bounds.width > 0 && neededWidth > bounds.width + 0.5
        let tip = isTruncated ? title : nil
        if toolTip != tip { toolTip = tip }
    }

    override var focusRingMaskBounds: NSRect {
        usesSubtleMenuChrome ? bounds : super.focusRingMaskBounds
    }

    override func drawFocusRingMask() {
        guard usesSubtleMenuChrome else {
            super.drawFocusRingMask()
            return
        }
        NSBezierPath(roundedRect: bounds, xRadius: DS.CornerRadius.control, yRadius: DS.CornerRadius.control).fill()
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        // `.inVisibleRect` keeps the area on the visible part by itself, so one area lasts the button's life.
        guard trackingArea == nil else { return }
        let trackingArea = NSTrackingArea(
            rect: .zero,
            options: [.activeInKeyWindow, .inVisibleRect, .mouseEnteredAndExited],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(trackingArea)
        self.trackingArea = trackingArea
    }

    override func mouseEntered(with event: NSEvent) {
        super.mouseEntered(with: event)
        guard !isHovered else { return }
        isHovered = true
        needsDisplay = true
    }

    override func mouseExited(with event: NSEvent) {
        super.mouseExited(with: event)
        guard isHovered else { return }
        isHovered = false
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        guard usesSubtleMenuChrome else {
            super.draw(dirtyRect)
            return
        }

        let increaseContrast = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        let fill: NSColor
        if !isEnabled {
            fill = NSColor(palette.disabledFill)
        } else if isHighlighted {
            fill = NSColor(palette.pressedFill)
        } else if isHovered {
            fill = NSColor(palette.hoverFill)
        } else {
            fill = NSColor(palette.fill)
        }
        let border = NSColor(increaseContrast ? palette.strongBorder : palette.border)
        let textColor = NSColor(isEnabled ? palette.text : palette.disabledText)

        let controlPath = NSBezierPath(roundedRect: bounds, xRadius: DS.CornerRadius.control, yRadius: DS.CornerRadius.control)
        fill.setFill()
        controlPath.fill()
        border.setStroke()
        controlPath.lineWidth = 1
        controlPath.stroke()

        let chevronWidth = DS.Spacing.space2 * fontScale
        let chevronCenterX = bounds.maxX - DS.Spacing.space3 * fontScale
        let chevronCenterY = bounds.midY
        let chevron = NSBezierPath()
        let chevronDirection: CGFloat = isFlipped ? -1 : 1
        let chevronHalfHeight = DS.Spacing.space1 * fontScale / 2 * chevronDirection
        chevron.move(to: NSPoint(x: chevronCenterX - chevronWidth / 2, y: chevronCenterY + chevronHalfHeight))
        chevron.line(to: NSPoint(x: chevronCenterX, y: chevronCenterY - chevronHalfHeight))
        chevron.line(to: NSPoint(x: chevronCenterX + chevronWidth / 2, y: chevronCenterY + chevronHalfHeight))
        chevron.lineWidth = 1
        chevron.lineCapStyle = .round
        chevron.lineJoinStyle = .round
        textColor.setStroke()
        chevron.stroke()

        let titleRect = NSRect(
            x: bounds.minX + DS.Spacing.space2 * fontScale,
            y: bounds.minY,
            width: max(0, bounds.width - (DS.Spacing.space2 + DS.Spacing.space5) * fontScale),
            height: bounds.height
        )
        let paragraphStyle = NSMutableParagraphStyle()
        paragraphStyle.lineBreakMode = .byTruncatingTail
        let title = NSAttributedString(
            string: titleOfSelectedItem ?? "",
            attributes: [
                .font: font ?? NSFont.systemFont(ofSize: NSFont.systemFontSize),
                .foregroundColor: textColor,
                .paragraphStyle: paragraphStyle
            ]
        )
        let titleHeight = min(title.size().height, titleRect.height)
        let centeredTitleRect = NSRect(
            x: titleRect.minX,
            y: bounds.midY - titleHeight / 2,
            width: titleRect.width,
            height: titleHeight
        )
        title.draw(
            with: centeredTitleRect,
            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine]
        )
    }
}
