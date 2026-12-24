import AppKit
import SwiftUI

// What the extracted declarations need from the app.
enum DS {
    enum Spacing { static let space1: CGFloat = 4, space2: CGFloat = 8, space3: CGFloat = 12, space4: CGFloat = 16, sm: CGFloat = 8, md: CGFloat = 12 }
    enum CornerRadius { static let small: CGFloat = 6 }
    enum Animation { static let fast = 0.15 }
    enum Colors { static let accent = Color.blue }
}
enum PickyHUDTypography { enum Size { static let body: CGFloat = 13 } }

typealias Answer = [String: Any]
struct Generator {
    var state: UInt64
    mutating func next(_ upper: Int) -> Int {
        state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        return Int((state >> 33) % UInt64(upper))
    }
}
func out(_ value: CGFloat) -> Double { (Double(value) * 1e6).rounded() / 1e6 }
func out(_ point: CGPoint) -> [Double] { [out(point.x), out(point.y)] }
func out(_ rect: CGRect) -> [Double] { [out(rect.minX), out(rect.minY), out(rect.width), out(rect.height)] }
func out(_ path: PickyRoughPath) -> [[Double]] {
    path.commands.map { command in
        switch command {
        case .move(let to), .line(let to): out(to)
        case .curve(let to, let first, let second): out(to) + out(first) + out(second)
        case .close: []
        }
    }
}

// Strokes, in the page's coordinates.
let line = (CGPoint(x: 10, y: 20), CGPoint(x: 90, y: 80))
let commands: [PickyAgentAnnotationPathCommand] = [
    .move(CGPoint(x: 10, y: 20)), .line(CGPoint(x: 30, y: 40)),
    .cubic(to: CGPoint(x: 90, y: 100), control1: CGPoint(x: 50, y: 60), control2: CGPoint(x: 70, y: 80)),
]
let box = CGRect(x: 20, y: 30, width: 800, height: 50)
let strokes: Answer = [
    "line": ["save-button", "저장"].map { id in ["id": id, "paths": PickyAnnotationRoughGeometry.linePaths(id: id, start: line.0, end: line.1).map(out)] },
    "rect": ["ordered-rect"].map { id in ["id": id, "paths": PickyAnnotationRoughGeometry.rectanglePaths(id: id, rect: box).map(out)] },
    "path": ["trend"].map { id in ["id": id, "paths": PickyAnnotationRoughGeometry.pathPaths(id: id, commands: commands).map(out)] },
]

// Bubbles at pseudo-random places.
var random = Generator(state: 7)
let bubbles: [Answer] = (0..<60).map { index in
    let screen = CGSize(width: 300 + random.next(1600), height: 200 + random.next(1000))
    let cursor = CGPoint(x: random.next(Int(screen.width)), y: random.next(Int(screen.height)))
    let size = CGSize(width: 20 + random.next(420), height: 15 + random.next(220))
    let isActivity = index % 2 == 1
    let sides: [PickyCursorBubblePlacement.Side] = isActivity ? [.topRight, .topLeft, .bottomRight, .bottomLeft] : PickyCursorBubblePlacement.defaultSideOrder
    let placed = PickyCursorBubblePlacement.compute(cursorPosition: cursor, bubbleSize: size, screenSize: screen, sideOrder: sides)
    return ["screen": [screen.width, screen.height], "at": out(cursor), "size": [size.width, size.height], "isActivity": isActivity, "side": "\(placed.side)", "topLeft": out(placed.topLeading)]
}

// Labels. The view's functions take the display's global frame with y growing upward; the page's coordinates go in and come out.
let display = CGRect(x: -300, y: 120, width: 640, height: 400)
func global(_ point: CGPoint) -> CGPoint { CGPoint(x: display.minX + point.x, y: display.maxY - point.y) }
let labels: [Answer] = (0..<60).map { index in
    let a = CGPoint(x: random.next(640), y: random.next(400)), b = CGPoint(x: random.next(640), y: random.next(400))
    let size = CGSize(width: 30 + random.next(210), height: 21)
    let shape: PickyAnnotationOverlayShape = [.rect, .line, .path][index % 3]
    let rect = CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y))
    let annotation = PickyAgentAnnotation(
        id: "x", shape: shape, displayFrame: display, point: global(a), endPoint: global(b),
        rect: CGRect(origin: global(CGPoint(x: rect.minX, y: rect.maxY)), size: rect.size),
        pathCommands: [.move(global(a)), .line(global(b))], spotlight: true, label: "x")
    let centre = PickyAnnotationLabelGeometry.outlineAnchor(for: annotation, screenFrame: display, labelSize: size)!
    let hole = PickyAnnotationSpotlightMaskGeometry.holes(for: [annotation], screenFrame: display).first.map { hole -> [Double] in
        switch hole {
        case .roundedRect(let rect, let radius): out(rect) + [out(radius)]
        case .rect(let rect): out(rect) + [0]
        }
    }
    return ["shape": shape.rawValue, "from": out(a), "to": out(b), "label": [size.width, size.height], "centre": out(centre), "hole": hole ?? []]
}

// Cards and translations: the widths of the words come along, so the port is asked with the same ruler.
var widths: [String: Double] = [:]
func note(_ text: String, size: CGFloat, weight: NSFont.Weight = .regular) {
    let font = NSFont.systemFont(ofSize: size, weight: weight)
    for part in text.split(whereSeparator: { $0 == " " || $0 == "\n" }).map(String.init) + [" ", text] {
        widths["\(size) \(weight == .semibold ? 600 : 400) \(part)"] = Double((part as NSString).size(withAttributes: [.font: font]).width)
    }
}
let sentences = [
    "로그인", "결제 수단 관리", "계속하려면 로그인하세요",
    "이 금액은 부가세를 포함한 값이며 결제일 환율에 따라 최종 청구액이 달라질 수 있습니다",
    "첫째 문단\n둘째 문단\n셋째 문단\n넷째 문단", "The discount is  applied ten times.\n\nCheck the total before you pay.",
    String(repeating: "캐시된 문서를 다시 검사해서 바뀐 스키마를 반영해요. ", count: 17),
    "https://example.com/a/very/long/address/that/does/not/break/anywhere/and/runs/past/the/edge/of/a/narrow/card/on/a/small/display",
]
for sentence in sentences { note(sentence, size: 13) }
let cards: [Answer] = (0..<40).map { index in
    let screen = CGSize(width: [260, 600, 720, 1440][index % 4], height: [440, 300, 400, 900][index % 4])
    let items = (0..<(1 + random.next(5))).map { item in
        let width = CGFloat(40 + random.next(Int(screen.width) / 2)), height = CGFloat(14 + random.next(60))
        return PickyAnnotationTextItem(
            id: "\(item)", rect: CGRect(x: CGFloat(random.next(Int(screen.width - width))), y: CGFloat(random.next(Int(screen.height - height))), width: width, height: height),
            text: sentences[random.next(sentences.count)], visualStyle: .fallback)
    }
    let obstacles = (0..<random.next(3)).map { _ in CGRect(x: random.next(Int(screen.width) - 60), y: random.next(Int(screen.height) - 20), width: 60, height: 20) }
    let layouts = PickyAnnotationTextLayoutPolicy.layout(items, screenSize: screen, avoiding: obstacles)
    return ["screen": [screen.width, screen.height], "obstacles": obstacles.map(out), "items": items.map { item in
        let layout = layouts[item.id]!
        return ["rect": out(item.rect), "text": item.text, "frame": out(layout.frame), "from": out(layout.connectorStart), "to": out(layout.connectorEnd)] as Answer
    }]
}
let translations: [Answer] = (0..<40).map { index in
    let text = sentences[index % 6]
    let size = CGFloat(10 + random.next(14)), lines = 1 + random.next(3)
    let style = PickyReplaceTextStyle(
        background: .init(red: 1, green: 1, blue: 1), foreground: .init(red: 0, green: 0, blue: 0), fontSize: size, isSemibold: random.next(2) == 0,
        lineCount: lines, linePitch: lines > 1 ? size * 1.4 : nil, isCentered: lines == 1 && random.next(2) == 0,
        leadingRoom: CGFloat(random.next(60)), trailingRoom: CGFloat(random.next(200)))
    var step = size
    while step >= 7 { note(text, size: step, weight: style.isSemibold ? .semibold : .regular); step -= 0.5 }
    let rect = CGRect(x: 40, y: 30, width: 30 + random.next(300), height: 14 + random.next(80))
    let layout = PickyReplaceTextFitPolicy.layout(text: text, rect: rect, style: style)
    return ["text": text, "rect": out(rect), "fontSize": size, "isSemibold": style.isSemibold, "lineCount": lines, "linePitch": out(style.linePitch ?? 0), "isCentered": style.isCentered,
            "leadingRoom": out(style.leadingRoom), "trailingRoom": out(style.trailingRoom),
            "frame": out(layout.frame), "drawnSize": out(layout.fontSize), "lineSpacing": out(layout.lineSpacing), "isSingleLine": layout.isSingleLine]
}
var lineHeights: [String: Double] = [:]
for size in stride(from: CGFloat(7), through: 24, by: 0.5) {
    let font = NSFont.systemFont(ofSize: size)
    lineHeights["\(size)"] = Double(ceil(font.ascender - font.descender + font.leading))
}

// Springs and flights.
let springs: [Answer] = [(0.3, 0.65), (0.4, 0.6)].map { response, damping in
    let spring = Spring(response: response, dampingRatio: damping)
    return ["response": response, "damping": damping, "samples": stride(from: 0.0, through: 1.0, by: 0.05).map { time in
        [time, spring.value(target: 100, initialVelocity: 340, time: time), spring.velocity(target: 100, initialVelocity: 340, time: time)]
    }]
}
let flights = [0, 100, 280, 500, 1000, 1120, 3000].map { [Double($0), PickyPointerMotionPolicy.flightDuration(distance: CGFloat($0))] }

let answers: Answer = ["strokes": strokes, "bubbles": bubbles, "labels": labels, "cards": cards, "translations": translations, "widths": widths, "lineHeights": lineHeights, "springs": springs, "flights": flights]
FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: answers, options: [.sortedKeys, .withoutEscapingSlashes]))
print()
