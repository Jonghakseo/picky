// Read-only: which window of a process holds key and main focus as accessibility reports it, which element is
// focused there (role, value, selection), whether the app counts as active, and the keyboard input source the
// user has selected. One JSON line. engine-check.py calls it before and after every step.
//
// Usage: focus-probe <pid>

import AppKit
import ApplicationServices
import Carbon

guard CommandLine.arguments.count > 1, let pid = pid_t(CommandLine.arguments[1]) else { exit(2) }
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 1.0)

func attr(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func element(_ value: AnyObject?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

var out: [String: Any] = ["trusted": AXIsProcessTrusted()]
if let window = element(attr(app, kAXFocusedWindowAttribute)) { out["focusedWindow"] = attr(window, kAXTitleAttribute) as? String ?? "" }
if let window = element(attr(app, kAXMainWindowAttribute)) { out["mainWindow"] = attr(window, kAXTitleAttribute) as? String ?? "" }
if let focused = element(attr(app, kAXFocusedUIElementAttribute)) {
    out["focusedRole"] = attr(focused, kAXRoleAttribute) as? String ?? ""
    out["focusedValue"] = attr(focused, kAXValueAttribute) as? String ?? ""
    if let range = attr(focused, kAXSelectedTextRangeAttribute), CFGetTypeID(range) == AXValueGetTypeID() {
        var selection = CFRange()
        if AXValueGetValue(range as! AXValue, .cfRange, &selection) { out["selection"] = [selection.location, selection.length] }
    }
}
let running = NSRunningApplication(processIdentifier: pid)
out["isActive"] = running?.isActive ?? false
out["isHidden"] = running?.isHidden ?? false
if let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
   let pointer = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) {
    out["inputSource"] = Unmanaged<CFString>.fromOpaque(pointer).takeUnretainedValue() as String
}
let data = try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
print(String(data: data, encoding: .utf8)!)
