// Prints what the user would notice about the desktop, as one JSON line:
// frontmost app, mouse location, seconds since the last HID input, and
// whether a given pid is hidden. Used before and after every driver call.
//
// Usage: observe [<pid>]

import AppKit

let anyInput = CGEventType(rawValue: ~0)!
let mouse = CGEvent(source: nil)?.location ?? .zero
var out: [String: Any] = [
    "front": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?",
    "frontPid": Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0),
    "mouse": [Int(mouse.x), Int(mouse.y)],
    "hidIdle": CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: anyInput),
]
if CommandLine.arguments.count > 1, let pid = pid_t(CommandLine.arguments[1]),
   let app = NSRunningApplication(processIdentifier: pid) {
    out["targetHidden"] = app.isHidden
    out["targetActive"] = app.isActive
}
let data = try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
print(String(data: data, encoding: .utf8)!)
