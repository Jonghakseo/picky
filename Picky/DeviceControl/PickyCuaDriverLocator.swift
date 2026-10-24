//
//  PickyCuaDriverLocator.swift
//  Picky
//
//  Finds the Cua Driver binary (docs/device-control-design.md 8.5): `PICKY_CUA_DRIVER_PATH`, then
//  the bundled `Contents/Helpers/cua-driver`. Nothing else: a missing engine refuses every
//  request with `engine_unavailable` instead of searching the machine.
//

import Foundation

enum PickyCuaDriverLocator {
    static let environmentKey = "PICKY_CUA_DRIVER_PATH"

    static func locate(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        bundle: Bundle = .main,
        fileManager: FileManager = .default
    ) -> URL? {
        if let override = environment[environmentKey]?.trimmingCharacters(in: .whitespacesAndNewlines), !override.isEmpty {
            let url = URL(fileURLWithPath: override)
            return fileManager.isExecutableFile(atPath: url.path) ? url : nil
        }
        let bundled = bundle.bundleURL.appendingPathComponent("Contents/Helpers/cua-driver")
        return fileManager.isExecutableFile(atPath: bundled.path) ? bundled : nil
    }
}
