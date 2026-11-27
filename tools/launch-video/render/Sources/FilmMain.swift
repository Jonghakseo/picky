// Renders film D's desktops: one 3840×2160 PNG (1920×1080 points at 2x) per named state.
//   FilmRenderer <out-dir> <layers-dir>
// `FILM_ONLY=card,review` renders only those states. Links the existing Debug module; it does not run xcodebuild, launch Picky, or
// connect to a daemon.
import AppKit
import SwiftUI
@testable import Picky

/// Where each surface sits on the 1920×1080 desktop (top-left corners of the visible surface, in points).
@MainActor
enum FilmLayout {
    static let cardSize = CGSize(width: PickyHUDDockLayout.detailWidth, height: 635)
    static let cardOrigin = CGPoint(x: 1292, y: 245)
    static let dockPad: CGFloat = 24
    /// The dock's list starts one panel gap right of the card, at the card's top.
    static var dockOrigin: CGPoint { CGPoint(x: cardOrigin.x + cardSize.width + PickyHUDDockLayout.panelGap, y: cardOrigin.y) }
    /// The popover's surface sits left of the card with its top just under the card's top, as in the guide.
    static var popoverOrigin: CGPoint {
        CGPoint(x: cardOrigin.x - PickyGithubPopoverContent.width - 14, y: cardOrigin.y + 10)
    }
    static let editorOrigin = CGPoint(x: 0, y: 32)
    static let editorSize = CGSize(width: 1100, height: 964)
}

@main
struct FilmRenderer {
    @MainActor
    static func main() async throws {
        var arguments = Array(CommandLine.arguments.dropFirst())
        if let flag = arguments.firstIndex(of: "-AppleLocale") { arguments.removeSubrange(flag..<min(flag + 2, arguments.count)) }
        guard arguments.count == 2 else {
            FileHandle.standardError.write(Data("usage: FilmRenderer <out-dir> <layers-dir>\n".utf8))
            exit(2)
        }
        let out = URL(fileURLWithPath: arguments[0], isDirectory: true)
        let layers = URL(fileURLWithPath: arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: layers, withIntermediateDirectories: true)
        FilmLayers.directory = layers
        let only = ProcessInfo.processInfo.environment["FILM_ONLY"].map { Set($0.split(separator: ",").map(String.init)) }

        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        precondition(!PickyRuntimeEnvironment.allowsUserEnvironmentEffects)
        LocaleManager.shared.apply(FilmLang.isEnglish ? .english : .korean)

        let states = FilmStates.all
        if let only {
            let unknown = only.subtracting(states.map(\.name))
            guard unknown.isEmpty else {
                FileHandle.standardError.write(Data("unknown state: \(unknown.sorted().joined(separator: ", "))\n".utf8))
                exit(2)
            }
        }
        let client = FakePickyAgentClient()
        let commands = PickySessionListViewModel(client: client)
        try LocaleManager.shared.withTemporaryChoiceForTesting(FilmLang.isEnglish ? .english : .korean) {
            let wallpaper = try FilmLayers.renderFixture("wallpaper", size: FilmDesktop.size) { FilmWallpaper() }
            var editors: [Int: NSImage] = [:]
            for state in states where only?.contains(state.name) ?? true {
                let started = Date()
                let editor = try editors[state.editorStage] ?? FilmLayers.renderFixture(
                    "editor-stage-\(state.editorStage)",
                    size: CGSize(width: FilmLayout.editorSize.width + FilmEditorWindow.margin * 2, height: FilmLayout.editorSize.height + FilmEditorWindow.margin * 2)
                ) {
                    FilmEditorWindow(title: FilmCopy.editorTitle, lines: FilmCopy.editorLines(stage: state.editorStage), size: FilmLayout.editorSize)
                }
                editors[state.editorStage] = editor
                let desktop = try FilmScene.layers(for: state, commands: commands, wallpaper: wallpaper, editor: editor)
                let url = out.appendingPathComponent("\(state.name).png")
                try FilmScene.write(desktop, to: url)
                print(String(format: "%@ (%.1fs)", url.lastPathComponent, Date().timeIntervalSince(started)))
            }
        }
        // A card that appears asks its own client for what it reads (a fake that answers nothing); nothing may change a session.
        let sent = client.sentCommands.map { "\($0)".prefix(160) }
        if !sent.isEmpty { print("card reads through the fake client: \(sent.count)\n" + sent.prefix(5).joined(separator: "\n")) }
        precondition(client.submitted.isEmpty, "film renders must not submit to a session")
        print("Done. No Picky app launch or daemon connection.")
    }
}

@MainActor
enum FilmScene {
    static func layers(for state: FilmState, commands: PickySessionListViewModel, wallpaper: NSImage, editor: NSImage) throws -> [FilmOverlay] {
        let moment = FilmMoment(minutes: state.minutes)
        let activity = state.activity?(moment)
        let summary = FilmData.summary(state.pr, at: moment, autoManage: state.autoManage, styleID: state.styleID, activity: activity)
        let store = FilmData.store(summary, seen: state.seen)
        var overlays: [FilmOverlay] = [
            FilmOverlay(image: wallpaper, origin: .zero),
            FilmOverlay(image: editor, origin: CGPoint(x: FilmLayout.editorOrigin.x - FilmEditorWindow.margin,
                                                      y: FilmLayout.editorOrigin.y - FilmEditorWindow.margin)),
        ]
        let opened = state.card ? FilmData.sessionID : nil

        if state.card {
            let session = FilmData.session(state.talk, moment, running: state.running, tool: state.tool, summary: state.summaryLine)
            let size = FilmLayout.cardSize
            let card = try FilmLayers.render("card-\(state.name)", size: size, inWindow: true) {
                PickyConversationCardView(viewModel: commands, sessionStore: session, maxHeight: size.height,
                                          width: size.width, fixedHeight: size.height)
                    .environment(\.pickyGithubPullRequestStore, store)
            }
            let framed = try FilmLayers.renderFixture("card-framed-\(state.name)", size: CGSize(width: size.width + 120, height: size.height + 120)) {
                Image(nsImage: card).resizable().frame(width: size.width, height: size.height)
                    .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous))
                    .shadow(color: .black.opacity(0.35), radius: 24, x: 0, y: 12)
                    .frame(width: size.width + 120, height: size.height + 120)
            }
            overlays.append(FilmOverlay(image: framed, origin: CGPoint(x: FilmLayout.cardOrigin.x - 60, y: FilmLayout.cardOrigin.y - 60)))
        }

        let dockSession = FilmData.dockSession(moment, running: state.running, summary: state.summaryLine)
        let layout = PickyDockLayout(entries: [.session(id: FilmData.sessionID)])
        let dock = try FilmLayers.render("dock-\(state.name)", pad: FilmLayout.dockPad) {
            filmDockRail(sessions: [dockSession], layout: layout, openedSessionID: opened,
                         unread: state.unread ? [FilmData.sessionID] : [])
                .environment(\.pickyGithubPullRequestStore, store)
        }
        overlays.append(FilmOverlay(image: dock, origin: CGPoint(x: FilmLayout.dockOrigin.x - FilmLayout.dockPad, y: FilmLayout.dockOrigin.y - FilmLayout.dockPad)))

        if state.popover {
            let presentation = PickyGithubPopoverPresentation.make(summary, inputs: .init(
                detail: FilmData.detail(state.pr, summary: summary), action: .idle, requestedAgain: [], laterActivityAt: nil,
                handOffFailure: nil, watching: true, styles: FilmData.styles, now: moment.date(moment.minutes)))
            let popover = try FilmLayers.render("popover-\(state.name)", settle: true, inWindow: true) {
                FilmPopoverFrame {
                    PickyGithubPopoverContent(summary: summary, presentation: presentation, scrollMaxHeight: .infinity)
                }
            }
            let origin = CGPoint(x: FilmLayout.popoverOrigin.x - FilmPopover.margin, y: FilmLayout.popoverOrigin.y - FilmPopover.margin)
            overlays.append(FilmOverlay(image: popover, origin: origin))
            if let menu = state.menu {
                overlays.append(try menuOverlay(menu, presentation: presentation, popover: popover))
            }
        }

        let menubar = try FilmLayers.renderFixture("menubar-\(state.name)", size: CGSize(width: FilmDesktop.size.width, height: FilmMenuBar.height)) {
            FilmMenuBar(clock: FilmCopy.clock(minutes: state.minutes))
        }
        overlays.append(FilmOverlay(image: menubar, origin: .zero))
        return overlays
    }

    /// The response-style menu, placed as a non-pull-down pop-up opens: the checked row over the picker's title. The picker's place
    /// in the popover is found in the rendered popover itself (`FilmPickerLocator`).
    static func menuOverlay(_ menu: FilmMenu, presentation: PickyGithubPopoverPresentation, popover: NSImage) throws -> FilmOverlay {
        let rows = presentation.styleChoices.map {
            FilmPopUpMenu.Row(title: $0.menuTitle, checked: $0.id == menu.checked, highlighted: $0.id == menu.highlighted)
        }
        let image = try FilmLayers.render("menu-\(menu.checked)-\(menu.highlighted ?? "none")") { FilmPopUpMenu(rows: rows) }
        let picker = FilmPickerLocator.pickerFrame(in: popover)
        let checkedIndex = CGFloat(rows.firstIndex { $0.checked } ?? 0)
        let pickerOnDesktop = CGPoint(x: FilmLayout.popoverOrigin.x - FilmPopover.margin + picker.minX,
                                      y: FilmLayout.popoverOrigin.y - FilmPopover.margin + picker.midY)
        // The checked row's centre on the picker's centre line; the row's text starts where the picker's title starts.
        let rowCentre = FilmPopUpMenu.margin + FilmPopUpMenu.verticalPadding + FilmPopUpMenu.rowHeight * (checkedIndex + 0.5)
        let origin = CGPoint(x: pickerOnDesktop.x - FilmPopUpMenu.margin - 5 - 8 - 12 - 5 + 9, y: pickerOnDesktop.y - rowCentre)
        return FilmOverlay(image: image, origin: origin)
    }

    static func write(_ layers: [FilmOverlay], to url: URL) throws {
        let renderer = ImageRenderer(content: FilmDesktop(layers: layers))
        renderer.scale = FilmLayers.scale
        guard let cg = renderer.cgImage else { throw FilmError.bitmap(url.lastPathComponent) }
        guard cg.width == 3840, cg.height == 2160 else { throw FilmError.bitmap("\(url.lastPathComponent): \(cg.width)x\(cg.height)") }
        let rep = NSBitmapImageRep(cgImage: cg)
        guard let png = rep.representation(using: .png, properties: [:]) else { throw FilmError.bitmap(url.lastPathComponent) }
        try png.write(to: url, options: .atomic)
    }
}

/// Finds the response-style picker in a rendered popover: the picker is the only control in the auto-management row with its own
/// rounded surface left of the switch. Set from a measurement of the rendered popover (`FILM_PICKER` overrides it as x,y,w,h).
enum FilmPickerLocator {
    static var override: CGRect? {
        guard let raw = ProcessInfo.processInfo.environment["FILM_PICKER"] else { return nil }
        let parts = raw.split(separator: ",").compactMap { Double($0) }
        guard parts.count == 4 else { return nil }
        return CGRect(x: parts[0], y: parts[1], width: parts[2], height: parts[3])
    }

    /// In layer points (the popover layer, margin included). The auto-management row is the last box above the footer, so the
    /// picker sits a fixed distance above the layer's bottom edge: measured on the rendered popover (76 pt from the layer's left,
    /// its centre 87 pt above the layer's bottom, 131 × 22).
    static func pickerFrame(in popover: NSImage) -> CGRect {
        if let override { return override }
        return CGRect(x: 76, y: popover.size.height - 87 - 11, width: 131, height: 22)
    }
}
