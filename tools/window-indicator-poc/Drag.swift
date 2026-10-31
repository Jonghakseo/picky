import AppKit
import CoreGraphics

// drag <fromX> <fromY> <dx> <dy> <ms> <midCaptureOut> <x> <y> <w> <h>
// A real WindowServer drag on a title bar (CG points), with a ScreenCaptureKit shot half way. Puts the cursor back.
@main struct DragMain {
    static func main() {
        let a = CommandLine.arguments.dropFirst().map { $0 }
        let from = CGPoint(x: Double(a[0])!, y: Double(a[1])!)
        let delta = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
        let ms = Double(a[4])!
        let original = CGEvent(source: nil)?.location ?? from
        let source = CGEventSource(stateID: .hidSystemState)
        func post(_ type: CGEventType, _ p: CGPoint) {
            CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        }
        post(.mouseMoved, from); usleep(80_000)
        post(.leftMouseDown, from); usleep(80_000)
        let steps = max(2, Int(ms / 16))
        for i in 1...steps {
            let f = Double(i) / Double(steps)
            post(.leftMouseDragged, CGPoint(x: from.x + delta.x * f, y: from.y + delta.y * f))
            if i == steps / 2, a.count >= 10 {
                let p = Process()
                p.executableURL = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
                    .appendingPathComponent("capture")
                p.arguments = Array(a[5...9])
                try? p.run()
            }
            usleep(useconds_t(ms / Double(steps) * 1000))
        }
        post(.leftMouseUp, CGPoint(x: from.x + delta.x, y: from.y + delta.y)); usleep(150_000)
        CGWarpMouseCursorPosition(original)
    }
}
