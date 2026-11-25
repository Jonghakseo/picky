// app-control layers: the staged windows Picky operates (a Safari sign-up form, a Notes window, a
// Chrome admin page) and the production device-control surfaces drawn over them: the operated-window
// border and tag, the target ring, the activity chip, the confirm question, and the Hub settings card.
// `AcRingRipple` and `AcSettingsGroupHeader` are staged copies; see their notes.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    static func renderAppControlLayers(hub: StageHubFixture) throws {
        // Staged windows, light appearance like the apps they stand for.
        let windowSize = { (window: CGRect) in CGSize(width: window.width + AC.windowPad * 2, height: window.height + AC.windowPad * 2) }
        for filled in 0...4 {
            try StageLayers.renderFixture("ac-safari-\(filled)", size: windowSize(AC.safari)) { AcSafariWindow(filled: filled) }
        }
        try StageLayers.renderFixture("ac-safari-done", size: windowSize(AC.safari)) { AcSafariWindow(filled: 4, submitted: true) }
        try StageLayers.renderFixture("ac-safari-2-focus", size: windowSize(AC.safari)) { AcSafariWindow(filled: 2, focused: 2) }
        try StageLayers.renderFixture("ac-notes", size: windowSize(AC.notes)) { AcNotesWindow() }
        for (index, state) in [(1, (filtered: false, tabs: 1)), (2, (filtered: true, tabs: 1)), (3, (filtered: true, tabs: 2))] {
            try StageLayers.renderFixture("ac-chrome-\(index)", size: windowSize(AC.chrome)) {
                AcChromeWindow(lastMonth: state.filtered, tabCount: state.tabs)
            }
        }
        try StageLayers.renderFixture("ac-menubar-notes", size: CGSize(width: DesktopState.size.width, height: 26)) {
            StageMenuBar(app: tr("메모", "Notes"), menus: [tr("파일", "File"), tr("편집", "Edit"), tr("포맷", "Format"), tr("보기", "View"), tr("윈도우", "Window"), tr("도움말", "Help")])
        }
        try StageLayers.renderFixture("ac-menubar-chrome", size: CGSize(width: DesktopState.size.width, height: 26)) {
            StageMenuBar(app: "Chrome", menus: [tr("파일", "File"), tr("편집", "Edit"), tr("보기", "View"), tr("방문 기록", "History"), tr("북마크", "Bookmarks"), tr("프로필", "Profiles"), tr("탭", "Tab"), tr("윈도우", "Window"), tr("도움말", "Help")])
        }

        // The operated-window mark, from the production layout policy and view.
        let picky = PickyDeviceControlOperator(kind: .mainAgent, name: "Picky")
        for (name, window) in [("ac-indicator-safari", AC.safari), ("ac-indicator-chrome", AC.chrome)] {
            let layout = AC.indicatorLayout(window)
            let model = PickyDeviceControlWindowIndicatorModel(operatorInfo: picky)
            model.layout = layout
            model.isVisible = true
            try StageLayers.render(name, size: layout.panelFrame.size) { PickyDeviceControlWindowIndicatorView(model: model) }
        }

        // Target rings and their success ripple, one size per kind of element.
        for (kind, element) in [("field", AC.name), ("radio", AC.onsite), ("submit", AC.submit)] {
            let size = AC.ringLayerFrame(element).size
            try StageLayers.render("ac-ring-\(kind)", size: size) { PickyDeviceControlRingView(model: PickyDeviceControlRingModel()) }
            for step in 1...AC.rippleFrames {
                try StageLayers.render("ac-ripple-\(kind)-\(step)", size: size) {
                    AcRingRipple(progress: CGFloat(step) / CGFloat(AC.rippleFrames))
                }
            }
        }

        // Activity chips: a run of six steps in Safari (the chip no longer counts steps), then a Chrome front tab and background tab.
        func chip(_ name: String, _ activity: PickyDeviceControlActivity) throws {
            try StageLayers.render(name, pad: 16) {
                PickyMainActivityChipStackView(presentation: PickyMainActivityChipPresentation(models: [activity.chipModel], isQuestionPending: false))
            }
        }
        for step in 1...AC.runSteps {
            try chip("ac-chip-\(step)", PickyDeviceControlActivity(appName: "Safari"))
        }
        try chip("ac-chip-chrome", PickyDeviceControlActivity(appName: "Google Chrome"))
        try chip("ac-chip-chrome-bg", PickyDeviceControlActivity(
            appName: "Google Chrome", label: L10n.t("deviceControl.activity.operatingOtherTab", "Google Chrome")))

        // The corner card for Chrome's "Allow remote debugging?" dialog: the default 5-second countdown before Picky presses
        // Allow, then what happened (`PickyChromeAutoAllowController`).
        func autoAllow(_ name: String, _ phase: PickyChromeAutoAllowPresentation.Phase) throws {
            try StageLayers.render(name) {
                PickyHUDChromeAutoAllowPanelRoot(presentation: PickyChromeAutoAllowPresentation(phase: phase), onAction: { _ in })
                    .frame(width: PickyHUDChromeAutoAllowPanelPolicy.panelWidth)
            }
        }
        for remaining in 1...AC.autoAllowSeconds {
            try autoAllow("ac-autoallow-\(remaining)", .countdown(remaining: remaining, total: AC.autoAllowSeconds))
        }
        try autoAllow("ac-autoallow-allowed", .allowed)

        for (n, prefix) in StageLayerSet.prefixes(of: AC.voice, words: false).enumerated() {
            try StageLayers.render("ac-voice-\(n + 1)", pad: 24) { StageVoicePromptBubble(text: prefix) }
        }

        // The confirm step's question, built by the production presenter, before and after picking Continue.
        for (name, picked) in [("ac-question", false), ("ac-question-go", true)] {
            let request = PickyDeviceControlApprovalPresenter.request(
                for: PickyDeviceControlApprovalRequest(kind: .confirm(label: AC.confirmLabel)), id: "ac-confirm")
            let model = PickyMainQuestionPanelViewModel()
            model.configure(request: request)
            if picked, let question = request.questions?.first {
                model.formState.selectRadio(question: question, index: 0, value: PickyDeviceControlApprovalPresenter.allowValue)
            }
            try AC.renderSettled(name, size: AC.questionLayerSize) { PickyMainQuestionPanelView(viewModel: model) }
        }

        // Hub → Settings → Advanced and diagnostics, with one app on the block list.
        let settings = hub.dependencies.settingsViewModel
        let saved = settings.settings
        settings.settings.deviceControlBlockedBundleIDs = [AC.blockedBundleID]
        settings.settings.disabledBuiltinTools.remove(.deviceControl)
        defer { settings.settings = saved }
        try StageLayers.renderHubWindow("ac-hub-settings", hub: hub, page: .settings) {
            PickyHubPageScroll(page: .settings) {
                PickyHubPageHeader(title: PickyHubPage.settings.titleKey, subtitle: "hub.page.settings.subtitle")
                    .padding(.top, PickyHubTheme.Layout.contentTopPadding)
                AcSettingsGroupHeader(title: "hub.settings.group.advanced.title", subtitle: "hub.settings.group.advanced.subtitle")
                PickyHubDeviceControlSettingsCard(settingsViewModel: settings)
            }
        }
    }
}

// MARK: - Geometry and copy

extension IntermediateGuides {
    /// Desktop points, top-left origin, like every stage layer.
    @MainActor
    enum AC {
        static let windowPad: CGFloat = 40
        static let safari = CGRect(x: 110, y: 100, width: 760, height: 560)
        static let safariToolbar: CGFloat = 52
        static var page: CGPoint { CGPoint(x: safari.minX, y: safari.minY + safariToolbar) }
        static let notes = CGRect(x: 930, y: 330, width: 380, height: 300)
        static let chrome = CGRect(x: 150, y: 100, width: 880, height: 560)
        /// Chrome connection auto-allow's default wait (Settings > Operate apps).
        static let autoAllowSeconds = 5
        /// Where the user's pointer rests in the Notes window.
        static let pointerRest = CGPoint(x: 1090, y: 545)

        /// The sign-up form's elements (desktop points).
        static var name: CGRect { AcSignupPage.name.offsetBy(dx: page.x, dy: page.y) }
        static var email: CGRect { AcSignupPage.email.offsetBy(dx: page.x, dy: page.y) }
        static var company: CGRect { AcSignupPage.company.offsetBy(dx: page.x, dy: page.y) }
        static var onsite: CGRect { AcSignupPage.onsite.offsetBy(dx: page.x, dy: page.y) }
        static var submit: CGRect { AcSignupPage.submit.offsetBy(dx: page.x, dy: page.y) }

        /// name, email, company, attendance, the confirm question, Submit.
        static let runSteps = 6
        static let rippleFrames = 6
        static let blockedBundleID = "com.tinyspeck.slackmacgap"

        static var voice: String { tr("메모에 적어 둔 정보로 이 신청서 채워 줘", "Fill in this sign-up form with the info in my note") }
        static var confirmLabel: String { tr("신청서 제출", "Submit the sign-up form") }

        /// The production layout for a window on the staged 1600x900 display (menu bar 26 pt, no Dock).
        static func indicatorLayout(_ window: CGRect) -> PickyDeviceControlWindowIndicatorLayout.Result {
            let size = DesktopState.size
            let display = PickyDeviceControlWindowIndicatorLayout.Display(
                frame: CGRect(origin: .zero, size: size), usable: CGRect(x: 0, y: 0, width: size.width, height: size.height - 26))
            return PickyDeviceControlWindowIndicatorLayout.layout(window: window, covering: [], displays: [display], primaryHeight: size.height)
        }

        /// Top-left of the indicator panel on the desktop.
        static func indicatorOrigin(_ window: CGRect) -> CGPoint {
            let panel = indicatorLayout(window).panelFrame
            return CGPoint(x: panel.minX, y: DesktopState.size.height - panel.maxY)
        }

        /// Center of the tag on the window's top edge (desktop points).
        static func tagCenter(_ window: CGRect) -> CGPoint {
            let layout = indicatorLayout(window)
            let origin = indicatorOrigin(window)
            guard let tag = layout.tag else { return CGPoint(x: window.midX, y: window.minY) }
            let half = PickyDeviceControlWindowIndicatorLayout.tagHeight / 2
            return CGPoint(x: origin.x + tag.centerX, y: origin.y + tag.edgeY + (tag.edge == .above ? -half : half))
        }

        /// The ring window around an element: the ring margin plus room for the ripple.
        static func ringLayerFrame(_ element: CGRect) -> CGRect {
            element.insetBy(dx: -(PickyGuideTargetGeometry.ringMargin + PickyDeviceControlRingView.rippleMargin),
                            dy: -(PickyGuideTargetGeometry.ringMargin + PickyDeviceControlRingView.rippleMargin))
        }

        /// Where the mascot lands: `PickyGuideTargetGeometry.buddyAnchor`, flipped to top-left coordinates.
        static func anchor(_ element: CGRect) -> CGPoint {
            let ring = PickyGuideTargetGeometry.ringRect(for: element)
            return CGPoint(x: ring.maxX + 12, y: ring.maxY + 12)
        }

        static let questionLayerSize = CGSize(width: PickyMainQuestionPanelLayout.panelWidth, height: 330)

        /// Renders a view that measures itself after it appears (the question panel sizes its form from a
        /// height it reads on appear): lay out, let SwiftUI apply the measured state, then capture.
        static func renderSettled<V: View>(_ name: String, size: CGSize, @ViewBuilder _ content: () -> V) throws {
            let body = content()
                .environment(\.pickyAppFontScale, 1)
                .environment(\.locale, StageLang.locale)
                .environment(\.colorScheme, .dark)
                .transaction { $0.animation = nil; $0.disablesAnimations = true }
                .frame(width: size.width, height: size.height, alignment: .topLeading)
            let host = NSHostingView(rootView: body)
            host.appearance = NSAppearance(named: .darkAqua)
            host.frame = CGRect(origin: .zero, size: size)
            for _ in 0..<3 {
                host.layoutSubtreeIfNeeded()
                RunLoop.main.run(until: Date().addingTimeInterval(0.05))
            }
            host.layoutSubtreeIfNeeded()
            // Same capture as `PickyRenderGalleryRasterizer`, but from the host that has settled.
            func sharpen(_ layer: CALayer?) {
                guard let layer else { return }
                if layer.contents == nil {
                    layer.contentsScale = StageLayers.scale
                    layer.rasterizationScale = StageLayers.scale
                    layer.setNeedsDisplay()
                }
                layer.sublayers?.forEach(sharpen)
            }
            sharpen(host.layer)
            guard let bitmap = NSBitmapImageRep(
                bitmapDataPlanes: nil, pixelsWide: Int(size.width * StageLayers.scale), pixelsHigh: Int(size.height * StageLayers.scale),
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .calibratedRGB,
                bytesPerRow: 0, bitsPerPixel: 0) else { throw StageError.bitmap(name) }
            bitmap.size = size
            host.cacheDisplay(in: host.bounds, to: bitmap)
            guard let png = bitmap.representation(using: .png, properties: [:]) else { throw StageError.bitmap(name) }
            try png.write(to: StageLayers.directory.appendingPathComponent("\(name).png"), options: .atomic)
            StageLayers.images[name] = nil
        }
    }
}

// MARK: - Staged copies of private views

/// `PickyDeviceControlRingView`'s success ripple. The production view advances it with a SwiftUI
/// animation on private state, which an offscreen render cannot step through, so this draws the same
/// shape (same corner radius, line width, color, 0.6 starting opacity, and 16 pt reach) at a given progress.
struct AcRingRipple: View {
    let progress: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: PickyGuideTargetGeometry.ringCornerRadius, style: .continuous)
            .strokeBorder(DS.Colors.overlayCursorBlue.opacity(0.6 * (1 - progress)), lineWidth: PickyGuideTargetGeometry.ringLineWidth)
            .padding(PickyDeviceControlRingView.rippleMargin - 16 * progress)
    }
}

/// `PickyHubSettingsPage`'s group heading is private; this copies its type tokens for the one group shown.
struct AcSettingsGroupHeader: View {
    let title: PickyL10nKey
    let subtitle: PickyL10nKey

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(l10n: title)
                .pickyFont(size: PickyHubTheme.Typography.greetingTitle, weight: .semibold)
                .tracking(-0.5)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Text(l10n: subtitle)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, PickyHubTheme.Layout.sectionSpacing)
        .padding(.bottom, PickyHubTheme.Spacing.field)
    }
}

// MARK: - Staged apps (outside Picky)

private enum AcInk {
    static let text = Color(red: 0.11, green: 0.12, blue: 0.14)
    static let secondary = Color(red: 0.42, green: 0.44, blue: 0.48)
    static let line = Color.black.opacity(0.12)
    static let accent = Color(red: 0.18, green: 0.42, blue: 0.95)
    static let green = Color(red: 0.13, green: 0.62, blue: 0.36)
}

/// A light macOS window frame with a shadow, padded for it.
private struct AcWindowFrame<Content: View>: View {
    let size: CGSize
    @ViewBuilder var content: () -> Content

    var body: some View {
        content()
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.black.opacity(0.18), lineWidth: 0.5))
            // One shadow for the window, not one per field and card inside it.
            .compositingGroup()
            .shadow(color: .black.opacity(0.35), radius: 28, x: 0, y: 14)
            .padding(IntermediateGuides.AC.windowPad)
            .environment(\.colorScheme, .light)
    }
}

private struct AcSafariWindow: View {
    let filled: Int
    var submitted = false
    var focused: Int? = nil

    var body: some View {
        AcWindowFrame(size: IntermediateGuides.AC.safari.size) {
            VStack(spacing: 0) {
                ZStack {
                    Color(red: 0.95, green: 0.95, blue: 0.96)
                    HStack(spacing: 16) {
                        TrafficLights()
                        Text(Image(systemName: "sidebar.left")).font(.system(size: 15)).foregroundStyle(Color.black.opacity(0.5))
                        Text(Image(systemName: "chevron.left")).font(.system(size: 15, weight: .medium)).foregroundStyle(Color.black.opacity(0.5))
                        Text(Image(systemName: "chevron.right")).font(.system(size: 15, weight: .medium)).foregroundStyle(Color.black.opacity(0.25))
                        Spacer()
                    }
                    .padding(.horizontal, 18)
                    HStack(spacing: 6) {
                        Text(Image(systemName: "lock.fill")).font(.system(size: 11))
                        Text("events.acme.co.kr/seminar").font(.system(size: 13))
                    }
                    .foregroundStyle(Color.black.opacity(0.7))
                    .frame(width: 360, height: 30)
                    .background(RoundedRectangle(cornerRadius: 8).fill(Color.black.opacity(0.06)))
                }
                .frame(height: IntermediateGuides.AC.safariToolbar)
                .overlay(alignment: .bottom) { Rectangle().fill(Color.black.opacity(0.1)).frame(height: 1) }
                AcSignupPage(filled: filled, submitted: submitted, focused: focused)
            }
        }
    }
}

/// The page Picky fills in. Element frames are fixed so the guide knows where the rings go.
struct AcSignupPage: View {
    static let size = CGSize(width: 760, height: 508)
    static let name = CGRect(x: 48, y: 166, width: 380, height: 36)
    static let email = CGRect(x: 48, y: 236, width: 380, height: 36)
    static let company = CGRect(x: 48, y: 306, width: 380, height: 36)
    static let onsite = CGRect(x: 48, y: 376, width: 124, height: 34)
    static let online = CGRect(x: 182, y: 376, width: 132, height: 34)
    static let submit = CGRect(x: 48, y: 434, width: 132, height: 40)

    var filled: Int
    var submitted = false
    var focused: Int? = nil

    static var values: [String] { [tr("김하늘", "Sky Kim"), tr("haneul@acme.co.kr", "sky@acme.com"), tr("에이크미", "Acme")] }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.white
            VStack(alignment: .leading, spacing: 8) {
                Text(tr("세미나 신청", "Seminar sign-up")).font(.system(size: 12, weight: .semibold)).foregroundStyle(AcInk.accent)
                Text(tr("AI로 반복 업무 줄이기", "Cut repetitive work with AI")).font(.system(size: 26, weight: .bold)).foregroundStyle(AcInk.text)
                Text(tr("11월 14일 (금) 오후 2시 · 강남 세미나실", "Fri, Nov 14, 2 PM · Gangnam seminar room"))
                    .font(.system(size: 13)).foregroundStyle(AcInk.secondary)
            }
            .offset(x: 48, y: 30)
            Rectangle().fill(AcInk.line).frame(width: 664, height: 1).offset(x: 48, y: 132)
            if submitted { confirmation } else { form }
            info.offset(x: 470, y: 166)
        }
        .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
    }

    @ViewBuilder private var form: some View {
        field(tr("이름", "Name"), Self.name, index: 0, placeholder: tr("이름을 입력하세요", "Your name"))
        field(tr("이메일", "Email"), Self.email, index: 1, placeholder: "name@company.com")
        field(tr("회사", "Company"), Self.company, index: 2, placeholder: tr("회사 이름", "Company name"))
        label(tr("참석 방법", "How you'll attend"), above: Self.onsite)
        choice(tr("현장 참석", "In person"), Self.onsite, selected: filled >= 4)
        choice(tr("온라인 참석", "Online"), Self.online, selected: false)
        Text(tr("신청하기", "Sign up"))
            .font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.white)
            .frame(width: Self.submit.width, height: Self.submit.height)
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(AcInk.accent))
            .offset(x: Self.submit.minX, y: Self.submit.minY)
    }

    private var confirmation: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(Image(systemName: "checkmark.circle.fill")).font(.system(size: 30)).foregroundStyle(AcInk.green)
            Text(tr("신청이 접수됐어요", "You're signed up")).font(.system(size: 20, weight: .bold)).foregroundStyle(AcInk.text)
            Text(tr("haneul@acme.co.kr로 확인 메일을 보냈어요.", "We sent a confirmation to sky@acme.com."))
                .font(.system(size: 14)).foregroundStyle(AcInk.secondary)
        }
        .padding(24)
        .frame(width: 380, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(AcInk.green.opacity(0.08)))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(AcInk.green.opacity(0.35), lineWidth: 1))
        .offset(x: 48, y: 166)
    }

    private var info: some View {
        VStack(alignment: .leading, spacing: 14) {
            row("calendar", tr("11월 14일 (금) 오후 2시~4시", "Fri, Nov 14, 2-4 PM"))
            row("mappin.and.ellipse", tr("강남 세미나실 3층", "Gangnam seminar room, 3F"))
            row("person.2", tr("정원 40명 · 선착순", "40 seats, first come"))
            row("gift", tr("참가비 무료", "Free to attend"))
        }
        .padding(20)
        .frame(width: 242, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(red: 0.96, green: 0.97, blue: 0.99)))
    }

    private func row(_ symbol: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(Image(systemName: symbol)).font(.system(size: 13)).foregroundStyle(AcInk.accent).frame(width: 16)
            Text(text).font(.system(size: 13)).foregroundStyle(AcInk.text)
        }
    }

    private func label(_ text: String, above rect: CGRect) -> some View {
        Text(text).font(.system(size: 13, weight: .medium)).foregroundStyle(AcInk.secondary)
            .offset(x: rect.minX, y: rect.minY - 22)
    }

    @ViewBuilder private func field(_ title: String, _ rect: CGRect, index: Int, placeholder: String) -> some View {
        label(title, above: rect)
        let value = index < filled ? Self.values[index] : nil
        let isFocused = focused == index
        HStack(spacing: 0) {
            Text(value ?? placeholder).font(.system(size: 14)).foregroundStyle(value == nil ? AcInk.secondary.opacity(0.7) : AcInk.text)
            if isFocused { Rectangle().fill(AcInk.text).frame(width: 1.5, height: 18).padding(.leading, value == nil ? 0 : 1) }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .frame(width: rect.width, height: rect.height)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .stroke(isFocused ? AcInk.accent : Color.black.opacity(0.18), lineWidth: isFocused ? 2 : 1))
        .offset(x: rect.minX, y: rect.minY)
    }

    private func choice(_ title: String, _ rect: CGRect, selected: Bool) -> some View {
        HStack(spacing: 8) {
            ZStack {
                Circle().stroke(selected ? AcInk.accent : Color.black.opacity(0.3), lineWidth: 1.5).frame(width: 15, height: 15)
                if selected { Circle().fill(AcInk.accent).frame(width: 8, height: 8) }
            }
            Text(title).font(.system(size: 14)).foregroundStyle(AcInk.text)
        }
        .frame(width: rect.width, height: rect.height)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(selected ? AcInk.accent.opacity(0.08) : Color.white))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(selected ? AcInk.accent : Color.black.opacity(0.18), lineWidth: 1))
        .offset(x: rect.minX, y: rect.minY)
    }
}

private struct AcNotesWindow: View {
    var body: some View {
        AcWindowFrame(size: IntermediateGuides.AC.notes.size) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 14) {
                    TrafficLights()
                    Spacer()
                    Text(Image(systemName: "square.and.pencil")).font(.system(size: 14)).foregroundStyle(Color.black.opacity(0.5))
                }
                .padding(.horizontal, 16)
                .frame(height: 44)
                .background(Color(red: 0.97, green: 0.97, blue: 0.97))
                .overlay(alignment: .bottom) { Rectangle().fill(Color.black.opacity(0.08)).frame(height: 1) }
                VStack(alignment: .leading, spacing: 9) {
                    Text(tr("세미나 신청 정보", "Seminar sign-up")).font(.system(size: 18, weight: .bold)).foregroundStyle(AcInk.text)
                        .padding(.bottom, 4)
                    ForEach(lines, id: \.self) { Text($0).font(.system(size: 14)).foregroundStyle(AcInk.text) }
                }
                .padding(.horizontal, 22).padding(.top, 18)
                Spacer(minLength: 0)
            }
            .background(Color.white)
        }
    }

    private var lines: [String] {
        let values = AcSignupPage.values
        return [tr("이름: ", "Name: ") + values[0], tr("이메일: ", "Email: ") + values[1], tr("회사: ", "Company: ") + values[2],
                tr("참석: 현장", "Attending: In person")]
    }
}

private struct AcChromeWindow: View {
    let lastMonth: Bool
    let tabCount: Int

    var body: some View {
        AcWindowFrame(size: IntermediateGuides.AC.chrome.size) {
            VStack(spacing: 0) {
                HStack(alignment: .bottom, spacing: 2) {
                    TrafficLights().padding(.leading, 16).padding(.trailing, 14).padding(.bottom, 13)
                    tab(tr("주문 관리 · Acme 스토어", "Orders · Acme Store"), active: true)
                    if tabCount > 1 { tab(tr("배송 조회 · Acme 스토어", "Shipping · Acme Store"), active: false) }
                    Text(Image(systemName: "plus")).font(.system(size: 13)).foregroundStyle(Color.black.opacity(0.55))
                        .padding(.leading, 10).padding(.bottom, 11)
                    Spacer()
                }
                .frame(height: 42)
                .background(Color(red: 0.87, green: 0.88, blue: 0.90))
                HStack(spacing: 16) {
                    Text(Image(systemName: "arrow.left")).foregroundStyle(Color.black.opacity(0.55))
                    Text(Image(systemName: "arrow.right")).foregroundStyle(Color.black.opacity(0.25))
                    Text(Image(systemName: "arrow.clockwise")).foregroundStyle(Color.black.opacity(0.55))
                    HStack(spacing: 8) {
                        Text(Image(systemName: "lock")).font(.system(size: 11))
                        Text("admin.acme-store.co.kr/orders").font(.system(size: 13))
                        Spacer()
                    }
                    .foregroundStyle(Color.black.opacity(0.7))
                    .padding(.horizontal, 14)
                    .frame(height: 30)
                    .background(Capsule().fill(Color(red: 0.94, green: 0.95, blue: 0.96)))
                }
                .font(.system(size: 14, weight: .medium))
                .padding(.horizontal, 16)
                .frame(height: 44)
                .background(Color.white)
                .overlay(alignment: .bottom) { Rectangle().fill(Color.black.opacity(0.1)).frame(height: 1) }
                page
            }
            .background(Color.white)
        }
    }

    private func tab(_ title: String, active: Bool) -> some View {
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 3).fill(AcInk.accent).frame(width: 14, height: 14)
            Text(title).font(.system(size: 12)).foregroundStyle(Color.black.opacity(active ? 0.85 : 0.6)).lineLimit(1)
            Spacer(minLength: 4)
            Text(Image(systemName: "xmark")).font(.system(size: 9, weight: .semibold)).foregroundStyle(Color.black.opacity(0.45))
        }
        .padding(.horizontal, 12)
        .frame(width: 210, height: 34)
        .background(UnevenRoundedRectangle(topLeadingRadius: 10, topTrailingRadius: 10, style: .continuous)
            .fill(active ? Color.white : Color.clear))
    }

    private var page: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(tr("주문 관리", "Orders")).font(.system(size: 22, weight: .bold)).foregroundStyle(AcInk.text)
            HStack(spacing: 8) {
                pill(tr("이번 달", "This month"), selected: !lastMonth)
                pill(tr("지난달", "Last month"), selected: lastMonth)
                pill(tr("직접 선택", "Custom"), selected: false)
            }
            VStack(spacing: 0) {
                tableRow([tr("주문 번호", "Order"), tr("고객", "Customer"), tr("금액", "Amount"), tr("상태", "Status")], header: true)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in tableRow(row, header: false) }
            }
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(AcInk.line, lineWidth: 1))
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var rows: [[String]] {
        lastMonth
            ? [["A-2981", tr("박지은", "J. Park"), "₩128,000", tr("배송 완료", "Delivered")],
               ["A-2977", tr("이도윤", "D. Lee"), "₩54,500", tr("배송 완료", "Delivered")],
               ["A-2970", tr("최서준", "S. Choi"), "₩212,000", tr("반품 요청", "Return requested")],
               ["A-2964", tr("정하린", "H. Jung"), "₩39,900", tr("배송 완료", "Delivered")]]
            : [["A-3102", tr("한유진", "Y. Han"), "₩86,000", tr("배송 중", "Shipping")],
               ["A-3098", tr("오민재", "M. Oh"), "₩145,000", tr("결제 완료", "Paid")],
               ["A-3091", tr("윤서아", "S. Yoon"), "₩23,500", tr("배송 중", "Shipping")],
               ["A-3087", tr("강태오", "T. Kang"), "₩67,000", tr("배송 완료", "Delivered")]]
    }

    private func pill(_ title: String, selected: Bool) -> some View {
        Text(title).font(.system(size: 13, weight: .medium))
            .foregroundStyle(selected ? Color.white : AcInk.text)
            .padding(.horizontal, 14).frame(height: 30)
            .background(Capsule().fill(selected ? AcInk.accent : Color.black.opacity(0.05)))
    }

    private func tableRow(_ cells: [String], header: Bool) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(cells.enumerated()), id: \.offset) { index, cell in
                Text(cell).font(.system(size: 13, weight: header ? .semibold : .regular))
                    .foregroundStyle(header ? AcInk.secondary : AcInk.text)
                    .frame(width: [150, 200, 170, 240][index], alignment: .leading)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 18)
        .frame(height: 44)
        .background(header ? Color(red: 0.97, green: 0.97, blue: 0.98) : Color.white)
        .overlay(alignment: .bottom) { Rectangle().fill(AcInk.line).frame(height: header ? 1 : 0.5) }
    }
}
