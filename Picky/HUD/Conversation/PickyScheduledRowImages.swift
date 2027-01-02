//
//  PickyScheduledRowImages.swift
//  Picky
//
//  The images a message that has not been sent yet will send, for its row in
//  the scheduled-messages panel: the screenshots it carries and the image files
//  attached to its words. Display only; the message text is what is sent and
//  edited.
//

import Foundation

/// The image files a composer attached to a message. A send appends attachment paths to the words, one per line
/// (`PickyComposerPolicy.submissionText`); before a message that starts with `!` the paths go first.
/// TypeScript mirror: `agentd/src/domain/attached-image-paths.ts`.
struct PickyAttachedImagePaths: Equatable {
    /// Image paths in the order they were attached.
    let imagePaths: [String]
    /// The message without those lines. Empty when it was images only.
    let remainingText: String

    init(_ text: String) {
        let lines = text.components(separatedBy: "\n")
        // The run of attachment lines that ends the message, and the one that leads it when a `!` line follows.
        var trailingStart = lines.count
        while trailingStart > 0, Self.isAttachmentLine(lines[trailingStart - 1]) { trailingStart -= 1 }
        var leadingEnd = 0
        while leadingEnd < trailingStart, Self.isAttachmentLine(lines[leadingEnd]) { leadingEnd += 1 }
        let followsWithCommand = leadingEnd < lines.count
            && lines[leadingEnd].trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("!")
        if !followsWithCommand { leadingEnd = 0 }

        var imagePaths: [String] = []
        var remaining: [String] = []
        for (index, line) in lines.enumerated() {
            let path = Self.trimmingEnd(line)
            if index < leadingEnd || index >= trailingStart, Self.isImagePath(path) {
                imagePaths.append(path)
            } else {
                remaining.append(line)
            }
        }
        self.imagePaths = imagePaths
        remainingText = imagePaths.isEmpty
            ? text
            : remaining.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// What a waiting row shows for the message: its words, or the attached files' names when there are no words.
    var displayText: String {
        guard remainingText.isEmpty else { return remainingText }
        return imagePaths.map { ($0 as NSString).lastPathComponent }.joined(separator: ", ")
    }

    private static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "tiff", "tif", "bmp"]

    /// A line a composer appended for an attachment. A slash command with arguments (`/review /tmp/shot.png`) also starts with `/`: its
    /// first word has no second `/`, where a path with a space in it (`/Users/me/Screen Shot 1.png`) does.
    private static func isAttachmentLine(_ line: String) -> Bool {
        // A pasted `picky://` link is a chip in the composer and is appended among the file paths.
        if line.hasPrefix("~/") || line.hasPrefix("picky://") { return true }
        guard line.hasPrefix("/") else { return false }
        let trimmed = trimmingEnd(line)
        let firstWord = trimmed.prefix { !$0.isWhitespace }
        return firstWord.count == trimmed.count || firstWord.dropFirst().contains("/")
    }

    /// A file name, a dot, and an image extension, as the TypeScript mirror's pattern reads it.
    private static func isImagePath(_ path: String) -> Bool {
        let name = path.split(separator: "/", omittingEmptySubsequences: false).last ?? ""
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return false }
        return imageExtensions.contains(name[name.index(after: dot)...].lowercased())
    }

    private static func trimmingEnd(_ line: String) -> String {
        var end = line.endIndex
        while end > line.startIndex, line[line.index(before: end)].isWhitespace { end = line.index(before: end) }
        return String(line[..<end])
    }
}

struct PickyScheduledRowImages: Equatable {
    /// Files the row can draw: the screenshots first, then the files attached to the words.
    let paths: [String]
    /// How many images the message sends. It can exceed `paths`: a daemon older than the screenshot list sends a count only.
    let count: Int

    static let none = PickyScheduledRowImages(paths: [], count: 0)

    init(paths: [String], count: Int) {
        self.paths = paths
        self.count = count
    }

    init(attached: PickyAttachedImagePaths, screenContext: PickyScreenContextAttachment?, attachedImagesCount: Int?) {
        let screenshots = screenContext?.screenshots.map(\.path) ?? []
        paths = screenshots + attached.imagePaths.map { ($0 as NSString).expandingTildeInPath }
        count = max(attachedImagesCount ?? 0, screenshots.count) + attached.imagePaths.count
    }

    /// "이미지 2개", or nothing for a message without images.
    var note: String? {
        count > 0 ? L10n.t("hud.scheduled.row.images", Int64(count)) : nil
    }
}
