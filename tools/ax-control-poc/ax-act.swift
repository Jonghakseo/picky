// PoC: drive a running app through AX only and report side effects on the user.
//
// Usage:
//   ax-act <pid> <step> [<step> ...]
// Steps (fields separated by '|'; role without the AX prefix, label is a substring
// match over title/description/placeholder/value/identifier):
//   press|<role>|<label>              AXPress (falls back to AXConfirm/AXPick)
//   set|<role>|<label>|<value>        AXValue write (text, checkbox 0/1)
//   insert|<role>|<label>|<text>      focus, then AXSelectedText write (web-friendly typing)
//   focus|<role>|<label>              AXFocused = true
//   wait|<role>|<label>|<timeoutSec>  poll until a matching element exists
//   menu|<Top>|<Item>                 press a menu bar item by path
//   keys|<text>                       CGEvent.postToPid unicode typing
//   sleep|<seconds>
// Before and after every step it records the frontmost app, mouse location, and
// HID idle time, so we can see whether AX control steals focus or cursor.

import AppKit
import ApplicationServices

let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 2, let pid = pid_t(args[0]) else {
    print("usage: ax-act <pid> <step>..."); exit(2)
}
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 1.0)

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func text(_ v: AnyObject?) -> String? {
    if let s = v as? String, !s.isEmpty { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return nil
}
func labels(_ el: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute as String,
     kAXValueAttribute, kAXIdentifierAttribute, "AXDOMIdentifier"].compactMap { text(attr(el, $0)) }
}

func find(role: String, label: String, in root: AXUIElement, depth: Int = 0, exact: Bool = false) -> AXUIElement? {
    if depth > 60 { return nil }
    let r = (text(attr(root, kAXRoleAttribute)) ?? "").replacingOccurrences(of: "AX", with: "")
    if (role == "*" || r.caseInsensitiveCompare(role) == .orderedSame)
        && (label.isEmpty || labels(root).contains { exact ? $0 == label : $0.localizedCaseInsensitiveContains(label) }) {
        return root
    }
    for c in (attr(root, kAXChildrenAttribute) as? [AXUIElement]) ?? [] {
        if let hit = find(role: role, label: label, in: c, depth: depth + 1, exact: exact) { return hit }
    }
    return nil
}
// role may be "<window title substring>/<role>" to scope the search to one window.
func findInWindows(role rawRole: String, label: String) -> AXUIElement? {
    let parts = rawRole.split(separator: "/", maxSplits: 1).map(String.init)
    let role = parts.count == 2 ? parts[1] : rawRole
    let windowFilter = parts.count == 2 ? parts[0] : nil
    for w in (attr(app, kAXWindowsAttribute) as? [AXUIElement]) ?? [] {
        if let windowFilter, !(text(attr(w, kAXTitleAttribute)) ?? "").contains(windowFilter) { continue }
        if let hit = find(role: role, label: label, in: w) { return hit }
    }
    return nil
}

struct Observation: CustomStringConvertible {
    let frontmost: String
    let mouse: CGPoint
    let hidIdle: Double
    let sessionIdle: Double
    var description: String {
        "front=\(frontmost) mouse=\(Int(mouse.x)),\(Int(mouse.y)) hidIdle=\(String(format: "%.1f", hidIdle)) sessionIdle=\(String(format: "%.1f", sessionIdle))"
    }
}
func observe() -> Observation {
    let anyInput = CGEventType(rawValue: ~0)!
    return Observation(
        frontmost: NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?",
        mouse: CGEvent(source: nil)?.location ?? .zero,
        hidIdle: CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: anyInput),
        sessionIdle: CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyInput))
}

func runStep(_ step: String) -> String {
    let f = step.components(separatedBy: "|")
    switch f[0] {
    case "press":
        guard let el = findInWindows(role: f[1], label: f[2]) else { return "NOT FOUND" }
        var names: CFArray?
        AXUIElementCopyActionNames(el, &names)
        let listed = (names as? [String]) ?? []
        let e = AXUIElementPerformAction(el, kAXPressAction as CFString)
        return "AXPress=\(e.rawValue) listed=\(listed)"
    case "set":
        guard let el = findInWindows(role: f[1], label: f[2]) else { return "NOT FOUND" }
        let value: CFTypeRef = Int(f[3]).map { NSNumber(value: $0) } ?? f[3] as CFString
        var settable = DarwinBoolean(false)
        AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable)
        let e = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, value)
        return "setValue=\(e.rawValue) settable=\(settable.boolValue) now=\(text(attr(el, kAXValueAttribute)) ?? "nil")"
    case "insert":
        // Focus the field, then replace the selection with text, the way assistive
        // tools "type" without key events.
        guard let el = findInWindows(role: f[1], label: f[2]) else { return "NOT FOUND" }
        let fe = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        let e = AXUIElementSetAttributeValue(el, kAXSelectedTextAttribute as CFString, f[3] as CFString)
        return "focus=\(fe.rawValue) selectedText=\(e.rawValue) now=\(text(attr(el, kAXValueAttribute)) ?? "nil")"
    case "focus":
        guard let el = findInWindows(role: f[1], label: f[2]) else { return "NOT FOUND" }
        let e = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        return "focus=\(e.rawValue)"
    case "wait":
        let deadline = Date().addingTimeInterval(Double(f[3]) ?? 5)
        let t0 = Date()
        while Date() < deadline {
            if findInWindows(role: f[1], label: f[2]) != nil {
                return "found after \(Int(Date().timeIntervalSince(t0) * 1000))ms"
            }
            Thread.sleep(forTimeInterval: 0.1)
        }
        return "TIMEOUT"
    case "menu":
        guard let bar = attr(app, kAXMenuBarAttribute) else { return "no menubar" }
        guard let top = find(role: "MenuBarItem", label: f[1], in: bar as! AXUIElement, exact: true),
              let item = find(role: "MenuItem", label: f[2], in: top, exact: true) else { return "NOT FOUND" }
        return "menuPress=\(AXUIElementPerformAction(item, kAXPressAction as CFString).rawValue)"
    case "keys":
        let src = CGEventSource(stateID: .privateState)
        for ch in f[1].utf16 {
            var c = ch
            for down in [true, false] {
                let ev = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: down)!
                ev.keyboardSetUnicodeString(stringLength: 1, unicodeString: &c)
                ev.postToPid(pid)
            }
        }
        return "posted \(f[1].count) chars"
    case "sleep":
        Thread.sleep(forTimeInterval: Double(f[1]) ?? 1)
        return "slept"
    default:
        return "unknown step"
    }
}

for step in args.dropFirst() {
    let before = observe()
    let t0 = Date()
    let result = runStep(step)
    let ms = Int(Date().timeIntervalSince(t0) * 1000)
    Thread.sleep(forTimeInterval: 0.3)
    let after = observe()
    let stolen = before.frontmost != after.frontmost ? " FOCUS-CHANGED" : ""
    let moved = before.mouse != after.mouse ? " MOUSE-MOVED" : ""
    print("[\(step)] \(result) \(ms)ms | before \(before) | after \(after)\(stolen)\(moved)")
}
