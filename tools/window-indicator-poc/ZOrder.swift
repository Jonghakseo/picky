import AppKit

// Prints the on-screen layer-0 windows front to back, or one window's info. `zorder ids 12 34` keeps only those ids.
@main struct ZOrderMain {
    static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        if args.first == "info", args.count > 1, let id = Int(args[1]), let info = windowInfo(id) {
            let data = try! JSONEncoder().encode(info)
            print(String(data: data, encoding: .utf8)!)
            return
        }
        let keep = Set(args.dropFirst().compactMap(Int.init))
        let list = onscreenWindows().filter { $0.layer == 0 && $0.bounds.width > 40 }
        for (i, w) in list.enumerated() where keep.isEmpty || keep.contains(w.id) {
            print("\(i)\t\(w.id)\t\(w.owner)\t\(Int(w.bounds.minX)),\(Int(w.bounds.minY)) \(Int(w.bounds.width))x\(Int(w.bounds.height))")
        }
    }
}
