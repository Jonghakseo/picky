// Probe for the intervention classifier (docs/device-control-design.md 8.5). Installs a global NSEvent monitor
// for keyDown and leftMouseDown and prints one JSON line per event with the CGEvent source fields and what
// `PickyDeviceControlInterventionPolicy.Origin.classify` answers. A global monitor only sees events delivered
// to other apps, so keep another app (the fixture) in front while sending the events.
// Needs Accessibility (Input Monitoring for key events) on the host process.
//
// Usage: event-probe [<seconds>]    (default 30; stops by itself)

import AppKit

/// Copy of `PickyDeviceControlInterventionPolicy.Origin.classify`.
func classify(_ stateID: Int64, _ pid: Int64) -> String {
    stateID == Int64(CGEventSourceStateID.hidSystemState.rawValue) && pid == 0 ? "hardware" : "synthetic"
}

let seconds = CommandLine.arguments.count > 1 ? Double(CommandLine.arguments[1]) ?? 30 : 30
NSApplication.shared.setActivationPolicy(.accessory)
let monitor = NSEvent.addGlobalMonitorForEvents(matching: [.keyDown, .leftMouseDown]) { event in
    var line: [String: Any] = [
        "type": event.type == .keyDown ? "keyDown" : "leftMouseDown",
        "at": String(format: "%.3f", Date().timeIntervalSince1970),
        "window": event.window?.title ?? "",
        "frontApp": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?",
    ]
    if event.type == .leftMouseDown { line["location"] = [Int(NSEvent.mouseLocation.x), Int(NSEvent.mouseLocation.y)] }
    if let cg = event.cgEvent {
        let state = cg.getIntegerValueField(.eventSourceStateID)
        let pid = cg.getIntegerValueField(.eventSourceUnixProcessID)
        line["eventSourceStateID"] = state
        line["eventSourceUnixProcessID"] = pid
        line["classify"] = classify(state, pid)
    } else {
        line["cgEvent"] = "nil"
        line["classify"] = "hardware (no CGEvent)"
    }
    if event.type == .keyDown { line["keyCode"] = Int(event.keyCode) }
    let data = try! JSONSerialization.data(withJSONObject: line, options: [.sortedKeys])
    print(String(data: data, encoding: .utf8)!)
    fflush(stdout)
}
print("{\"probe\":\"started\",\"monitorInstalled\":\(monitor != nil),\"axTrusted\":\(AXIsProcessTrusted())}")
fflush(stdout)
DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { print("{\"probe\":\"done\"}"); exit(0) }
NSApplication.shared.run()
