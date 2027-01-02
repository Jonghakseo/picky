//
//  PickyScheduledRowThumbnailsView.swift
//  Picky
//
//  Small thumbnails of the images a waiting message will send, at the start
//  of its row in the scheduled-messages panel. Clicking one opens the file, as
//  the thumbnails under a sent user bubble do. A file that is gone is not
//  drawn; the row's image count still says it was there.
//

import AppKit
import SwiftUI

struct PickyScheduledRowThumbnailsView: View {
    let paths: [String]

    @State private var shots: [Shot]

    init(paths: [String]) {
        self.paths = paths
        _shots = State(initialValue: Self.knownShots(for: paths))
    }

    var body: some View {
        let visible = shots.filter { $0.pixelSize != nil }.prefix(Self.maximumShown)
        if !visible.isEmpty {
            HStack(spacing: Self.spacing) {
                ForEach(visible) { shot in
                    thumbnail(shot)
                }
            }
            // The row is one VoiceOver element with a named open action per image; these buttons would add unnamed ones.
            .accessibilityHidden(true)
            .task(id: paths) { await revalidate() }
        }
    }

    private func thumbnail(_ shot: Shot) -> some View {
        let size = Self.displaySize(pixelSize: shot.pixelSize ?? .zero)
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous)
        return Button {
            NSWorkspace.shared.open(URL(fileURLWithPath: shot.path))
        } label: {
            ZStack {
                shape.fill(DS.Colors.surface3)
                if let image = shot.thumbnail {
                    Image(nsImage: image)
                        .resizable()
                        .interpolation(.high)
                        .aspectRatio(contentMode: .fill)
                }
            }
            .frame(width: size.width, height: size.height)
            .clipShape(shape)
            .overlay(shape.stroke(DS.Colors.borderSubtle, lineWidth: 0.5))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .help(L10n.t("hud.toolImage.open.help"))
    }

    private func revalidate() async {
        var next = Self.revalidatedShots(for: paths)
        shots = next
        for index in next.indices where next[index].pixelSize != nil && next[index].thumbnail == nil {
            let image = await PickyToolImageLoader.thumbnail(path: next[index].path, maxPixel: Self.maxThumbnailPixel)
            guard !Task.isCancelled else { return }
            next[index].thumbnail = image
            shots = next
        }
    }

    // MARK: - Model

    struct Shot: Identifiable {
        let path: String
        var pixelSize: CGSize?
        var thumbnail: NSImage?
        var id: String { path }
    }

    /// The row stays one line: more images than this are told by the count beside the text.
    static let maximumShown = 3
    static let height: CGFloat = 20
    private static let spacing: CGFloat = 2
    /// The size the thumbnails under a sent bubble use, so a message shares its decoded image with its row.
    static let maxThumbnailPixel = PickyScreenContextThumbnailsView.maxThumbnailPixel

    /// Header-only lookup so the row has its final size on the first frame. A path listed twice is drawn once.
    static func knownShots(for paths: [String]) -> [Shot] {
        unique(paths).map { path in
            let state = PickyToolImageLoader.knownState(path: path, maxPixel: maxThumbnailPixel)
            return Shot(path: path, pixelSize: state.pixelSize, thumbnail: state.thumbnail)
        }
    }

    private static func revalidatedShots(for paths: [String]) -> [Shot] {
        unique(paths).map { path in
            let state = PickyToolImageLoader.revalidatedState(path: path, maxPixel: maxThumbnailPixel)
            return Shot(path: path, pixelSize: state.pixelSize, thumbnail: state.thumbnail)
        }
    }

    /// The files of `paths` that can be opened now, in order: what VoiceOver offers to open.
    static func openablePaths(_ paths: [String]) -> [String] {
        knownShots(for: paths).filter { $0.pixelSize != nil }.map(\.path)
    }

    private static func unique(_ paths: [String]) -> [String] {
        var seen = Set<String>()
        return paths.filter { seen.insert($0).inserted }
    }

    /// Row height, width by the image's shape: a tall screenshot stays a square, a wide one gets a little more room.
    static func displaySize(pixelSize: CGSize) -> CGSize {
        guard pixelSize.width > 0, pixelSize.height > 0 else { return CGSize(width: height, height: height) }
        let width = (height * pixelSize.width / pixelSize.height).rounded()
        return CGSize(width: min(max(width, height), (height * 1.6).rounded()), height: height)
    }
}
