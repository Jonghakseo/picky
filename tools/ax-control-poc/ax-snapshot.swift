// PoC: read-only Accessibility snapshot of a running app.
//
// Usage:
//   swift tools/ax-control-poc/ax-snapshot.swift <bundle-id> | --pid <pid> [--print] [--max-nodes N]
//        [--enable-web] [--menu] [--json]
//
// Walks the app's windows (and optionally its menu bar) through AX only and
// reports whether the tree is good enough to drive a DSL like
// [CLICK: role=button title="..."]: node count, wall time, actionable
// elements, how many of them carry a usable label, and settable text fields.
// --enable-web sets AXEnhancedUserInterface (Chromium/WebKit) and
// AXManualAccessibility (Electron) on the app element before walking, which is
// how assistive tools ask those apps to expose web content.
// The probe never performs actions; --enable-web is the only attribute write.

import AppKit
import ApplicationServices

struct Options {
    var bundleID = ""
    var pid: pid_t?
    var printTree = false
    var maxNodes = 6000
    var enableWeb = false
    var includeMenu = false
    var json = false
}

func parseOptions() -> Options {
    var o = Options()
    var args = Array(CommandLine.arguments.dropFirst())
    while !args.isEmpty {
        let a = args.removeFirst()
        switch a {
        case "--print": o.printTree = true
        case "--max-nodes": o.maxNodes = Int(args.removeFirst()) ?? o.maxNodes
        case "--enable-web": o.enableWeb = true
        case "--menu": o.includeMenu = true
        case "--json": o.json = true
        case "--pid": o.pid = pid_t(args.removeFirst())
        default: o.bundleID = a
        }
    }
    return o
}

let opts = parseOptions()
guard AXIsProcessTrusted() else {
    FileHandle.standardError.write("Accessibility permission missing for this process\n".data(using: .utf8)!)
    exit(2)
}
guard let app = opts.pid.flatMap({ NSRunningApplication(processIdentifier: $0) })
    ?? NSRunningApplication.runningApplications(withBundleIdentifier: opts.bundleID).first else {
    FileHandle.standardError.write("not running: \(opts.bundleID)\n".data(using: .utf8)!)
    exit(2)
}

let appElement = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(appElement, 0.5)

if opts.enableWeb {
    _ = AXUIElementSetAttributeValue(appElement, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    _ = AXUIElementSetAttributeValue(appElement, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    // Chromium builds its tree lazily after the flag flips.
    Thread.sleep(forTimeInterval: 1.0)
}

let attrNames = [
    kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
    kAXValueAttribute, kAXPlaceholderValueAttribute as String, kAXIdentifierAttribute,
    kAXPositionAttribute, kAXSizeAttribute, kAXEnabledAttribute, kAXChildrenAttribute,
    kAXHelpAttribute, kAXTitleUIElementAttribute, "AXDOMIdentifier",
] as [String]

struct Node {
    var ref: Int
    var depth: Int
    var role: String
    var subrole: String?
    var label: String?
    var labelSource: String?
    var value: String?
    var identifier: String?
    var frame: CGRect?
    var actions: [String]
    var valueSettable: Bool
    var enabled: Bool
}

func str(_ v: AnyObject?) -> String? {
    guard let v else { return nil }
    if let s = v as? String { return s.isEmpty ? nil : s }
    if let n = v as? NSNumber { return n.stringValue }
    if let a = v as? NSAttributedString { return a.string.isEmpty ? nil : a.string }
    return nil
}

func axValue<T>(_ v: AnyObject?, _ type: AXValueType, _ empty: T) -> T? {
    guard let v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var out = empty
    return AXValueGetValue(v as! AXValue, type, &out) ? out : nil
}

var nodes: [Node] = []
var errors: [String: Int] = [:]
var truncated = false
let actionableActions: Set<String> = ["AXPress", "AXConfirm", "AXPick", "AXShowMenu", "AXIncrement", "AXDecrement", "AXOpen"]
let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]

func walk(_ el: AXUIElement, depth: Int) {
    if nodes.count >= opts.maxNodes { truncated = true; return }
    var raw: CFArray?
    let err = AXUIElementCopyMultipleAttributeValues(el, attrNames as CFArray, [], &raw)
    guard err == .success, let values = raw as? [AnyObject] else {
        errors["copyMultiple:\(err.rawValue)", default: 0] += 1
        return
    }
    func at(_ i: Int) -> AnyObject? {
        let v = values[i]
        // Missing attributes come back as AXValue(kAXValueAXErrorType).
        if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError { return nil }
        return v
    }
    let role = str(at(0)) ?? "?"
    var label: String?
    var source: String?
    for (idx, name) in [(2, "title"), (3, "desc"), (5, "placeholder"), (11, "help")] {
        if let s = str(at(idx)) { label = s; source = name; break }
    }
    if label == nil, let t = at(12), CFGetTypeID(t) == AXUIElementGetTypeID() {
        var tv: AnyObject?
        if AXUIElementCopyAttributeValue(t as! AXUIElement, kAXValueAttribute as CFString, &tv) == .success,
           let s = str(tv) { label = s; source = "titleElement" }
    }
    let value = str(at(4))
    if label == nil, role == "AXStaticText" || role == "AXHeading", let value { label = value; source = "value" }
    var frame: CGRect?
    if let p: CGPoint = axValue(at(7), .cgPoint, .zero), let s: CGSize = axValue(at(8), .cgSize, .zero) {
        frame = CGRect(origin: p, size: s)
    }
    var actionNames: CFArray?
    AXUIElementCopyActionNames(el, &actionNames)
    let actions = (actionNames as? [String]) ?? []
    var settable = DarwinBoolean(false)
    if textRoles.contains(role) || role == "AXCheckBox" || role == "AXSlider" {
        AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable)
    }
    let identifier = str(at(6)) ?? str(at(13))
    nodes.append(Node(
        ref: nodes.count, depth: depth, role: role, subrole: str(at(1)), label: label,
        labelSource: source, value: value.map { String($0.prefix(60)) }, identifier: identifier,
        frame: frame, actions: actions, valueSettable: settable.boolValue,
        enabled: (at(9) as? Bool) ?? true))
    if let children = at(10) as? [AXUIElement] {
        for c in children { walk(c, depth: depth + 1) }
    }
}

let start = Date()
var windowsRaw: AnyObject?
AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &windowsRaw)
let windows = (windowsRaw as? [AXUIElement]) ?? []
for w in windows { walk(w, depth: 0) }
let windowElapsed = Date().timeIntervalSince(start)
let windowNodeCount = nodes.count
if opts.includeMenu {
    var mb: AnyObject?
    if AXUIElementCopyAttributeValue(appElement, kAXMenuBarAttribute as CFString, &mb) == .success, let mb {
        walk(mb as! AXUIElement, depth: 0)
    }
}
let elapsed = Date().timeIntervalSince(start)

// Interactable = has a press-like action or a settable value, is enabled, has a non-empty frame.
let interactable = nodes.filter {
    ($0.actions.contains { actionableActions.contains($0) } || $0.valueSettable)
        && $0.enabled && ($0.frame.map { $0.width > 0 && $0.height > 0 } ?? false)
}
let labeled = interactable.filter { $0.label != nil || $0.identifier != nil }
let textInputs = nodes.filter { textRoles.contains($0.role) }
let settableText = textInputs.filter { $0.valueSettable }
let webAreas = nodes.filter { $0.role == "AXWebArea" }.count
var roleHist: [String: Int] = [:]
for n in nodes { roleHist[n.role, default: 0] += 1 }

if opts.printTree {
    for n in nodes {
        let pad = String(repeating: "  ", count: min(n.depth, 30))
        let acts = n.actions.filter { actionableActions.contains($0) }
        var line = "\(pad)e\(n.ref) \(n.role.replacingOccurrences(of: "AX", with: ""))"
        if let l = n.label { line += " \"\(l.prefix(50))\"" }
        if let i = n.identifier { line += " #\(i.prefix(40))" }
        if !acts.isEmpty { line += " [\(acts.joined(separator: ","))]" }
        if n.valueSettable { line += " [settable]" }
        if let f = n.frame { line += " @\(Int(f.minX)),\(Int(f.minY)) \(Int(f.width))x\(Int(f.height))" }
        print(line)
    }
}

let topRoles = roleHist.sorted { $0.value > $1.value }.prefix(6).map { "\($0.key.replacingOccurrences(of: "AX", with: "")):\($0.value)" }
let summary: [String: Any] = [
    "app": opts.bundleID,
    "windows": windows.count,
    "nodes": nodes.count,
    "windowNodes": windowNodeCount,
    "truncated": truncated,
    "ms": Int(elapsed * 1000),
    "windowMs": Int(windowElapsed * 1000),
    "interactable": interactable.count,
    "labeledInteractable": labeled.count,
    "labelPct": interactable.isEmpty ? 0 : Int(Double(labeled.count) / Double(interactable.count) * 100),
    "textInputs": textInputs.count,
    "settableText": settableText.count,
    "webAreas": webAreas,
    "errors": errors,
    "topRoles": topRoles,
]
if opts.json {
    let data = try! JSONSerialization.data(withJSONObject: summary, options: [.sortedKeys])
    print(String(data: data, encoding: .utf8)!)
} else {
    print("== \(opts.bundleID) windows=\(windows.count) nodes=\(nodes.count)\(truncated ? "+" : "") \(Int(elapsed * 1000))ms interactable=\(interactable.count) labeled=\(labeled.count) text=\(settableText.count)/\(textInputs.count) web=\(webAreas) errors=\(errors) top=\(topRoles)")
}
