// PoC holder: a regular AppKit app with one window and nothing to operate. It stands in for "the app the user
// was in" in the front-app restore check: bring it to the front, let Picky's executor click the fixture, and see
// whether the holder is front again. Never activates itself; the launcher activates it from outside.

import AppKit

final class Holder: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    func applicationDidFinishLaunching(_ n: Notification) {
        window = NSWindow(contentRect: NSRect(x: 40, y: 400, width: 300, height: 120),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "AXPOC Holder"
        window.contentView = NSTextField(labelWithString: "holder")
        window.orderFrontRegardless()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = Holder()
app.delegate = delegate
app.run()
