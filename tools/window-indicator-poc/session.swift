import CoreGraphics
import Foundation
let d = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
print("screen locked:", d["CGSSessionScreenIsLocked"] ?? "absent", "onConsole:", d["kCGSSessionOnConsoleKey"] ?? "?")
var ids = [CGDirectDisplayID](repeating: 0, count: 8); var n: UInt32 = 0
CGGetOnlineDisplayList(8, &ids, &n)
for id in ids.prefix(Int(n)) { print("display", id, "asleep:", CGDisplayIsAsleep(id) != 0, "active:", CGDisplayIsActive(id) != 0) }
print("idle seconds:", CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!))
