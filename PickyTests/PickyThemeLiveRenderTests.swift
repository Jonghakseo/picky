//
//  PickyThemeLiveRenderTests.swift
//  PickyTests
//
//  Draws mounted views offscreen, changes the live theme, and reads the pixels back. This is the
//  evidence that a theme reaches the screen without a restart: the same mounted view, drawn before
//  and after, with its AppKit views still in place.
//
//  Every test changes `PickyThemeStore.shared` and restores it before it returns or suspends. The
//  suite runs on the main actor and never awaits while a theme is applied, so no other main-actor
//  test can draw with these colors. Keep it that way: no `await` and no run-loop turn between
//  `apply` and the restoring `apply(nil)`.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyThemeLiveRenderTests {
    @Test(arguments: PickyImageSlot.allCases)
    func imageSlotsRepaintInPlaceAndResetToTheirOriginalDrawing(slot: PickyImageSlot) throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let solid = root.appendingPathComponent("solid.png")
        let mask = root.appendingPathComponent("mask.png")
        try PickyThemeImageLibraryTests.writeImage(to: solid)
        try PickyThemeImageLibraryTests.writeImage(to: mask, halfMask: true)
        let store = PickyThemeStore.shared
        store.apply(nil)
        defer { store.apply(nil) }
        let size = CGSize(width: 32, height: 32)
        let mounted = PickyMountedThemeView(PickyThemeGlyph(slot: slot, tint: Color(.sRGB, red: 0, green: 0, blue: 1, opacity: 1)).frame(width: 32, height: 32).background(Color.white), size: size, dark: false)
        let original: AnyView
        if slot == .pickle {
            original = AnyView(PickleLogoGlyph().fill(Color(.sRGB, red: 0, green: 0, blue: 1, opacity: 1), style: FillStyle(eoFill: true)))
        } else if slot == .hub || slot == .hubSymbol {
            original = AnyView(Image(try #require(slot.assetName)).resizable().scaledToFit())
        } else {
            original = AnyView(Image(try #require(slot.assetName)).resizable().renderingMode(.template).foregroundStyle(Color(.sRGB, red: 0, green: 0, blue: 1, opacity: 1)).scaledToFit())
        }
        let legacy = PickyMountedThemeView(original.frame(width: 32, height: 32).background(Color.white), size: size, dark: false)
        defer { mounted.unmount(); legacy.unmount() }
        let before = mounted.draw()
        #expect(before.count(of: try #require(PickyThemeRGBA(hex: "#FFFFFF"))) < 1000, "Missing default glyph for \(slot.key)")
        #expect(before.differingPixels(from: legacy.draw()) == 0, "Default changed for \(slot.key)")
        store.apply(.init(colors: [:], images: [slot.key: .init(file: solid.path, rendering: slot == .menuBar ? .template : .original)]))
        let colored = mounted.draw()
        #expect(colored.count(of: try #require(PickyThemeRGBA(hex: slot == .menuBar ? "#0000FF" : "#FF0000"))) > 800)
        // Expression/status slots inherit their base image when they have no explicit image.
        let sourceSlot = slot.fallback ?? slot
        store.apply(.init(colors: [:], images: [sourceSlot.key: .init(file: mask.path)]))
        let tinted = mounted.draw()
        #expect(tinted.count(of: try #require(PickyThemeRGBA(hex: "#0000FF"))) > 300)
        #expect(tinted.count(of: try #require(PickyThemeRGBA(hex: "#FFFFFF"))) > 300)
        store.apply(nil)
        #expect(mounted.draw().differingPixels(from: before) == 0)
    }

    @Test func inheritedForegroundAndSilhouetteSurviveOriginalImages() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let solid = root.appendingPathComponent("solid.png")
        try PickyThemeImageLibraryTests.writeImage(to: solid)
        let store = PickyThemeStore.shared
        store.apply(nil)
        defer { store.apply(nil) }
        let blue = Color(.sRGB, red: 0, green: 0, blue: 1, opacity: 1)
        let size = CGSize(width: 32, height: 32)
        let inherited = PickyMountedThemeView(
            PickyThemeGlyph(slot: .cursorNormal).frame(width: 32, height: 32)
                .foregroundStyle(blue).background(Color.white), size: size, dark: false)
        let legacy = PickyMountedThemeView(
            Image("PickyCursorNormal").resizable().renderingMode(.template).scaledToFit()
                .frame(width: 32, height: 32).foregroundStyle(blue).background(Color.white), size: size, dark: false)
        let pulse = PickyMountedThemeView(
            PickyThemeGlyph(slot: .cursorNormal, tint: blue, silhouette: true)
                .frame(width: 32, height: 32).background(Color.white), size: size, dark: false)
        defer { inherited.unmount(); legacy.unmount(); pulse.unmount() }
        let before = inherited.draw()
        #expect(before.count(of: try #require(PickyThemeRGBA(hex: "#0000FF"))) > 20)
        #expect(before.differingPixels(from: legacy.draw()) == 0)
        store.apply(.init(colors: [:], images: ["cursor.normal": .init(file: solid.path, rendering: .original)]))
        #expect(inherited.draw().count(of: try #require(PickyThemeRGBA(hex: "#FF0000"))) > 800)
        #expect(pulse.draw().count(of: try #require(PickyThemeRGBA(hex: "#0000FF"))) > 800)
        store.apply(.init(colors: [:], images: ["cursor.normal": .init(file: solid.path)]))
        #expect(inherited.draw().count(of: try #require(PickyThemeRGBA(hex: "#0000FF"))) > 800)
        store.apply(nil)
        #expect(inherited.draw().differingPixels(from: before) == 0)
    }

    // MARK: - Every token

    /// The accessor the app's views call for each token. A row wired to the wrong token draws the
    /// wrong cell below.
    private static let accessors: [(token: PickyColorToken, color: @MainActor () -> Color)] = [
        (.background, { DS.Colors.background }), (.surface1, { DS.Colors.surface1 }), (.surface2, { DS.Colors.surface2 }),
        (.surface3, { DS.Colors.surface3 }), (.surface4, { DS.Colors.surface4 }),
        (.borderSubtle, { DS.Colors.borderSubtle }), (.borderStrong, { DS.Colors.borderStrong }),
        (.textPrimary, { DS.Colors.textPrimary }), (.textBody, { DS.Colors.textBody }),
        (.textSecondary, { DS.Colors.textSecondary }), (.textTertiary, { DS.Colors.textTertiary }),
        (.textOnAccent, { DS.Colors.textOnAccent }),
        (.accent, { DS.Colors.accent }), (.accentHover, { DS.Colors.accentHover }), (.accentText, { DS.Colors.accentText }),
        (.accentSubtle, { DS.Colors.accentSubtle }), (.dockShellScrim, { DS.Colors.dockShellScrim }),
        (.destructive, { DS.Colors.destructive }), (.destructiveText, { DS.Colors.destructiveText }),
        (.success, { DS.Colors.success }), (.successText, { DS.Colors.successText }),
        (.diffAdditionBackground, { DS.Colors.diffAdditionBackground }), (.diffDeletionBackground, { DS.Colors.diffDeletionBackground }),
        (.diffAdditionEmphasis, { DS.Colors.diffAdditionEmphasis }), (.diffDeletionEmphasis, { DS.Colors.diffDeletionEmphasis }),
        (.warning, { DS.Colors.warning }), (.warningText, { DS.Colors.warningText }),
        (.caution, { DS.Colors.caution }), (.cautionText, { DS.Colors.cautionText }),
        (.info, { DS.Colors.info }), (.codeText, { DS.Colors.codeText }), (.link, { DS.Colors.link }),
        (.notification, { DS.Colors.notification }), (.notificationText, { DS.Colors.notificationText }),
        (.floatingGradientPurple, { DS.Colors.floatingGradientPurple }),
        (.groupAccentTeal, { DS.GroupAccent.teal }), (.groupAccentAmber, { DS.GroupAccent.amber }),
        (.groupAccentBlue, { DS.GroupAccent.blue }), (.groupAccentRed, { DS.GroupAccent.red }),
        (.groupAccentPink, { DS.GroupAccent.pink }), (.groupAccentPurple, { DS.GroupAccent.purple }),
        (.groupAccentGray, { DS.GroupAccent.gray }),
        (.syntaxKeyword, { DS.Syntax.keyword }), (.syntaxString, { DS.Syntax.string }), (.syntaxComment, { DS.Syntax.comment }),
        (.syntaxConstant, { DS.Syntax.constant }), (.syntaxType, { DS.Syntax.type }), (.syntaxFunction, { DS.Syntax.function }),
        (.syntaxTag, { DS.Syntax.tag }),
        (.composerBackground, { DS.Colors.Composer.background }), (.composerBackgroundIdle, { DS.Colors.Composer.backgroundIdle }),
        (.composerBorder, { DS.Colors.Composer.border }), (.composerBorderFocused, { DS.Colors.Composer.borderFocused }),
        (.composerText, { DS.Colors.Composer.text }), (.composerPlaceholder, { DS.Colors.Composer.placeholder }),
        (.userBubbleBackground, { DS.Colors.UserBubble.background }), (.userBubbleText, { DS.Colors.UserBubble.text }),
        (.userBubbleTextStrong, { DS.Colors.UserBubble.textStrong }), (.userBubbleTextQuiet, { DS.Colors.UserBubble.textQuiet }),
        (.userBubbleLink, { DS.Colors.UserBubble.link }), (.userBubbleCode, { DS.Colors.UserBubble.code }),
        (.agentBubbleBackground, { DS.Colors.AgentBubble.background }), (.agentBubbleBorder, { DS.Colors.AgentBubble.border }),
        (.codeBlockBackground, { DS.Colors.CodeBlock.background }), (.codeBlockBorder, { DS.Colors.CodeBlock.border }),
        (.codeBlockText, { DS.Colors.CodeBlock.text }), (.codeBlockFooter, { DS.Colors.CodeBlock.footer }),
        (.dockRowHover, { DS.Colors.DockRow.hover }), (.dockRowSelected, { DS.Colors.DockRow.selected }),
        (.dockRowDragging, { DS.Colors.DockRow.dragging }), (.cardBackground, { DS.Colors.Card.background }),
        (.statusRunning, { DS.Colors.PickleStatus.running }), (.statusWaiting, { DS.Colors.PickleStatus.waiting }),
        (.statusBlocked, { DS.Colors.PickleStatus.blocked }), (.statusCompleted, { DS.Colors.PickleStatus.completed }),
        (.statusFailed, { DS.Colors.PickleStatus.failed }),
        (.hubAction, { PickyHubTheme.Colors.action }), (.hubActionHover, { PickyHubTheme.Colors.actionHover }),
        (.hubActionTint, { PickyHubTheme.Colors.actionTint }), (.hubBrand, { PickyHubTheme.Colors.brand }),
        (.hubCanvas, { PickyHubTheme.Colors.canvas }), (.hubSurface, { PickyHubTheme.Colors.surface }),
        (.hubNavHighlight, { PickyHubTheme.Colors.navHighlight }), (.hubModal, { PickyHubTheme.Colors.modal }),
        (.hubModalBackdrop, { PickyHubTheme.Colors.modalBackdrop }),
        (.hubBorder, { PickyHubTheme.Colors.border }), (.hubBorderSoft, { PickyHubTheme.Colors.borderSoft }),
        (.hubTextPrimary, { PickyHubTheme.Colors.textPrimary }), (.hubTextBody, { PickyHubTheme.Colors.textBody }),
        (.hubTextSecondary, { PickyHubTheme.Colors.textSecondary }),
        (.hubTextTertiary, { PickyHubTheme.Colors.textTertiary }), (.hubMuted, { PickyHubTheme.Colors.muted }),
        (.hubTextOnAction, { PickyHubTheme.Colors.textOnAction }),
        (.hubSuccess, { PickyHubTheme.Colors.success }), (.hubSuccessBackground, { PickyHubTheme.Colors.successBackground }),
        (.hubDanger, { PickyHubTheme.Colors.danger }), (.hubDangerTint, { PickyHubTheme.Colors.dangerTint }),
        (.hubWarning, { PickyHubTheme.Colors.warning }), (.hubCodeText, { PickyHubTheme.Colors.codeText }),
        (.hubBadgeText, { PickyHubTheme.Colors.badgeText }),
        (.hubSidebarBackground, { PickyHubTheme.Colors.sidebarBackground }), (.hubCardBackground, { PickyHubTheme.Colors.cardBackground }),
        (.hubLink, { PickyHubTheme.Colors.link }), (.hubButtonBackground, { PickyHubTheme.Colors.buttonBackground }),
        (.hubBarTrack, { PickyHubTheme.Colors.barTrack }),
    ]

    private static let cell: CGFloat = 12

    /// One cell per token, top to bottom, on an opaque backdrop so translucent tokens have a known result.
    private struct TokenBoard: View {
        let paper: Color

        var body: some View {
            VStack(spacing: 0) {
                ForEach(0..<PickyThemeLiveRenderTests.accessors.count, id: \.self) { index in
                    PickyThemeLiveRenderTests.accessors[index].color()
                        .frame(width: PickyThemeLiveRenderTests.cell, height: PickyThemeLiveRenderTests.cell)
                }
            }
            .background(paper)
        }
    }

    /// A theme that gives every token a color of its own in each appearance, so a token drawn from
    /// another token's value, or from the other appearance, is caught.
    private static var everyTokenTheme: PickyThemeDocument {
        func distinct(_ number: Int) -> String {
            func channel(_ place: Int) -> Int { 32 + (number / place % 6) * 36 }
            return String(format: "#%02X%02X%02X", channel(1), channel(6), channel(36))
        }
        var colors: [String: PickyThemeColorEntry] = [:]
        for token in PickyColorToken.allCases {
            colors[token.key] = .adaptive(light: distinct(token.rawValue * 2), dark: distinct(token.rawValue * 2 + 1))
        }
        return PickyThemeDocument(name: "Every token", colors: colors)
    }

    @Test func everyTokenDrawsItsThemeColorAndFollowsAThemeChange() {
        #expect(Set(Self.accessors.map(\.token)) == Set(PickyColorToken.allCases))
        let theme = Self.everyTokenTheme
        defer { PickyThemeStore.shared.apply(nil) }

        for dark in [false, true] {
            let paper = PickyThemeRGBA(red: dark ? 0 : 1, green: dark ? 0 : 1, blue: dark ? 0 : 1)
            let size = CGSize(width: Self.cell, height: Self.cell * CGFloat(Self.accessors.count))
            let mounted = PickyMountedThemeView(
                TokenBoard(paper: Color(.sRGB, white: dark ? 0 : 1, opacity: 1)).frame(width: size.width, height: size.height),
                size: size, dark: dark)
            defer { mounted.unmount() }

            func expectBoard(draws palette: PickyThemePalette, _ label: String) {
                let pixels = mounted.draw()
                for (row, accessor) in Self.accessors.enumerated() {
                    let expected = palette.color(accessor.token, dark: dark).composited(over: paper)
                    let actual = pixels.color(x: Int(Self.cell) / 2, y: row * Int(Self.cell) + Int(Self.cell) / 2)
                    #expect(
                        actual.isWithinOneStep(of: expected),
                        "\(accessor.token.key) \(dark ? "dark" : "light") \(label): drew \(actual.hex), theme says \(expected.hex)")
                }
            }

            expectBoard(draws: .standard, "without a theme")
            // The same mounted view, no rebuild and no run-loop turn in between.
            PickyThemeStore.shared.apply(theme)
            expectBoard(draws: PickyThemePalette(document: theme), "after applying a theme")
            PickyThemeStore.shared.apply(nil)
            expectBoard(draws: .standard, "after returning to Picky's look")
        }
    }

    // MARK: - Text the system used to color

    private static func themeColor(_ hex: String) -> PickyThemeRGBA {
        PickyThemeRGBA(hex: hex) ?? PickyThemeRGBA(red: 0, green: 0, blue: 0)
    }

    /// What is typed into a message field is drawn with `composer.text`. Until 2026-11 it was the
    /// system label color: black in light appearance, whatever a theme did to the field under it.
    @Test func typedTextDrawsItsOwnColorAndFollowsTextPrimaryUntilAThemeSetsIt() {
        let size = CGSize(width: 280, height: 44)
        // The editor and the color the conversation composer gives it.
        let editor = PickyIMETextView(
            text: .constant("typed 12345"), font: .systemFont(ofSize: 18, weight: .heavy), textColor: NSColor(DS.Colors.Composer.text))
            .frame(width: size.width, height: size.height)
            .background(Color.white)
        let mounted = PickyMountedThemeView(editor, size: size, dark: false)
        defer { mounted.unmount() }
        mounted.settle()
        defer { PickyThemeStore.shared.apply(nil) }

        let own = PickyThemePalette.standard.color(.composerText, dark: false)
        let before = mounted.draw()
        #expect(before.count(of: own) > 0, "the typed text is not in Picky's own text color")

        // A theme written before the field had keys of its own: the typed text follows textPrimary.
        let followed = Self.themeColor("#C02080")
        PickyThemeStore.shared.apply(PickyThemeDocument(name: "Before the split", colors: ["textPrimary": .uniform(followed.hex)]))
        let afterOldTheme = mounted.draw()
        #expect(afterOldTheme.count(of: followed) > 0, "typed text did not follow textPrimary")
        #expect(afterOldTheme.count(of: own) == 0, "typed text still draws Picky's own color")

        // Its own key wins.
        let chosen = Self.themeColor("#208040")
        PickyThemeStore.shared.apply(PickyThemeDocument(name: "Own key", colors: [
            "textPrimary": .uniform(followed.hex), "composer.text": .uniform(chosen.hex),
        ]))
        let afterOwnKey = mounted.draw()
        #expect(afterOwnKey.count(of: chosen) > 0, "typed text did not take composer.text")
        #expect(afterOwnKey.count(of: followed) == 0)

        PickyThemeStore.shared.apply(nil)
        #expect(mounted.draw().differingPixels(from: before) == 0)
    }

    /// A link in a bubble is drawn with `link`. NSTextView laid the system's link color over the run's
    /// own color, so links stayed the system's blue under every theme.
    @Test func aLinkInABubbleDrawsItsOwnColorAndFollowsAccentTextUntilAThemeSetsIt() {
        let size = CGSize(width: 420, height: 90)
        let message = PickySessionMessage(
            id: "link", kind: .agentText, createdAt: Date(timeIntervalSince1970: 1_790_000_000), originatedBy: nil,
            text: "See [the long document title](https://example.com/document) for the rest.",
            question: nil, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil)
        let bubble = PickyAgentBubbleView(message: message, timestamp: nil)
            .environment(\.pickyHUDDetailWidth, size.width)
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .background(Color.white)
        let mounted = PickyMountedThemeView(bubble, size: size, dark: false)
        defer { mounted.unmount() }
        mounted.settle()
        defer { PickyThemeStore.shared.apply(nil) }

        let own = PickyThemePalette.standard.color(.link, dark: false)
        let before = mounted.draw()
        // The underline alone is a row of pixels in the link's color.
        #expect(before.count(of: own) > 20, "the link is not in Picky's own link color: \(before.count(of: own)) pixels")

        let followed = Self.themeColor("#C02080")
        PickyThemeStore.shared.apply(PickyThemeDocument(name: "Before the split", colors: ["accentText": .uniform(followed.hex)]))
        #expect(mounted.draw().count(of: followed) > 20, "the link did not follow accentText")

        let chosen = Self.themeColor("#208040")
        PickyThemeStore.shared.apply(PickyThemeDocument(name: "Own key", colors: [
            "accentText": .uniform(followed.hex), "link": .uniform(chosen.hex),
        ]))
        let afterOwnKey = mounted.draw()
        #expect(afterOwnKey.count(of: chosen) > 20, "the link did not take its own color")
        #expect(afterOwnKey.count(of: followed) == 0, "the link still draws accentText")

        PickyThemeStore.shared.apply(nil)
        #expect(mounted.draw().differingPixels(from: before) == 0)
    }

    /// The user's bubble has colors of its own: a theme can give it a dark fill and light text while the
    /// agent's replies keep the general text colors. A theme written before those keys still recolors
    /// the user's text through `textBody`.
    @Test func theUsersBubbleTakesItsOwnTextColorAndTheAgentsDoesNot() {
        func message(_ kind: PickySessionMessageKind) -> PickySessionMessage {
            PickySessionMessage(
                id: "\(kind)", kind: kind, createdAt: Date(timeIntervalSince1970: 1_790_000_000), originatedBy: nil,
                text: "Plain words in a long enough message to draw many pixels of text",
                question: nil, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil)
        }
        let size = CGSize(width: 420, height: 120)
        func mount(_ view: some View) -> PickyMountedThemeView {
            let mounted = PickyMountedThemeView(
                view.environment(\.pickyHUDDetailWidth, size.width)
                    .frame(width: size.width, height: size.height, alignment: .topLeading)
                    .background(Color.white),
                size: size, dark: false)
            mounted.settle()
            return mounted
        }
        let user = mount(PickyUserBubbleView(message: message(.userText), timestamp: nil))
        let agent = mount(PickyAgentBubbleView(message: message(.agentText), timestamp: nil))
        defer { user.unmount(); agent.unmount() }
        defer { PickyThemeStore.shared.apply(nil) }

        let chosen = Self.themeColor("#208040")
        PickyThemeStore.shared.apply(PickyThemeDocument(name: "User text", colors: ["bubble.user.text": .uniform(chosen.hex)]))
        #expect(user.draw().count(of: chosen) > 50, "the user's text did not take bubble.user.text")
        #expect(agent.draw().count(of: chosen) == 0, "the agent's text took the user's color")

        let followed = Self.themeColor("#C02080")
        PickyThemeStore.shared.apply(PickyThemeDocument(name: "Before the split", colors: ["textBody": .uniform(followed.hex)]))
        #expect(user.draw().count(of: followed) > 50, "the user's text did not follow textBody")
        #expect(agent.draw().count(of: followed) > 50, "the agent's text did not follow textBody")
    }

    // MARK: - AppKit views

    /// Counts how often it is asked to draw again.
    private class MarkProbe: NSView {
        var marks = 0
        override var needsDisplay: Bool {
            get { super.needsDisplay }
            set {
                if newValue { marks += 1 }
                super.needsDisplay = newValue
            }
        }
    }

    /// A view that copied a theme color into something AppKit does not read again, like the bubbles' hover buttons.
    private final class RefreshingProbe: MarkProbe, PickyThemeRefreshing {
        var refreshes = 0
        func pickyThemeDidChange() { refreshes += 1 }
    }

    /// An offscreen capture draws every view, asked or not, so the pixel tests cannot tell whether a theme
    /// change asks AppKit to draw; and a window that is not on screen runs no display pass at all. What can
    /// be seen here is the request itself: every view of the app's windows is marked, and a view that keeps
    /// copies of theme colors is told to make them again.
    @Test func applyingAThemeAsksEveryAppKitViewOfTheAppsWindowsToDrawAgain() {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 80, height: 40), styleMask: [.borderless], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        let root = MarkProbe(frame: NSRect(x: 0, y: 0, width: 80, height: 40))
        let plain = MarkProbe(frame: NSRect(x: 0, y: 0, width: 40, height: 40))
        let nested = MarkProbe(frame: NSRect(x: 0, y: 0, width: 20, height: 20))
        let refreshing = RefreshingProbe(frame: NSRect(x: 40, y: 0, width: 40, height: 40))
        plain.addSubview(nested)
        root.addSubview(plain)
        root.addSubview(refreshing)
        window.contentView = root
        defer { window.contentView = nil }
        let views = [root, plain, nested, refreshing]
        let marksBefore = views.map(\.marks)

        defer { PickyThemeStore.shared.apply(nil) }
        PickyThemeStore.shared.apply(PickyThemeDocument(name: "Marks", colors: ["surface1": .uniform("#FDF6E3")]))

        let unasked = zip(views, marksBefore).filter { view, before in view.marks <= before }
        #expect(unasked.isEmpty, "\(unasked.count) of \(views.count) views were not asked to draw again")
        #expect(refreshing.refreshes == 1)
    }

    // MARK: - Settings

    /// Settings > General shows the Theme row only while a theme is applied, and follows the store while
    /// it is mounted: the row is how someone undoes a theme an agent applied.
    @Test func settingsShowTheThemeRowOnlyWhileAThemeIsApplied() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-theme-row-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        // A store of its own: the app's windows keep the colors they have.
        let store = PickyThemeStore()
        let row = PickyHubThemeRow(settingsStore: PickySettingsStore(appSupportRoot: root), themeStore: store)
            .environmentObject(PickyHubModalHost())
            .frame(width: 720)
        let host = NSHostingView(rootView: row)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 720, height: 200), styleMask: [.borderless], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer { window.contentView = nil }
        // The same mounted view each time: a layout pass lets it take in what the store told it.
        func rowHeight() -> CGFloat {
            host.layoutSubtreeIfNeeded()
            return host.fittingSize.height
        }

        #expect(rowHeight() == 0)
        store.apply(PickyThemeDocument(name: "Paper", colors: ["accent": .uniform("#B45309")]))
        #expect(rowHeight() > 20)
        store.apply(nil)
        #expect(rowHeight() == 0)

        // For a look at the row: PICKY_THEME_ROW_GALLERY_OUTPUT=<folder> (TEST_RUNNER_ prefixed for xcodebuild).
        guard let folder = ProcessInfo.processInfo.environment["PICKY_THEME_ROW_GALLERY_OUTPUT"] else { return }
        let output = URL(fileURLWithPath: folder, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let scenes: [(name: String, theme: String?, failed: Bool)] = [("named", "Paper", false), ("unnamed", nil, false)]
        for scene in scenes {
            store.apply(PickyThemeDocument(name: scene.theme, colors: ["accent": .uniform("#B45309")]))
            for (appearance, scheme) in [(NSAppearance.Name.aqua, ColorScheme.light), (.darkAqua, .dark)] {
                let card = PickyHubSettingsCard {
                    PickyHubSettingsRow(title: "hub.settings.appearance") { Text(verbatim: scheme == .dark ? "Dark" : "Light") }
                    PickyHubThemeRow(settingsStore: PickySettingsStore(appSupportRoot: root), themeStore: store)
                    PickyHubSettingsRow(title: "hub.settings.fontScale", showsDivider: false) { Text(verbatim: "100%") }
                }
                .environmentObject(PickyHubModalHost())
                .padding(24)
                .frame(width: 780)
                .background(PickyHubTheme.Colors.canvas)
                .preferredColorScheme(scheme)
                let size = CGSize(width: 780, height: 260)
                let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                    card.frame(height: size.height, alignment: .top), logicalSize: size, scale: 2, appearance: appearance))
                let name = "theme-row-\(scene.name)-\(scheme == .dark ? "dark" : "light").png"
                try #require(bitmap.representation(using: .png, properties: [:])).write(to: output.appendingPathComponent(name))
            }
        }
        store.apply(nil)

        // The row where it lives: the production Settings page, with a theme on the app's own store.
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        fixture.navigator.select(.settings)
        defer { PickyThemeStore.shared.apply(nil) }
        PickyThemeStore.shared.apply(PickyThemeDocument(name: "Paper", colors: ["hub.action": .adaptive(light: "#B45309", dark: "#F6AD55")]))
        for (appearance, scheme) in [(NSAppearance.Name.aqua, ColorScheme.light), (.darkAqua, .dark)] {
            let size = CGSize(width: 1020, height: 720)
            let page = PickyAppFontScaleRoot(store: fixture.fontScaleStore) {
                PickyHubRootView(dependencies: fixture.dependencies, dockDisplayIDProvider: { nil })
                    .environmentObject(fixture.appearanceStore)
                    .environmentObject(fixture.hudVisibilityStore)
                    .environmentObject(fixture.updaterController)
                    .environmentObject(fixture.pluginReloadController)
                    .preferredColorScheme(scheme)
                    .frame(width: size.width, height: size.height)
            }
            let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                page, logicalSize: size, scale: 2, appearance: appearance, settlesLayout: true))
            let name = "settings-page-\(scheme == .dark ? "dark" : "light").png"
            try #require(bitmap.representation(using: .png, properties: [:])).write(to: output.appendingPathComponent(name))
        }
        PickyThemeStore.shared.apply(nil)
    }

    // MARK: - The Hub's own colors

    /// A theme that gives every color of the dock's windows one color and leaves the Hub's alone.
    private static func dockOnlyTheme(_ color: String) -> PickyThemeDocument {
        var colors: [String: PickyThemeColorEntry] = [:]
        for token in PickyColorToken.allCases where token.definition.group != .hub {
            colors[token.key] = .uniform(color)
        }
        return PickyThemeDocument(name: "Dock only", colors: colors)
    }

    /// The Hub window draws with `hub.*` colors only. A page drawn under two themes that differ in every
    /// other color is the same picture, pixel for pixel, so no dock color is on it, however faint. That is
    /// what lets a theme restyle the dock without the Hub, and what makes the Hub's readability pairs the
    /// whole list: until 2026-11 its settings drew the dock's text colors, which no Hub check covered.
    /// Both pictures are drawn under a theme, because Settings shows a row more while one is applied.
    @Test(arguments: PickyHubPage.allCases)
    func hubPageIsDrawnWithHubColorsOnly(page: PickyHubPage) throws {
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        fixture.navigator.select(page)
        // Tall enough to lay out what a window would scroll to. Settings is the longest page.
        let size = CGSize(width: 1020, height: page == .settings ? 8000 : 2400)
        let root = PickyAppFontScaleRoot(store: fixture.fontScaleStore) {
            PickyHubRootView(dependencies: fixture.dependencies, dockDisplayIDProvider: { nil })
                .environmentObject(fixture.appearanceStore)
                .environmentObject(fixture.hudVisibilityStore)
                .environmentObject(fixture.updaterController)
                .environmentObject(fixture.pluginReloadController)
                .environment(\.locale, Locale(identifier: "en_US_POSIX"))
                .preferredColorScheme(.light)
                .frame(width: size.width, height: size.height)
        }
        let mounted = PickyMountedThemeView(root, size: size, dark: false)
        defer { mounted.unmount() }
        mounted.settle()

        defer { PickyThemeStore.shared.apply(nil) }
        PickyThemeStore.shared.apply(Self.dockOnlyTheme("#E000E0"))
        let magentaDock = mounted.draw()
        PickyThemeStore.shared.apply(Self.dockOnlyTheme("#00C040"))
        let greenDock = mounted.draw()
        PickyThemeStore.shared.apply(nil)

        let differing = greenDock.differingPixels(from: magentaDock)
        #expect(differing == 0, "\(page.rawValue): \(differing) pixels are drawn with a color of the dock's windows. \(greenDock.differenceSummary(from: magentaDock))")
    }

    // MARK: - A production window

    @Test func hubRepaintsWithANewThemeAndKeepsItsViews() throws {
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        let size = CGSize(width: 1020, height: 720)
        let root = PickyAppFontScaleRoot(store: fixture.fontScaleStore) {
            PickyHubRootView(dependencies: fixture.dependencies, dockDisplayIDProvider: { nil })
                .environmentObject(fixture.appearanceStore)
                .environmentObject(fixture.hudVisibilityStore)
                .environmentObject(fixture.updaterController)
                .environmentObject(fixture.pluginReloadController)
                .environment(\.locale, Locale(identifier: "en_US_POSIX"))
                .preferredColorScheme(.dark)
                .frame(width: size.width, height: size.height)
        }
        let mounted = PickyMountedThemeView(root, size: size, dark: true)
        defer { mounted.unmount() }
        mounted.settle()

        let standard = PickyThemePalette.standard
        let theme = PickyThemeDocument(name: "Loud", colors: [
            "hub.canvas": .uniform("#3A0CA3"), "hub.surface": .uniform("#7A1FA2"),
            "hub.textPrimary": .uniform("#FFE45C"), "hub.navHighlight": .uniform("#00C2A8"),
        ])
        let themed = PickyThemePalette(document: theme)
        // Fills are repainted pixel for pixel, give or take an antialiased edge that happened to land on the
        // exact color. Glyphs keep fewer exact pixels on a backdrop they contrast with more, so text only
        // has to come back in the new color.
        let changed: [(token: PickyColorToken, isFill: Bool)] = [
            (.hubCanvas, true), (.hubSurface, true), (.hubNavHighlight, true), (.hubTextPrimary, false),
        ]

        let before = mounted.draw()
        let viewsBefore = mounted.appKitViews()
        defer { PickyThemeStore.shared.apply(nil) }
        PickyThemeStore.shared.apply(theme)
        let during = mounted.draw()
        let viewsDuring = mounted.appKitViews()
        PickyThemeStore.shared.apply(nil)
        let after = mounted.draw()

        for (token, isFill) in changed {
            let old = standard.color(token, dark: true)
            let new = themed.color(token, dark: true)
            let drawnBefore = before.count(of: old)
            let repainted = during.count(of: new)
            // The page really uses the color, so the checks below mean something.
            #expect(drawnBefore > 0, "\(token.key) is not on this page")
            // Nothing keeps drawing the old color, and what was drawn with it is now drawn with the new one.
            #expect(during.count(of: old) == 0, "\(token.key): \(during.count(of: old)) pixels still draw Picky's color")
            if isFill {
                #expect(abs(repainted - drawnBefore) * 100 <= drawnBefore, "\(token.key): \(drawnBefore) pixels before, \(repainted) repainted")
            } else {
                #expect(repainted * 2 >= drawnBefore, "\(token.key): \(drawnBefore) pixels before, \(repainted) repainted")
            }
        }
        // Repainted in place: every AppKit view that was mounted is the same object.
        #expect(viewsBefore.isSubset(of: viewsDuring))
        // And back, pixel for pixel.
        #expect(after.differingPixels(from: before) == 0)
    }
}

// MARK: - Mounted view and pixels

/// A view mounted once in a window that is never shown, and drawn as many times as a test needs.
@MainActor
private final class PickyMountedThemeView {
    private let host: NSHostingView<AnyView>
    private let window: NSWindow

    init(_ view: some View, size: CGSize, dark: Bool) {
        host = NSHostingView(rootView: AnyView(view))
        host.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        host.frame = NSRect(origin: .zero, size: size)
        window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.contentView = host
        host.layoutSubtreeIfNeeded()
    }

    /// Lets views that size themselves from a measurement reach their final layout.
    func settle() {
        PickyRenderGalleryRasterizer.settle(host)
    }

    func draw() -> PickyThemePixels {
        host.layoutSubtreeIfNeeded()
        let width = Int(host.bounds.width), height = Int(host.bounds.height)
        // Tagged sRGB, so a color given in sRGB lands in the bitmap as the same bytes.
        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: width * 4, bitsPerPixel: 32
        )?.retagging(with: .sRGB), let data = bitmap.bitmapData else {
            return PickyThemePixels(width: 0, height: 0, bytes: [])
        }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        return PickyThemePixels(
            width: width, height: height,
            bytes: Array(UnsafeBufferPointer(start: data, count: bitmap.bytesPerRow * height)), bytesPerRow: bitmap.bytesPerRow)
    }

    /// Every AppKit view under the mounted root.
    func appKitViews() -> Set<ObjectIdentifier> {
        var found = Set<ObjectIdentifier>()
        func visit(_ view: NSView) {
            found.insert(ObjectIdentifier(view))
            view.subviews.forEach(visit)
        }
        visit(host)
        return found
    }

    func unmount() {
        window.contentView = nil
        host.rootView = AnyView(EmptyView())
    }
}

private struct PickyThemePixel {
    let red: Int
    let green: Int
    let blue: Int

    var hex: String { String(format: "#%02X%02X%02X", red, green, blue) }

    /// Compositing a translucent color can land one step off the rounded expectation.
    func isWithinOneStep(of color: PickyThemeRGBA) -> Bool {
        let expected = PickyThemePixel(color)
        return abs(red - expected.red) <= 1 && abs(green - expected.green) <= 1 && abs(blue - expected.blue) <= 1
    }

    init(red: Int, green: Int, blue: Int) {
        self.red = red
        self.green = green
        self.blue = blue
    }

    init(_ color: PickyThemeRGBA) {
        red = Int((color.red * 255).rounded())
        green = Int((color.green * 255).rounded())
        blue = Int((color.blue * 255).rounded())
    }
}

private struct PickyThemePixels {
    let width: Int
    let height: Int
    private let bytes: [UInt8]
    private let bytesPerRow: Int

    init(width: Int, height: Int, bytes: [UInt8], bytesPerRow: Int = 0) {
        self.width = width
        self.height = height
        self.bytes = bytes
        self.bytesPerRow = bytesPerRow
    }

    func color(x: Int, y: Int) -> PickyThemePixel {
        let offset = y * bytesPerRow + x * 4
        return PickyThemePixel(red: Int(bytes[offset]), green: Int(bytes[offset + 1]), blue: Int(bytes[offset + 2]))
    }

    /// Pixels drawn with exactly this opaque color.
    func count(of color: PickyThemeRGBA) -> Int {
        let wanted = PickyThemePixel(color)
        var total = 0
        for y in 0..<height {
            for x in 0..<width {
                let offset = y * bytesPerRow + x * 4
                if Int(bytes[offset]) == wanted.red, Int(bytes[offset + 1]) == wanted.green, Int(bytes[offset + 2]) == wanted.blue {
                    total += 1
                }
            }
        }
        return total
    }

    /// Where the differing pixels are and what changed most, for a failure message a person can look up.
    func differenceSummary(from other: PickyThemePixels) -> String {
        guard width == other.width, height == other.height else { return "The pictures differ in size." }
        var minX = width, maxX = -1, minY = height, maxY = -1
        var changes: [String: Int] = [:]
        for y in 0..<height {
            for x in 0..<width {
                let before = other.color(x: x, y: y).hex, after = color(x: x, y: y).hex
                guard before != after else { continue }
                minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
                changes["\(before) became \(after)", default: 0] += 1
            }
        }
        guard maxX >= 0 else { return "No pixel differs." }
        let top = changes.sorted { $0.value > $1.value }.prefix(6).map { "\($0.key) x\($0.value)" }.joined(separator: "; ")
        return "They lie in x \(minX)...\(maxX), y \(minY)...\(maxY). Most common: \(top)"
    }

    func differingPixels(from other: PickyThemePixels) -> Int {
        guard width == other.width, height == other.height else { return max(width * height, other.width * other.height) }
        // Two equal pictures are the common case and a whole page is millions of pixels.
        if bytes == other.bytes { return 0 }
        var total = 0
        for y in 0..<height {
            for x in 0..<width {
                let offset = y * bytesPerRow + x * 4
                if bytes[offset] != other.bytes[offset] || bytes[offset + 1] != other.bytes[offset + 1]
                    || bytes[offset + 2] != other.bytes[offset + 2] {
                    total += 1
                }
            }
        }
        return total
    }
}
