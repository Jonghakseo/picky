import AppKit
@testable import Picky

// Drives the production PickyDeviceControlWindowIndicatorController on real windows (prod-check.sh, prod-chrome.sh).
// Built by `build.sh harness` against the Debug Picky build. Commands on stdin:
// run <windowID> <main|pickle|external> <name...> | timed <windowID> <seconds> <kind> <name...> | end
// | titled <bundleID> | share | quit
@main struct Harness {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let controller = PickyDeviceControlWindowIndicatorController()
        func op(_ kind: String, _ name: String) -> PickyDeviceControlOperator {
            .init(kind: kind == "main" ? .mainAgent : kind == "pickle" ? .pickle : .external, name: name)
        }
        Thread.detachNewThread {
            while let line = readLine() {
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        let p = line.split(separator: " ").map(String.init)
                        switch p.first {
                        case "run": controller.showForRun(windowID: Int(p[1])!, operatorInfo: op(p[2], p[3...].joined(separator: " ")))
                        case "timed": controller.show(windowID: Int(p[1])!, operatorInfo: op(p[3], p[4...].joined(separator: " ")), for: Double(p[2])!)
                        case "end": controller.endRun()
                        case "titled":
                            let windows = PickyDeviceControlWindowOccluders.titledWindows(bundleID: p[1])
                            let mine = windows.filter { $0.title?.hasPrefix("poc-") == true }
                            print("titled: \(windows.count) windows, \(windows.filter { $0.title != nil }.count) with a title; poc windows: \(mine.map { "\($0.windowID)=\($0.title!)" })")
                            print("match poc-front:", PickyDeviceControlTabWindowMatch.match(pageTitle: "poc-front", windows: windows),
                                  "| poc-back:", PickyDeviceControlTabWindowMatch.match(pageTitle: "poc-back", windows: windows))
                            fflush(stdout)
                        // Check only: production panels stay out of captures (sharingType none); this lets the shots show them.
                        case "share": for window in NSApp.windows { window.sharingType = .readOnly }
                        case "quit": exit(0)
                        default: break
                        }
                    }
                }
            }
        }
        withExtendedLifetime(controller) { app.run() }
    }
}
