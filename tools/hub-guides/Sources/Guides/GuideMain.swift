// Renders the Hub guide media for one language. The catalog JSON comes from
// `tools/hub-guides/catalog.py`; this tool only checks it against the clips.
//   Renderer <resources-dir> <work-dir>
//   Renderer --validate-catalog <resources-dir>   (checks only, writes nothing)
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum GuideEncoder {
    static let fps = 15
    /// Pixel scale over the 960×600 logical frame.
    static let gifScale: CGFloat = 1.25
    static let stillScale: CGFloat = 1.5

    static func image(_ frame: GuideFrame, scale: CGFloat) throws -> CGImage {
        let renderer = ImageRenderer(content: GuideFrameView(frame: frame))
        renderer.scale = scale
        guard let image = renderer.cgImage else { throw StageError.bitmap("guide frame") }
        return image
    }

    static func writePNG(_ image: CGImage, to url: URL) throws {
        guard let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
            throw StageError.bitmap(url.lastPathComponent)
        }
        try data.write(to: url, options: .atomic)
    }

    static func renderStill(_ clip: GuideClip, to url: URL) throws {
        try writePNG(image(clip.frame(clip.stillTime ?? 0), scale: stillScale), to: url)
    }

    /// Renders frames to PNG, then lets ffmpeg build one palette for the clip.
    /// The last frame holds a little longer before the loop restarts.
    static func renderGIF(_ clip: GuideClip, to url: URL, work: URL) throws {
        let frames = work.appendingPathComponent(url.deletingPathExtension().lastPathComponent, isDirectory: true)
        try? FileManager.default.removeItem(at: frames)
        try FileManager.default.createDirectory(at: frames, withIntermediateDirectories: true)
        let count = Int(clip.duration * Double(fps))
        for index in 0..<count {
            let t = Double(index) / Double(fps)
            try writePNG(image(clip.frame(t), scale: gifScale), to: frames.appendingPathComponent(String(format: "%04d.png", index)))
        }
        let ffmpeg = Process()
        ffmpeg.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        ffmpeg.arguments = [
            "ffmpeg", "-y", "-loglevel", "error", "-framerate", "\(fps)", "-i", frames.appendingPathComponent("%04d.png").path,
            "-vf", "tpad=stop_mode=clone:stop_duration=1.2,split[a][b];[a]palettegen=max_colors=192:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle",
            "-loop", "0", url.path,
        ]
        try ffmpeg.run()
        ffmpeg.waitUntilExit()
        guard ffmpeg.terminationStatus == 0 else { throw StageError.encoder("ffmpeg exit \(ffmpeg.terminationStatus)") }
    }
}

@main
struct GuideRenderer {
    @MainActor
    static func main() async throws {
        var arguments = Array(CommandLine.arguments.dropFirst())
        // `-AppleLocale en_US` reaches UserDefaults' argument domain and sets this process's region; it is not a path.
        if let flag = arguments.firstIndex(of: "-AppleLocale") { arguments.removeSubrange(flag..<min(flag + 2, arguments.count)) }
        let validateOnly = arguments.first == "--validate-catalog"
        if validateOnly { arguments.removeFirst() }
        guard arguments.count == (validateOnly ? 1 : 2) else {
            FileHandle.standardError.write(Data("usage: Renderer <resources-dir> <work-dir> | --validate-catalog <resources-dir>\n".utf8))
            exit(2)
        }
        let resources = URL(fileURLWithPath: arguments[0], isDirectory: true)
        // Fail before any fixture, render, or media change if the generated
        // catalog and the clips disagree.
        do {
            try GuideCatalog.validate(entries: GuideCatalog.loadEntries(resources: resources))
        } catch {
            FileHandle.standardError.write(Data("\(error)\n".utf8))
            exit(1)
        }
        if validateOnly {
            print("Catalog OK: \(GuideCatalog.guides.count) guides match hub-guides.json.")
            return
        }
        let work = URL(fileURLWithPath: arguments[1], isDirectory: true)
        let only = ProcessInfo.processInfo.environment["GUIDE_ONLY"].map { Set($0.split(separator: ",").map(String.init)) }
        _ = NSApplication.shared
        // Guides ship in the app; keep this Mac's account name out of them.
        PickyHubDashboardPresentation.userName = { "" }
        // The Hub sidebar's dock row follows the attached displays; keep it at one.
        PickyHubDockControl.connectedScreens = { Array(NSScreen.screens.prefix(1)) }
        // The Dashboard greets by the hour; keep it at the staged menu bar's 2:14 PM.
        PickyHubDashboardPresentation.greetingClock = { Calendar.current.date(bySettingHour: 14, minute: 14, second: 0, of: Date()) ?? Date() }
        NSApp.setActivationPolicy(.prohibited)

        let layers = work.appendingPathComponent("layers", isDirectory: true)
        try FileManager.default.createDirectory(at: layers, withIntermediateDirectories: true)
        StageLayers.directory = layers
        StageLayers.pwaDirectory = ProcessInfo.processInfo.environment["GUIDE_PWA_DIR"].map { URL(fileURLWithPath: $0, isDirectory: true) }

        // Hub pages come from the production root with an inert fixture.
        let hub = try StageHubFixture()
        defer { hub.removeTemporaryState() }
        hub.statisticsStore.refresh()
        let deadline = Date().addingTimeInterval(2)
        while true {
            if case .loaded = hub.statisticsStore.state { break }
            if Date() >= deadline { throw StageError.bitmap("hub statistics did not load") }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        try await AdvHub.loadMcpModels()
        // Stores that load what they show, and the review window, which reads its diff after it opens, render before the
        // layer pass below; that pass sets the language only for its own synchronous scope.
        precondition(!PickyRuntimeEnvironment.allowsUserEnvironmentEffects)
        LocaleManager.shared.apply(StageLang.isEnglish ? .english : .korean)
        try await GuideFeatureFixtures.prepare(hub: hub)
        // `GUIDE_BLOG=<slug>` renders that picky.day post's stills instead of guide media (Sources/Blog/).
        let blog = ProcessInfo.processInfo.environment["GUIDE_BLOG"]
        if let blog, blog != BlogCloudAgents.slug {
            FileHandle.standardError.write(Data("unknown GUIDE_BLOG \(blog); known: \(BlogCloudAgents.slug)\n".utf8))
            exit(2)
        }
        if blog != nil { try await BlogCloudAgents.prepare() }
        try LocaleManager.shared.withTemporaryChoiceForTesting(StageLang.isEnglish ? .english : .korean) {
            try StageLayerSet.renderAll()
            try GuideCatalog.renderLayers(hub: hub)
            if blog != nil { try BlogCloudAgents.renderLayers(hub: hub) }
        }
        precondition(hub.client.usedOnlyGalleryCommands, "hub fixture sent an unexpected command")
        if let blog {
            // Stills only; the guide media under Picky/Resources/HubGuides stays as it is.
            try LocaleManager.shared.withTemporaryChoiceForTesting(StageLang.isEnglish ? .english : .korean) {
                try BlogCloudAgents.render(to: work.appendingPathComponent("blog/\(blog)", isDirectory: true))
            }
            print("Done. Blog stills only; no guide media was written.")
            return
        }

        let media = resources.appendingPathComponent("HubGuides", isDirectory: true)
        try FileManager.default.createDirectory(at: media, withIntermediateDirectories: true)
        let english = StageLang.isEnglish
        if only == nil {
            // Drop this language's rendered files so removed guides leave nothing behind.
            // `native-guide-*` stills belong to tools/product-content and are never touched.
            let suffix = english ? "-en" : "-ko"
            for file in try FileManager.default.contentsOfDirectory(atPath: media.path)
            where file.hasPrefix("guide-") && (file as NSString).deletingPathExtension.hasSuffix(suffix) {
                try FileManager.default.removeItem(at: media.appendingPathComponent(file))
            }
        }
        for guide in GuideCatalog.guides where only?.contains(guide.id) ?? true {
            for (index, step) in guide.steps.enumerated() {
                let url = media.appendingPathComponent(guide.mediaName(step: index, english: english))
                let started = Date()
                guard let clip = step.clip else {
                    // Owned by tools/product-content: keep it, never redraw or delete it here.
                    guard FileManager.default.fileExists(atPath: url.path) else {
                        FileHandle.standardError.write(Data("\(url.lastPathComponent) is missing; run tools/product-content/export.py --apply\n".utf8))
                        exit(1)
                    }
                    print("\(url.lastPathComponent) kept (rendered by tools/product-content)")
                    continue
                }
                if clip.stillTime != nil {
                    try GuideEncoder.renderStill(clip, to: url)
                } else {
                    try GuideEncoder.renderGIF(clip, to: url, work: work.appendingPathComponent("frames", isDirectory: true))
                }
                let bytes = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0
                print(String(format: "%@ %.0f KB (%.1fs)", url.lastPathComponent, Double(bytes) / 1024, Date().timeIntervalSince(started)))
            }
        }
        print("Done. No Picky app launch or daemon connection.")
    }
}
