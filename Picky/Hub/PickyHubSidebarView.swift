//
//  PickyHubSidebarView.swift
//  Picky
//
//  Fixed 190pt navigation rail: wordmark, the page links, and the
//  app-level controls (quit/restart, Dock visibility, feedback, appearance)
//  that the menu bar context menu also exposes.
//

import AppKit
import Combine
import SwiftUI

struct PickyHubSidebarView: View {
    @ObservedObject var navigator: PickyHubNavigator
    @ObservedObject var inbox: PickyInboxStore
    /// For the meetings page badge: finished notes the user has not opened.
    @ObservedObject var meetings: PickyMeetingStore
    /// For the remote access row's lock mark: a device or the Telegram owner locked the phone and web channel.
    @ObservedObject var remoteLock: PickyRemoteLockState
    let restartRequirement: PickyRestartRequirement
    let backgroundHost: PickyBackgroundHostController
    let dockDisplayIDProvider: () -> CGDirectDisplayID?
    @FocusState.Binding var focusedControl: String?
    let onFeedbackTapped: () -> Void
    @State private var scrollerStyle = NSScroller.preferredScrollerStyle

    static let horizontalPadding: CGFloat = 16

    /// Space between the nav rows and the scroll view's trailing edge, so the rows keep the width
    /// of the logo and footer whichever scroll bar the Mac uses. A legacy scroll bar (a mouse, or
    /// "Show scroll bars: Always") takes its own width from the content; an overlay one takes none.
    static func navRowsTrailingInset(scrollerStyle: NSScroller.Style) -> CGFloat {
        guard scrollerStyle == .legacy else { return horizontalPadding }
        return max(0, horizontalPadding - NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Native traffic lights occupy the top-left corner of the
            // full-size content view; keep the wordmark clear of them. The wordmark is the only way to the dashboard
            // (the sidebar row was removed on purpose), so it takes the nav rows' selected background while the
            // dashboard is open.
            let isHomeSelected = navigator.selectedPage == .dashboard
            Button { navigator.select(.dashboard) } label: {
                // Picky's own wordmark keeps its colors; a theme's template image is tinted with the brand color.
                PickyThemeGlyph(slot: .hub, tint: PickyHubTheme.Colors.brand)
                    .frame(width: 128)
                    .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                    .padding(.horizontal, DS.Spacing.space1)
                    .background(
                        RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous)
                            .fill(isHomeSelected ? PickyHubTheme.Colors.navHighlight : Color.clear)
                    )
                    .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous))
            }
            .buttonStyle(.plain)
            .focused($focusedControl, equals: "home")
            .pickyHubFocusRing(isFocused: focusedControl == "home", cornerRadius: PickyHubTheme.Radius.nav)
            .padding(.top, 52)
            .help(L10n.t("hub.brand.help"))
            .accessibilityLabel(Text("hub.brand.accessibilityLabel"))
            .accessibilityAddTraits(isHomeSelected ? [.isSelected] : [])

            ScrollView(.vertical) {
                // Thirteen rows fit above the footer at the default window height; in a shorter window the list scrolls.
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(PickyHubPage.sidebarPages) { page in
                        PickyHubNavRow(page: page, isSelected: navigator.selectedPage == page, badge: badge(for: page)) {
                            navigator.select(page)
                        }
                    }
                }
                .padding(.trailing, Self.navRowsTrailingInset(scrollerStyle: scrollerStyle))
            }
            // The scroll view reaches the sidebar's edge so an always-visible scroll bar sits in the
            // sidebar's padding. Inside the padding it took 15pt from every row, and the selected
            // (semibold) "Conversation" was cut to "Conversati...".
            .padding(.trailing, -Self.horizontalPadding)
            .onReceive(NotificationCenter.default.publisher(for: NSScroller.preferredScrollerStyleDidChangeNotification)) { _ in
                scrollerStyle = NSScroller.preferredScrollerStyle
            }
            .padding(.top, PickyHubTheme.Spacing.group)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text("hub.nav.accessibilityLabel"))

            Spacer(minLength: 16)

            PickyHubSidebarFooter(
                restartRequirement: restartRequirement,
                backgroundHost: backgroundHost,
                dockDisplayIDProvider: dockDisplayIDProvider,
                focusedControl: $focusedControl,
                onFeedbackTapped: onFeedbackTapped
            )
        }
        .padding(.horizontal, Self.horizontalPadding)
        .padding(.bottom, 18)
        .frame(width: PickyHubTheme.Layout.sidebarWidth, alignment: .topLeading)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(PickyHubTheme.Colors.sidebarBackground)
        .overlay(alignment: .trailing) {
            Rectangle()
                .fill(PickyHubTheme.Colors.borderSoft)
                .frame(width: 1)
        }
    }

    /// New mail on the inbox, unread notes on the meetings page.
    private func badge(for page: PickyHubPage) -> PickyHubNavBadge {
        switch page {
        case .inbox: PickyHubNavBadge(count: inbox.newCount, accessibilityKey: "hub.inbox.newCount")
        case .meetings: PickyHubNavBadge(count: meetings.unreadNotesCount, accessibilityKey: "hub.meetings.unreadNotesCount")
        case .remote: PickyHubNavBadge(locked: remoteLock.isLocked)
        default: PickyHubNavBadge()
        }
    }
}

/// A count of new things waiting on a page, with the plural key that reads it out.
private struct PickyHubNavBadge {
    var count = 0
    var accessibilityKey = ""
    /// Remote access is locked: a lock mark instead of a count, read out as "Locked".
    var locked = false
}

private struct PickyHubNavRow: View {
    let page: PickyHubPage
    let isSelected: Bool
    /// New items waiting on this page; a count of 0 shows no badge.
    var badge = PickyHubNavBadge()
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: page.systemImage)
                    .pickyFont(size: 14, weight: .medium)
                    .frame(width: 18, height: 18)
                Text(l10n: page.titleKey)
                    .pickyFont(size: PickyHubTheme.Typography.nav, weight: isSelected ? .semibold : .regular)
                    .lineLimit(1)
                    // No minimumScaleFactor: rows must share one size. Labels are kept short
                    // enough to fit; a longer translation truncates and keeps the tooltip.
                    .truncationMode(.tail)
                    .help(page.title)
                Spacer(minLength: 0)
                if badge.locked {
                    Image(systemName: "lock.fill")
                        .pickyFont(size: 11, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.warning)
                        .accessibilityHidden(true)
                } else if badge.count > 0 {
                    Text(verbatim: "\(badge.count)")
                        .pickyFont(size: 11, weight: .semibold)
                        .monospacedDigit()
                        .foregroundColor(PickyHubTheme.Colors.textOnAction)
                        .padding(.horizontal, 6)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(Capsule().fill(PickyHubTheme.Colors.action))
                        .accessibilityHidden(true)
                }
            }
            .foregroundColor(isSelected ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .padding(.vertical, DS.Spacing.space1)
            .frame(minHeight: PickyHubTheme.Layout.navRowMinHeight)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous)
                    .fill(isSelected || isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous))
        }
        .buttonStyle(.plain)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.nav)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityLabel(Text(verbatim: badge.locked
            ? "\(page.title), \(L10n.t("settings.remote.lock.navBadge"))"
            : badge.count > 0 ? "\(page.title), \(L10n.t(badge.accessibilityKey, badge.count))" : page.title))
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }
}

/// Bottom-left controls. Mirrors the status item context menu so both entry
/// points expose the same actions.
struct PickyHubSidebarFooter: View {
    let restartRequirement: PickyRestartRequirement
    @ObservedObject var backgroundHost: PickyBackgroundHostController
    let dockDisplayIDProvider: () -> CGDirectDisplayID?
    @FocusState.Binding var focusedControl: String?
    let onFeedbackTapped: () -> Void
    @EnvironmentObject private var visibilityStore: PickyHUDVisibilityStore
    @EnvironmentObject private var appearanceStore: PickyAppearanceStore
    @EnvironmentObject private var updaterController: PickyUpdaterController
    @State private var isQuitConfirmationPresented = false
    @State private var isDockPickerPresented = false
    @State private var screens = PickyHubDockControl.connectedScreens()

    private var requiresRestart: Bool { restartRequirement.isRequired }
    private var quitCommands: PickyQuitCommands { PickyQuitCommands(backgroundHost: backgroundHost) }
    private var quitItems: [PickyQuitMenuItem] { quitCommands.items(requiresRestart: requiresRestart) }

    private var dockDisplayID: CGDirectDisplayID? {
        let cursorDisplayID = (NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main)?.pickyDisplayID
        return PickyHUDDockVisibilityTarget.resolve(companionDisplayID: dockDisplayIDProvider(), cursorDisplayID: cursorDisplayID)
    }

    private var dockControl: PickyHubDockControl {
        PickyHubDockControl(
            displayIDs: screens.compactMap(\.pickyDisplayID),
            targetDisplayID: dockDisplayID,
            visibilityStore: visibilityStore
        )
    }

    private var dockPresentation: CompanionPanelDockActionPresentation { dockControl.presentation }

    private var dockPicker: some View {
        PickyHubDockPickerView(
            displays: PickyPerf.interval("hub_dock_display_names") {
                screens.compactMap { screen in
                    screen.pickyDisplayID.map { PickyHubDockPickerView.Display(id: $0, name: screen.localizedName) }
                }
            },
            hubDisplayID: dockDisplayID,
            visibilityBinding: dockControl.visibilityBinding
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            // Same action as Settings > Check for Updates. Builds without
            // Sparkle (alpha) hide it instead of showing a dead control.
            // A check started here reports on this button too, whatever page is open.
            if updaterController.isAvailable {
                let status = PickyUpdateCheckStatus.make(state: updaterController.dashboardUpdate, lastCheckDate: nil)
                let titleKey = status?.sidebarTitleKey
                footerRow(
                    systemImage: titleKey == nil ? "arrow.down.circle" : (PickyHubUpdateCheckControl.symbol(for: status?.tone ?? .neutral) ?? "arrow.down.circle"),
                    title: LocalizedStringKey(titleKey ?? updaterController.updateButtonTitleKey),
                    foreground: titleKey == nil ? PickyHubTheme.Colors.textSecondary : PickyHubUpdateCheckControl.color(for: status?.tone ?? .neutral),
                    focusID: "checkUpdates",
                    isEnabled: updaterController.canRunUpdateButtonAction,
                    isBusy: status?.tone == .progress && titleKey != nil,
                    action: updaterController.runUpdateButtonAction
                )
            }

            footerRow(
                systemImage: dockPresentation.systemImage,
                title: LocalizedStringKey(dockPresentation.titleKey),
                foreground: PickyHubTheme.Colors.textSecondary,
                focusID: "dock"
            ) {
                PickyPerf.event("hub_dock_picker_click")
                screens = PickyPerf.interval("hub_dock_screens") { PickyHubDockControl.connectedScreens() }
                isDockPickerPresented = dockControl.activate()
            }
            .pickyInstantPopover(isPresented: $isDockPickerPresented, arrowEdge: .trailing) {
                dockPicker
                    .onAppear { PickyPerf.event("hub_dock_picker_appear") }
                    .onDisappear { PickyPerf.event("hub_dock_picker_disappear") }
            }

            footerRow(
                systemImage: "ant.fill",
                title: "footer.feedback.accessibilityLabel",
                foreground: PickyHubTheme.Colors.textSecondary,
                focusID: "feedback",
                action: onFeedbackTapped
            )

            HStack(spacing: 2) {
                footerRow(
                    systemImage: requiresRestart ? "arrow.clockwise" : "power",
                    title: LocalizedStringKey(requiresRestart ? "common.restart" : "common.quit"),
                    foreground: requiresRestart ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.danger.opacity(0.85),
                    focusID: "quit",
                    // Stopping or restarting the background Host takes a few seconds; the quit choices wait for it.
                    isEnabled: !backgroundHost.isBusy,
                    isBusy: backgroundHost.isBusy
                ) {
                    isQuitConfirmationPresented = true
                }
                Spacer(minLength: 0)
                appearanceButton(systemName: "sun.max.fill", target: .light, label: "hub.appearance.light")
                appearanceButton(systemName: "moon.fill", target: .dark, label: "hub.appearance.dark")
            }

            if let appVersionDisplay = AppBundleConfiguration.appVersionDisplay {
                Text(appVersionDisplay)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.top, DS.Spacing.space1)
                    .pickyHubSelectableText()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in
            screens = PickyHubDockControl.connectedScreens()
            if !dockControl.showsDisplayPicker { isDockPickerPresented = false }
        }
        .alert(L10n.t(requiresRestart ? "footer.restart.title" : "footer.quit.title"), isPresented: $isQuitConfirmationPresented) {
            Button(L10n.t("common.cancel"), role: .cancel) {}
            ForEach(quitItems, id: \.titleKey) { item in
                Button(L10n.t(item.titleKey), role: item == .restart ? nil : .destructive) {
                    quitCommands.perform(item)
                }
            }
        } message: {
            Text(LocalizedStringKey(quitConfirmationBodyKey))
        }
    }

    /// While the Host runs in the background, the message says what each quit leaves running.
    private var quitConfirmationBodyKey: String {
        if requiresRestart { return backgroundHost.hostRunsInBackground ? "footer.restart.backgroundBody" : "footer.restart.body" }
        return backgroundHost.hostRunsInBackground ? "footer.quit.backgroundBody" : "footer.quit.body"
    }

    private func footerRow(
        systemImage: String,
        title: LocalizedStringKey,
        foreground: Color,
        focusID: String,
        isEnabled: Bool = true,
        isBusy: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        PickyHubFooterButton(
            systemImage: systemImage,
            title: title,
            foreground: foreground,
            focusedControl: $focusedControl,
            focusID: focusID,
            isBusy: isBusy,
            action: action
        )
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.5)
    }

    private func appearanceButton(systemName: String, target: PickyAppearanceMode, label: LocalizedStringKey) -> some View {
        Button { appearanceStore.setMode(target) } label: {
            Image(systemName: systemName)
                .pickyFont(size: 10.5, weight: .semibold)
                .foregroundColor(appearanceStore.mode == target ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
                .frame(width: PickyHubTheme.Control.minimumHeight, height: PickyHubTheme.Control.minimumHeight)
                .background(
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control)
                        .fill(appearanceStore.mode == target ? PickyHubTheme.Colors.navHighlight : Color.clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .help(Text(label))
        .accessibilityLabel(Text(label))
        .accessibilityAddTraits(appearanceStore.mode == target ? [.isSelected] : [])
    }
}

private struct PickyHubFooterButton: View {
    let systemImage: String
    let title: LocalizedStringKey
    let foreground: Color
    @FocusState.Binding var focusedControl: String?
    let focusID: String
    var isBusy = false
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false

    private var isFocused: Bool { focusedControl == focusID }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Group {
                    if isBusy {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: systemImage)
                            .pickyFont(size: 11, weight: .medium)
                    }
                }
                .frame(width: 14)
                Text(title)
                    .pickyFont(size: 12, weight: .medium)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundColor(foreground)
            .padding(.horizontal, 8)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous)
                    .fill(isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous))
        }
        .buttonStyle(.plain)
        .focused($focusedControl, equals: focusID)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: DS.CornerRadius.small)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityLabel(Text(title))
    }
}
