//
//  PickyMainThreadStackSampler.swift
//  Picky
//
//  Records the main thread's call stack while it is stuck. The watchdog's
//  `/usr/bin/sample` capture starts at the 2 s soft-stall edge and needs time
//  to attach, so a 3 s stall had usually ended before the first sample and
//  every spin file showed an idle main thread. This sampler reads the stack
//  in-process from 0.2 s into a busy stretch, every 0.2 s, and writes a
//  `stall-*.txt` report once a stretch that lasted at least a second ends.
//

import Foundation
import os

/// One busy stretch of the main thread and the stacks read during it.
nonisolated struct PickyMainThreadStall: Equatable, Sendable {
    let startedAt: Date
    /// Busy age at the last tick that still saw the stretch. The real length
    /// is between this and one sampling interval more.
    var observedDuration: TimeInterval
    /// Raw frames, innermost first, one array per sample.
    var stacks: [[UInt]]
}

nonisolated final class PickyMainThreadStackSampler: @unchecked Sendable {
    typealias BusyStretch = (Date) -> (since: Date, age: TimeInterval)?
    typealias StackCapture = () -> [UInt]?

    static let defaultInterval: TimeInterval = 0.2
    static let defaultReportThreshold: TimeInterval = 1.0
    /// One minute of samples; a longer hang is the spin dialog's job.
    static let defaultMaxStacks = 300

    private let clock: () -> Date
    private let interval: TimeInterval
    private let captureAfter: TimeInterval
    private let reportThreshold: TimeInterval
    private let maxStacks: Int
    private let busyStretch: BusyStretch
    private let captureStack: StackCapture
    private let onStallFinished: (PickyMainThreadStall) -> Void
    private let queue = DispatchQueue(label: "com.jonghakseo.picky.watchdog.stack-sampler", qos: .userInitiated)
    private var timer: DispatchSourceTimer?

    /// Touched only on `queue` (or by tests calling `tick` directly).
    private var current: PickyMainThreadStall?

    init(
        clock: @escaping () -> Date = Date.init,
        interval: TimeInterval = defaultInterval,
        captureAfter: TimeInterval = defaultInterval,
        reportThreshold: TimeInterval = defaultReportThreshold,
        maxStacks: Int = defaultMaxStacks,
        busyStretch: @escaping BusyStretch,
        captureStack: @escaping StackCapture,
        onStallFinished: @escaping (PickyMainThreadStall) -> Void
    ) {
        self.clock = clock
        self.interval = interval
        self.captureAfter = captureAfter
        self.reportThreshold = reportThreshold
        self.maxStacks = maxStacks
        self.busyStretch = busyStretch
        self.captureStack = captureStack
        self.onStallFinished = onStallFinished
    }

    deinit { timer?.cancel() }

    func start() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(
            deadline: .now() + interval,
            repeating: interval,
            leeway: .milliseconds(Int(interval * 100))
        )
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            self.tick(at: self.clock())
        }
        timer.resume()
        self.timer = timer
    }

    func stop() {
        timer?.cancel()
        timer = nil
    }

    /// One sampling pass. Production calls it from the timer on `queue`.
    func tick(at date: Date) {
        guard let busy = busyStretch(date), busy.age >= captureAfter else {
            finishCurrent()
            return
        }
        if let current, current.startedAt != busy.since {
            // Main went idle and got stuck again between two ticks.
            finishCurrent()
        }
        if current == nil {
            current = PickyMainThreadStall(startedAt: busy.since, observedDuration: busy.age, stacks: [])
        }
        current?.observedDuration = busy.age
        if (current?.stacks.count ?? 0) < maxStacks, let stack = captureStack(), !stack.isEmpty {
            current?.stacks.append(stack)
        }
    }

    private func finishCurrent() {
        guard let finished = current else { return }
        current = nil
        if finished.observedDuration >= reportThreshold, !finished.stacks.isEmpty {
            onStallFinished(finished)
        }
    }
}

extension PickyMainThreadStackSampler {
    /// Reads `thread`'s stack through the C helper. Call from any thread but
    /// the target.
    static func stackCapture(for thread: thread_t, maxFrames: Int = 128) -> StackCapture {
        return {
            var frames = [UInt](repeating: 0, count: maxFrames)
            let count = frames.withUnsafeMutableBufferPointer { buffer in
                picky_thread_backtrace(thread, buffer.baseAddress, Int32(maxFrames))
            }
            guard count > 0 else { return nil }
            return Array(frames.prefix(Int(count)))
        }
    }
}

/// Turns raw frames into readable lines. Symbols come from `dladdr`, which
/// sees exported names only (debug builds export internal Swift symbols for
/// testability); every line also carries the image offset for `atos`.
nonisolated enum PickyStallStackSymbolicator {
    struct Frame: Equatable, Sendable {
        let address: UInt
        let imageName: String
        let imagePath: String
        let imageBase: UInt
        let symbol: String?
        let symbolOffset: UInt

        var label: String {
            let offset = String(address &- imageBase, radix: 16)
            if let symbol {
                return "\(symbol) + \(symbolOffset)  (\(imageName) + 0x\(offset))"
            }
            return "???  (\(imageName) + 0x\(offset))"
        }

        /// Groups samples by function, so leaf program counters that move
        /// inside the same function still count as one stack.
        var groupingKey: String { symbol ?? "\(imageName)+0x\(String(address &- imageBase, radix: 16))" }
    }

    static func frame(for address: UInt) -> Frame {
        // A return address points past the call; step back into it so the
        // lookup lands in the caller even when the call is its last instruction.
        let lookup = address > 0 ? address - 1 : address
        var info = Dl_info()
        guard dladdr(UnsafeRawPointer(bitPattern: lookup), &info) != 0 else {
            return Frame(address: address, imageName: "???", imagePath: "", imageBase: 0, symbol: nil, symbolOffset: 0)
        }
        let path = info.dli_fname.map { String(cString: $0) } ?? ""
        let base = UInt(bitPattern: info.dli_fbase)
        let symbol = info.dli_sname.map { demangle(String(cString: $0)) }
        let symbolOffset = info.dli_saddr.map { address &- UInt(bitPattern: $0) } ?? 0
        return Frame(
            address: address,
            imageName: (path as NSString).lastPathComponent,
            imagePath: path,
            imageBase: base,
            symbol: symbol,
            symbolOffset: symbolOffset
        )
    }

    private typealias SwiftDemangle = @convention(c) (
        UnsafePointer<CChar>?, Int, UnsafeMutablePointer<CChar>?, UnsafeMutablePointer<Int>?, UInt32
    ) -> UnsafeMutablePointer<CChar>?

    private static let swiftDemangle: SwiftDemangle? = {
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "swift_demangle") else { return nil }
        return unsafeBitCast(symbol, to: SwiftDemangle.self)
    }()

    static func demangle(_ name: String) -> String {
        guard name.hasPrefix("$s") || name.hasPrefix("_$s"), let swiftDemangle else { return name }
        return name.withCString { pointer in
            guard let demangled = swiftDemangle(pointer, strlen(pointer), nil, nil, 0) else { return name }
            defer { free(demangled) }
            return String(cString: demangled)
        }
    }

    static func uuid(ofImageAt base: UInt) -> String? {
        guard let header = UnsafeRawPointer(bitPattern: base) else { return nil }
        var bytes = [UInt8](repeating: 0, count: 16)
        let found = bytes.withUnsafeMutableBufferPointer { picky_image_uuid(header, $0.baseAddress) }
        guard found != 0 else { return nil }
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
        )).uuidString
    }
}

/// Renders a finished stall as text: identical stacks grouped and counted,
/// the most frequent first, then the images needed to symbolicate offline.
nonisolated enum PickyStallReport {
    static func render(
        _ stall: PickyMainThreadStall,
        interval: TimeInterval,
        symbolicate: (UInt) -> PickyStallStackSymbolicator.Frame = PickyStallStackSymbolicator.frame(for:),
        imageUUID: (UInt) -> String? = PickyStallStackSymbolicator.uuid(ofImageAt:)
    ) -> String {
        var frameCache: [UInt: PickyStallStackSymbolicator.Frame] = [:]
        func resolve(_ address: UInt) -> PickyStallStackSymbolicator.Frame {
            if let cached = frameCache[address] { return cached }
            let frame = symbolicate(address)
            frameCache[address] = frame
            return frame
        }

        struct Group {
            var count: Int
            var frames: [PickyStallStackSymbolicator.Frame]
            var firstIndex: Int
        }
        var groups: [[String]: Group] = [:]
        for (index, stack) in stall.stacks.enumerated() {
            let frames = stack.map(resolve)
            let key = frames.map(\.groupingKey)
            if groups[key] == nil {
                groups[key] = Group(count: 0, frames: frames, firstIndex: index)
            }
            groups[key]?.count += 1
        }
        let ordered = groups.values.sorted {
            $0.count != $1.count ? $0.count > $1.count : $0.firstIndex < $1.firstIndex
        }

        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var lines = [
            "=== Picky main-thread stall ===",
            "stallStartedAt: \(formatter.string(from: stall.startedAt))",
            "observedDuration: \(String(format: "%.3fs", stall.observedDuration)) (actual is up to \(String(format: "%.1fs", interval)) longer)",
            "samples: \(stall.stacks.count), one every \(String(format: "%.1fs", interval)) while main stayed busy",
            "stacks: innermost frame first, grouped by function",
            "",
        ]
        for group in ordered {
            lines.append("--- \(group.count) of \(stall.stacks.count) samples ---")
            for (depth, frame) in group.frames.enumerated() {
                lines.append("\(String(depth).padding(toLength: 3, withPad: " ", startingAt: 0)) \(frame.label)")
            }
            lines.append("")
        }

        var images: [UInt: PickyStallStackSymbolicator.Frame] = [:]
        for frame in frameCache.values where frame.imageBase != 0 && images[frame.imageBase] == nil {
            images[frame.imageBase] = frame
        }
        lines.append("Binary images (symbolicate with: atos -o <path> -l <base> <address>):")
        for (base, frame) in images.sorted(by: { $0.key < $1.key }) {
            let uuid = imageUUID(base) ?? "no-uuid"
            lines.append("0x\(String(base, radix: 16)) \(frame.imageName) <\(uuid)> \(frame.imagePath)")
        }
        lines.append("")
        return lines.joined(separator: "\n")
    }
}

/// Writes stall reports next to the spin samples and keeps the newest few.
nonisolated final class PickyStallReportStore: @unchecked Sendable {
    private let directory: URL
    private let retain: Int
    private let fileManager: FileManager
    private let queue = DispatchQueue(label: "com.jonghakseo.picky.watchdog.stall-report", qos: .utility)
    private let log = Logger(subsystem: "com.jonghakseo.picky", category: "watchdog")

    init(directory: URL, retain: Int = 20, fileManager: FileManager = .default) {
        self.directory = directory
        self.retain = retain
        self.fileManager = fileManager
    }

    /// Symbolicates and writes off the sampler's queue, so a slow `dladdr`
    /// pass never delays the next stall's first sample.
    func save(_ stall: PickyMainThreadStall, interval: TimeInterval) {
        queue.async { [self] in
            do {
                let url = try write(stall, interval: interval)
                log.notice("main thread stall stacks saved path=\(url.path, privacy: .public) durationMs=\(Int(stall.observedDuration * 1_000)) samples=\(stall.stacks.count)")
            } catch {
                log.error("failed to save stall stacks: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    @discardableResult
    func write(_ stall: PickyMainThreadStall, interval: TimeInterval) throws -> URL {
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withFullDate, .withTime, .withDashSeparatorInDate, .withColonSeparatorInTime, .withFractionalSeconds]
        let name = "stall-\(formatter.string(from: stall.startedAt).replacingOccurrences(of: ":", with: "-")).txt"
        let url = directory.appendingPathComponent(name)
        try Data(PickyStallReport.render(stall, interval: interval).utf8).write(to: url, options: .atomic)
        purgeExcess()
        return url
    }

    private func purgeExcess() {
        guard let urls = try? fileManager.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else { return }
        let reports = urls.filter { $0.lastPathComponent.hasPrefix("stall-") && $0.pathExtension == "txt" }
        guard reports.count > retain else { return }
        let newestFirst = reports.sorted {
            let lhs = (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let rhs = (try? $1.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return lhs > rhs
        }
        for url in newestFirst.dropFirst(retain) {
            try? fileManager.removeItem(at: url)
        }
    }
}
