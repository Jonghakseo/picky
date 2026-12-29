import AppKit
import SwiftUI

@MainActor
final class CardList: ObservableObject {
    @Published var granted: Set<Permission> = []
    @Published var active: Permission?
    @Published var note = ""
    let permissions = CommandLine.arguments.contains("--probe-all") ? Permission.allCases : Permission.supported
    let anchors = NSMapTable<NSString, NSView>.strongToWeakObjects()
    private let coordinator = GuideCoordinator()

    init() {
        refresh()
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
    }

    private func refresh() {
        let current = Set(permissions.filter(\.isGranted))
        guard current != granted else { return }
        Log.write("granted=\(current.map(\.rawValue).sorted())")
        granted = current
    }

    func request(_ permission: Permission) {
        guard active == nil, let anchor = anchors.object(forKey: permission.rawValue as NSString) else { return }
        note = ""
        let card = GuideCoordinator.Card(
            frame: { anchor.window?.convertToScreen(anchor.convert(anchor.bounds, to: nil)) ?? .zero },
            image: { [weak self] in
                let view = NSHostingView(rootView: PermissionCard(permission: permission, isGranted: self?.granted.contains(permission) == true || permission.isGranted, action: {}))
                view.frame = anchor.bounds
                view.layoutSubtreeIfNeeded()
                return view.snapshot()
            }
        )
        active = permission
        coordinator.start(permission, card: card) { [weak self] outcome in
            guard let self else { return }
            refresh()
            active = nil
            if outcome == .settingsClosed {
                note = tr("시스템 설정이 닫혔습니다. 다시 누르면 이어서 할 수 있습니다.", "System Settings was closed. Press the button to continue.")
            }
        }
    }
}

struct PermissionCard: View {
    let permission: Permission
    let isGranted: Bool
    let action: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: permission.symbol).font(.system(size: 18)).frame(width: 28)
            Text(permission.title).font(.system(size: 13, weight: .semibold))
            Spacer()
            if isGranted {
                Label(tr("허용됨", "Allowed"), systemImage: "checkmark.circle.fill").foregroundStyle(.green).font(.system(size: 12, weight: .medium))
            } else {
                Button(tr("허용하기", "Allow"), action: action)
            }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, minHeight: 60)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(nsColor: .controlBackgroundColor)))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color.primary.opacity(0.12)))
    }
}

/// Reports where a card is on screen without measuring SwiftUI geometry by hand.
struct Anchor: NSViewRepresentable {
    let permission: Permission
    let list: CardList

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        list.anchors.setObject(view, forKey: permission.rawValue as NSString)
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {}
}

struct ContentView: View {
    @ObservedObject var list: CardList

    var body: some View {
        VStack(spacing: 14) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 56, height: 56)
            Text(tr("Picky가 이 Mac에서 일하려면", "Let Picky work on this Mac")).font(.system(size: 18, weight: .bold))
            ForEach(list.permissions, id: \.self) { permission in
                ZStack {
                    if list.active == permission {
                        RoundedRectangle(cornerRadius: 14)
                            .strokeBorder(Color.secondary.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
                            .overlay(Text(tr("시스템 설정에서 마무리하세요", "Finish in System Settings")).font(.system(size: 12)).foregroundStyle(.secondary))
                    } else {
                        PermissionCard(permission: permission, isGranted: list.granted.contains(permission)) { list.request(permission) }
                    }
                }
                .frame(height: 60)
                .background(Anchor(permission: permission, list: list))
            }
            Text(list.note).font(.system(size: 11)).foregroundStyle(.secondary).frame(minHeight: 16)
        }
        .padding(24)
        .frame(width: 480)
        .task {
            // Starts a guide without a click, for a check that must not take the user's pointer.
            guard let name = UserDefaults.standard.string(forKey: "autostart"), let permission = Permission(rawValue: name) else { return }
            try? await Task.sleep(for: .seconds(1))
            list.request(permission)
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let version = ProcessInfo.processInfo.operatingSystemVersionString
        Log.write("launch pid=\(ProcessInfo.processInfo.processIdentifier) macOS=\(version) screens=\(NSScreen.screens.map(\.frame))")
        let window = NSWindow(contentRect: .zero, styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = appName
        window.contentView = NSHostingView(rootView: ContentView(list: CardList()))
        window.setContentSize(window.contentView!.fittingSize)
        window.isReleasedWhenClosed = false
        window.center()
        // "-display 2" opens on the third display, to check the flight between displays.
        let screens = NSScreen.screens
        if let index = UserDefaults.standard.string(forKey: "display").flatMap(Int.init), screens.indices.contains(index) {
            let area = screens[index].visibleFrame
            window.setFrameOrigin(CGPoint(x: area.midX - window.frame.width / 2, y: area.midY - window.frame.height / 2))
        }
        window.makeKeyAndOrderFront(nil)
        self.window = window
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

if CommandLine.arguments.contains("--preflight-once") {
    exit(CGPreflightScreenCaptureAccess() ? 0 : 1)
}
if CommandLine.arguments.contains("--probe-screen") {
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        let foreign = windows.filter { $0[kCGWindowOwnerPID as String] as? pid_t != getpid() && $0[kCGWindowName as String] != nil }
        let child = Process()
        child.executableURL = Bundle.main.executableURL
        child.arguments = ["--preflight-once"]
        try? child.run()
        child.waitUntilExit()
        Log.write("probe preflight=\(CGPreflightScreenCaptureAccess()) foreignTitles=\(foreign.count) \(foreign.prefix(4).map { $0[kCGWindowName as String] ?? "" }) child=\(child.terminationStatus == 0)")
    }
}

let delegate = AppDelegate()
let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
