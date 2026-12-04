// Probe for the intervention classifier (docs/device-control-design.md 8.5). Installs a global NSEvent monitor
// for keyDown and leftMouseDown and prints one JSON line per event with the CGEvent source fields and what
// `PickyDeviceControlInterventionPolicy.Origin.classify` answers. A global monitor only sees events delivered
// to other apps, so keep another app (the fixture) in front while sending the events.
// Needs Accessibility (Input Monitoring for key events) on the host process.
//
// Usage: event-probe [<seconds>] [--synthetic-only]    (default 30; stops by itself)
//
// With --synthetic-only, events classified as hardware are counted and nothing else about them is read or
// printed (no key code, no location): that is the user's own typing and clicking. Use it whenever the probe
// runs while the user works, as engine-check.py does.

import AppKit

/// Copy of `PickyDeviceControlInterventionPolicy.Origin.classify`.
func classify(_ stateID: Int64, _ pid: Int64) -> String {
    stateID == Int64(CGEventSourceStateID.hidSystemState.rawValue) && pid == 0 ? "hardware" : "synthetic"
}

let arguments = CommandLine.arguments.dropFirst()
let syntheticOnly = arguments.contains("--synthetic-only")
let seconds = arguments.compactMap { Double($0) }.first ?? 30
var hardwareCount = 0
var syntheticCount = 0
NSApplication.shared.setActivationPolicy(.accessory)
let monitor = NSEvent.addGlobalMonitorForEvents(matching: [.keyDown, .leftMouseDown]) { event in
    let source = event.cgEvent.map { ($0.getIntegerValueField(.eventSourceStateID), $0.getIntegerValueField(.eventSourceUnixProcessID)) }
    let verdict = source.map { classify($0.0, $0.1) } ?? "hardware (no CGEvent)"
    if verdict == "synthetic" { syntheticCount += 1 } else { hardwareCount += 1 }
    if syntheticOnly, verdict != "synthetic" { return }
    var line: [String: Any] = [
        "type": event.type == .keyDown ? "keyDown" : "leftMouseDown",
        "at": String(format: "%.3f", Date().timeIntervalSince1970),
        "frontApp": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?",
        "classify": verdict,
    ]
    if let source {
        line["eventSourceStateID"] = source.0
        line["eventSourceUnixProcessID"] = source.1
    } else {
        line["cgEvent"] = "nil"
    }
    if !syntheticOnly {
        line["window"] = event.window?.title ?? ""
        if event.type == .leftMouseDown { line["location"] = [Int(NSEvent.mouseLocation.x), Int(NSEvent.mouseLocation.y)] }
        if event.type == .keyDown { line["keyCode"] = Int(event.keyCode) }
    }
    let data = try! JSONSerialization.data(withJSONObject: line, options: [.sortedKeys])
    print(String(data: data, encoding: .utf8)!)
    fflush(stdout)
}
print("{\"probe\":\"started\",\"monitorInstalled\":\(monitor != nil),\"axTrusted\":\(AXIsProcessTrusted())}")
fflush(stdout)
DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
    print("{\"probe\":\"done\",\"hardware\":\(hardwareCount),\"synthetic\":\(syntheticCount)}")
    exit(0)
}
NSApplication.shared.run()
