//
//  PickyHomeRelativePath.swift
//  Picky
//
//  One rule for showing a folder with the home folder written as `~`.
//

import Foundation

enum PickyHomeRelativePath {
    /// `path` with the user's home folder written as `~`. A path outside the home folder comes back unchanged.
    static func abbreviate(
        _ path: String,
        homeDirectory: String = FileManager.default.homeDirectoryForCurrentUser.standardizedFileURL.path
    ) -> String {
        let standardizedPath = NSString(string: path).standardizingPath
        if standardizedPath == homeDirectory { return "~" }
        if standardizedPath.hasPrefix(homeDirectory + "/") {
            return "~" + String(standardizedPath.dropFirst(homeDirectory.count))
        }
        return path
    }
}
