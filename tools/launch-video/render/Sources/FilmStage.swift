// Rendering helpers and the staged desktop pieces of film D. The offscreen capture, the dock rail, the popover frame, the editor
// window, and the menu are adapted from the Hub guide renderer (`tools/hub-guides/Sources/Stage/` and
// `Levels/AdvancedStage.swift`), which this tool copies from and never edits. Every Picky surface drawn here is a production view;
// the wallpaper, menu bar, editor window, popover surface, and the pop-up menu are staged.
import AppKit
import Combine
import SwiftUI
@testable import Picky

// MARK: - Language

/// Korean now; `FILM_LANG=en` is kept for the English pass, whose words are all written next to the Korean through `tr`.
enum FilmLang {
    static let isEnglish = ProcessInfo.processInfo.environment["FILM_LANG"] == "en"
    static var locale: Locale { Locale(identifier: isEnglish ? "en_US" : "ko_KR") }
}

func tr(_ ko: String, _ en: String) -> String { FilmLang.isEnglish ? en : ko }

enum FilmError: Error { case empty(String), bitmap(String) }

// MARK: - Offscreen capture

/// The live HUD hands Pickle composers a dictation controller (which shows the mic button); this one never opens the microphone.
@MainActor
enum FilmDictation {
    static let controller = PickyComposerDictationController(driver: InertDriver())

    private final class InertDriver: PickyComposerDictationDriving {
        var isDictationInProgress: Bool { false }
        var hasDictationPermissionProblem: Bool { false }
        var composerRecordingStartedPublisher: AnyPublisher<Date?, Never> { Just(nil).eraseToAnyPublisher() }
        var composerSessionEventPublisher: AnyPublisher<BuddyDictationSessionEvent, Never> { Empty().eraseToAnyPublisher() }
        func startComposerDictation(inputID: UUID, onTranscript: @escaping (String) -> Void) async {}
        func stopComposerDictation() {}
        func cancelComposerDictation() {}
    }
}

@MainActor
enum FilmLayers {
    static let scale: CGFloat = 2
    /// Intermediate layers are written here for checking (build/launch-video/render/layers).
    static var directory: URL?

    /// A production view captured offscreen at 2x, as the guide renderer does. `inWindow` hosts it in an offscreen window that
    /// reports itself key, so switches draw as in the front window.
    @discardableResult
    static func render<V: View>(_ name: String, size: CGSize? = nil, pad: CGFloat = 0, settle: Bool = false, inWindow: Bool = false,
                                @ViewBuilder _ content: () -> V) throws -> NSImage {
        let body = content()
            .environment(\.pickyAppFontScale, 1)
            .environment(\.locale, FilmLang.locale)
            .environment(\.colorScheme, .dark)
            .environment(\.pickyComposerDictation, FilmDictation.controller)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let measured: CGSize
        if let size { measured = size } else {
            let host = NSHostingView(rootView: body.fixedSize())
            host.appearance = NSAppearance(named: .darkAqua)
            host.layoutSubtreeIfNeeded()
            measured = host.fittingSize
        }
        guard measured.width > 0, measured.height > 0 else { throw FilmError.empty(name) }
        let logical = CGSize(width: ceil(measured.width + pad * 2), height: ceil(measured.height + pad * 2))
        let framed = body.frame(width: measured.width, height: measured.height, alignment: .topLeading).padding(pad)
        let captured = inWindow
            ? FilmWindowRasterizer.rasterize(framed, logicalSize: logical, scale: scale)
            : PickyRenderGalleryRasterizer.rasterize(framed, logicalSize: logical, scale: scale, appearance: .darkAqua, settlesLayout: settle)
        guard let bitmap = captured else { throw FilmError.bitmap(name) }
        return image(bitmap, logical: logical, name: name)
    }

    /// Pure SwiftUI pieces (the wallpaper's blur needs `ImageRenderer`; the offscreen host drops it).
    static func renderFixture<V: View>(_ name: String, size: CGSize, @ViewBuilder _ content: () -> V) throws -> NSImage {
        let renderer = ImageRenderer(content: content().frame(width: size.width, height: size.height).environment(\.colorScheme, .dark))
        renderer.scale = scale
        guard let cg = renderer.cgImage else { throw FilmError.bitmap(name) }
        let rep = NSBitmapImageRep(cgImage: cg)
        rep.size = size
        return image(rep, logical: size, name: name)
    }

    private static func image(_ bitmap: NSBitmapImageRep, logical: CGSize, name: String) -> NSImage {
        if let directory, let png = bitmap.representation(using: .png, properties: [:]) {
            try? png.write(to: directory.appendingPathComponent("\(name).png"), options: .atomic)
        }
        let image = NSImage(size: logical)
        image.addRepresentation(bitmap)
        return image
    }
}

/// Captures a view hosted in an offscreen window that is never ordered in, then closes it (from the guide renderer).
@MainActor
enum FilmWindowRasterizer {
    static func rasterize(_ content: some View, logicalSize: CGSize, scale: CGFloat) -> NSBitmapImageRep? {
        let host = NSHostingView(rootView: AnyView(content))
        host.appearance = NSAppearance(named: .darkAqua)
        host.frame = CGRect(origin: .zero, size: logicalSize)
        let window = ActiveLookingWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.appearance = host.appearance
        window.contentView = host
        defer {
            window.contentView = nil
            window.close()
            host.rootView = AnyView(EmptyView())
        }
        for _ in 0..<10 {
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.03))
            window.layoutIfNeeded()
            host.layoutSubtreeIfNeeded()
        }
        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int((logicalSize.width * scale).rounded(.up)), pixelsHigh: Int((logicalSize.height * scale).rounded(.up)),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .calibratedRGB, bytesPerRow: 0, bitsPerPixel: 0
        ) else { return nil }
        bitmap.size = logicalSize
        host.cacheDisplay(in: host.bounds, to: bitmap)
        return bitmap
    }

    final class ActiveLookingWindow: NSWindow {
        override var isKeyWindow: Bool { true }
        override var isMainWindow: Bool { true }
    }
}

// MARK: - Dock rail (production view, inert callbacks)

final class FilmEmptyArchive: PickySessionArchiveMembership, PickySessionArchiveCommands {
    var archivedSessionIDs: [String] { [] }
    func existingSessionStore(sessionID: String) -> PickySessionStore? { nil }
    func unarchive(sessionID: String) {}
    func deleteArchivedSession(sessionID: String) {}
    func deleteArchivedSession(sessionID: String, onFailure: @escaping @MainActor (Error) -> Void) {}
    func deleteAllArchivedSessions() {}
    func deleteAllArchivedSessions(onFailure: @escaping @MainActor (Error) -> Void) {}
    func stopArchivedAsyncWork(sessionID: String) async throws {}
}

@MainActor
func filmDockRail(sessions: [PickyHUDDockSession], layout: PickyDockLayout, openedSessionID: String?,
                  unread: Set<String> = []) -> some View {
    let metrics = PickyHUDDockMetrics.medium
    let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: sessions.map(\.id))
    let archive = FilmEmptyArchive()
    let expansion = PickyHUDDockExpansionController()
    expansion.update(pointerInside: false, heldOpen: true)
    return PickyHUDDockRailView(
        sessions: sessions, baseProjection: projection, layout: layout,
        activeSessionID: openedSessionID, openedSessionID: openedSessionID,
        screenContextTargetSessionID: nil, screenContextTargetSticky: false,
        dockSide: .right, isCommandShortcutHintVisible: false, pendingDoneFlashSessionIDs: [],
        unreadSessionIDs: unread, metrics: metrics, availableRailLength: 800,
        onOpenSession: { _ in }, onToggleScreenContextTarget: { _ in }, onToggleStickyScreenContextTarget: { _ in },
        onCompactSession: { _ in }, onArchiveSession: { _ in }, onStopSession: { _ in }, onCreatePickle: { _ in },
        pinnedPickleCwds: [], recentPickleCwds: [], onCreatePickleInRecentFolder: { _, _, _ in },
        onRemoveRecentPickleFolder: { _ in }, onPinPickleFolder: { _ in }, onUnpinPickleFolder: { _ in },
        onReorderPinnedPickleFolders: { _ in }, onCreateDockGroup: { _, _, _ in "film-group" },
        onRenameDockGroup: { _, _ in }, onSetDockGroupColor: { _, _ in }, onSetDockGroupCollapsed: { _, _ in },
        onRemoveDockGroup: { _, _ in }, onMoveSessionInDock: { _, _ in }, onMoveDockGroup: { _, _ in },
        onDockHoverChanged: { _ in }, onAddSlotExpandedChanged: { _ in }, onDoneFlashConsumed: { _ in },
        onDockHandleDragChanged: { _ in }, onDockHandleDragEnded: {}, onDockHandleDoubleClick: {},
        archiveAccess: PickyHUDArchivedSessionAccess(membership: archive, commands: archive),
        expansion: expansion
    )
    .environment(\.pickyAppFontScale, 1)
}

// MARK: - Popover surface (staged: NSPopover cannot render offscreen)

enum FilmPopover { static let margin: CGFloat = 30 }

/// The surface the guide draws behind the production popover content (`AdvPopoverFrame`).
struct FilmPopoverFrame<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        content()
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(white: 0.16)))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.14), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.45), radius: 22, x: 0, y: 10)
            .padding(FilmPopover.margin)
            .environment(\.colorScheme, .dark)
    }
}

// MARK: - Pop-up menu (staged: an NSPopUpButton's menu cannot render offscreen)

/// The menu `PickyNativeMenuPicker` opens: one row per option in the picker's own words, the chosen one checked, the row under the
/// pointer highlighted. The small control size sets the menu font to the small system size (`NSFont.systemFontSize(for: .small)`).
struct FilmPopUpMenu: View {
    struct Row {
        let title: String
        var checked = false
        var highlighted = false
    }

    static let margin: CGFloat = 24
    static let rowHeight: CGFloat = 22
    static let verticalPadding: CGFloat = 5
    let rows: [Row]
    var width: CGFloat = 176

    var body: some View {
        let font = Font.system(size: NSFont.systemFontSize(for: .small))
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(spacing: 5) {
                    Image(systemName: "checkmark").font(.system(size: 10, weight: .semibold))
                        .opacity(row.checked ? 1 : 0).frame(width: 12)
                    Text(row.title).font(font).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Color.white)
                .padding(.horizontal, 8)
                .frame(height: Self.rowHeight)
                .background(RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .fill(row.highlighted ? Color(nsColor: .controlAccentColor) : Color.clear))
                .padding(.horizontal, 5)
            }
        }
        .padding(.vertical, Self.verticalPadding)
        .frame(width: width, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color(white: 0.2).opacity(0.97)))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.white.opacity(0.16), lineWidth: 0.5))
        .shadow(color: .black.opacity(0.45), radius: 16, x: 0, y: 8)
        .padding(Self.margin)
        .environment(\.colorScheme, .dark)
    }
}

// MARK: - Editor window (staged, after the guide's `AdvEditorWindow`)

struct FilmEditorWindow: View {
    /// Room for the whole shadow (radius 24, 12 down); a smaller margin cuts it off in a hard line.
    static let margin: CGFloat = 90
    let title: String
    let lines: [String]
    let size: CGSize
    static let fontSize: CGFloat = 16
    static let lineHeight: CGFloat = 27

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Color(white: 0.17)
                HStack { FilmTrafficLights().padding(.leading, 14); Spacer() }
                Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(Color.white.opacity(0.6))
            }
            .frame(height: 32)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    HStack(alignment: .center, spacing: 16) {
                        Text("\(index + 1)").font(.system(size: 13, design: .monospaced))
                            .foregroundStyle(Color.white.opacity(index == lines.count - 1 ? 0.6 : 0.3))
                            .frame(width: 26, alignment: .trailing)
                        HStack(spacing: 0) {
                            Text(line.isEmpty ? " " : line)
                                .font(.system(size: Self.fontSize, design: .monospaced))
                                .foregroundStyle(Color.white.opacity(0.86))
                                .fixedSize()
                            if index == lines.count - 1 {
                                // The text caret at the end of the last line.
                                Rectangle().fill(Color.white.opacity(0.9)).frame(width: 2, height: Self.fontSize + 4)
                                    .padding(.leading, line.isEmpty ? -9 : 1)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(height: Self.lineHeight)
                    .padding(.horizontal, 14)
                    .background(index == lines.count - 1 ? Color.white.opacity(0.04) : Color.clear)
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 12)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color(red: 0.09, green: 0.10, blue: 0.12))
        }
        .frame(width: size.width, height: size.height)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.12), lineWidth: 0.5))
        .shadow(color: .black.opacity(0.4), radius: 24, x: 0, y: 12)
        .padding(Self.margin)
        .environment(\.colorScheme, .dark)
    }
}

struct FilmTrafficLights: View {
    var body: some View {
        HStack(spacing: 8) {
            Circle().fill(Color(red: 1, green: 0.37, blue: 0.34))
            Circle().fill(Color(red: 1, green: 0.74, blue: 0.18))
            Circle().fill(Color(red: 0.16, green: 0.79, blue: 0.25))
        }
        .frame(width: 52, height: 12)
    }
}

// MARK: - Wallpaper and menu bar (staged)

/// The guide's Aqua-deep-2 wallpaper (`StageWallpaper`), laid out for 1920×1080.
struct FilmWallpaper: View {
    var body: some View {
        let size = FilmDesktop.size
        let k = size.width / 1600
        ZStack {
            LinearGradient(colors: [Color(red: 86 / 255, green: 153 / 255, blue: 243 / 255),
                                    Color(red: 62 / 255, green: 126 / 255, blue: 238 / 255),
                                    Color(red: 37 / 255, green: 99 / 255, blue: 235 / 255)],
                           startPoint: .topLeading, endPoint: .bottomTrailing)
            Ellipse().fill(Color(red: 86 / 255, green: 153 / 255, blue: 243 / 255).opacity(0.45))
                .frame(width: 900 * k, height: 520 * k).blur(radius: 130 * k).offset(x: -420 * k, y: -260 * k)
            Ellipse().fill(Color(red: 29 / 255, green: 78 / 255, blue: 216 / 255).opacity(0.4))
                .frame(width: 820 * k, height: 480 * k).blur(radius: 130 * k).offset(x: 480 * k, y: 320 * k)
            Ellipse().fill(Color(red: 62 / 255, green: 126 / 255, blue: 238 / 255).opacity(0.4))
                .frame(width: 700 * k, height: 420 * k).blur(radius: 110 * k).offset(x: 300 * k, y: -260 * k)
        }
        .frame(width: size.width, height: size.height)
        .clipped()
    }
}

/// A macOS menu bar with the editor in front and the clock of the state. The Picky status icon is the app's asset.
struct FilmMenuBar: View {
    static let height: CGFloat = 26
    let clock: String

    var body: some View {
        HStack(spacing: 20) {
            Text(Image(systemName: "apple.logo")).font(.system(size: 15, weight: .medium))
            Text(FilmCopy.editorApp).font(.system(size: 13.5, weight: .bold))
            ForEach(FilmCopy.editorMenus, id: \.self) { Text($0).font(.system(size: 13.5)) }
            Spacer()
            Image("PickyStatusBarIcon").resizable().renderingMode(.template).scaledToFit().frame(width: 17, height: 17)
            Text(Image(systemName: "magnifyingglass")).font(.system(size: 14, weight: .medium))
            Text(Image(systemName: "switch.2")).font(.system(size: 14, weight: .medium))
            Text(clock).font(.system(size: 13.5, weight: .medium))
        }
        .foregroundStyle(Color.white)
        .padding(.horizontal, 20)
        .frame(width: FilmDesktop.size.width, height: Self.height)
        .background(Color.black.opacity(0.12))
    }
}

// MARK: - Desktop composition

struct FilmOverlay {
    let image: NSImage
    let origin: CGPoint
}

/// One 1920×1080 desktop: wallpaper, the editor window, the Picky layers, and the menu bar on top.
struct FilmDesktop: View {
    static let size = CGSize(width: 1920, height: 1080)
    let layers: [FilmOverlay]

    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(Array(layers.enumerated()), id: \.offset) { _, layer in
                Image(nsImage: layer.image).resizable().interpolation(.high)
                    .frame(width: layer.image.size.width, height: layer.image.size.height)
                    .offset(x: layer.origin.x, y: layer.origin.y)
            }
        }
        .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
        .clipped()
    }
}
