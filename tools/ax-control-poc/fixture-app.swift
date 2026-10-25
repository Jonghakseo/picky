// PoC fixture: a regular AppKit app that never activates itself.
// The one exception is the "Come forward" button, which calls NSApp.activate(ignoringOtherApps: true) when
// pressed, to stand in for an app that pulls itself to the front after Picky's input (the front-app restore check).
// Window 1 has native controls, window 2 hosts fixture.html in WKWebView.
// It prints a state line whenever anything changes so the controller can
// verify that AX actions really took effect inside a background app.

import AppKit
import WebKit

final class Fixture: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var webWindow: NSWindow!
    let counterLabel = NSTextField(labelWithString: "count=0")
    let nameField = NSTextField(string: "")
    let agree = NSButton(checkboxWithTitle: "Agree", target: nil, action: nil)
    let plan = NSPopUpButton(frame: .zero, pullsDown: false)
    var count = 0
    var menuHits = 0
    var lastState = ""

    func applicationDidFinishLaunching(_ n: Notification) {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu(); appItem.submenu = appMenu
        appMenu.addItem(NSMenuItem(title: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        let fxItem = NSMenuItem(title: "Fixture", action: nil, keyEquivalent: ""); main.addItem(fxItem)
        let fx = NSMenu(title: "Fixture"); fxItem.submenu = fx
        let doIt = NSMenuItem(title: "Do Thing", action: #selector(menuThing), keyEquivalent: "")
        doIt.target = self
        fx.addItem(doIt)
        NSApp.mainMenu = main

        window = NSWindow(contentRect: NSRect(x: 40, y: 80, width: 360, height: 240),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "AXPOC Native"
        let button = NSButton(title: "Increment", target: self, action: #selector(bump))
        button.setAccessibilityIdentifier("inc")
        nameField.placeholderString = "Name"
        nameField.setAccessibilityIdentifier("name")
        plan.addItems(withTitles: ["Free", "Pro"])
        plan.setAccessibilityLabel("Plan")
        let forward = NSButton(title: "Come forward", target: self, action: #selector(comeForward))
        let stack = NSStackView(views: [counterLabel, button, nameField, agree, plan, forward])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        window.contentView = stack
        window.orderFrontRegardless()

        webWindow = NSWindow(contentRect: NSRect(x: 420, y: 80, width: 520, height: 320),
                             styleMask: [.titled, .closable], backing: .buffered, defer: false)
        webWindow.title = "AXPOC Web"
        let web = WKWebView(frame: webWindow.contentView!.bounds)
        web.autoresizingMask = [.width, .height]
        let html = URL(fileURLWithPath: CommandLine.arguments[1])
        web.loadFileURL(html, allowingReadAccessTo: html.deletingLastPathComponent())
        webWindow.contentView = web
        webWindow.orderFrontRegardless()

        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                let s = "native count=\(self.count) name=\(self.nameField.stringValue) agree=\(self.agree.state == .on) plan=\(self.plan.titleOfSelectedItem ?? "") menu=\(self.menuHits) web=\(web.title ?? "") active=\(NSApp.isActive)"
                if s != self.lastState { self.lastState = s; print(s); fflush(stdout) }
            }
        }
    }

    @objc func bump() { count += 1; counterLabel.stringValue = "count=\(count)" }
    @objc func comeForward() { NSApp.activate(ignoringOtherApps: true) }
    @objc func menuThing() { menuHits += 1 }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = Fixture()
app.delegate = delegate
app.run()
