import AppKit
import SwiftUI

@MainActor
final class GuideModel: ObservableObject {
    enum Phase { case ready, dragging, dropped, needsRestart }
    @Published var phase = Phase.ready
    /// False when no settings window was found: the panel then floats on its own.
    @Published var isAttached = true
    let permission: Permission
    var onBack: () -> Void = {}
    var onOpenSettings: () -> Void = {}
    var onRestart: () -> Void = {}
    var onDragEnded: (NSDragOperation) -> Void = { _ in }

    init(permission: Permission) { self.permission = permission }
}

/// Never becomes key and never activates the POC, so System Settings keeps its focus.
final class GuidePanel: NSPanel {
    static let size = CGSize(width: 440, height: 116)

    init(model: GuideModel) {
        super.init(
            contentRect: CGRect(origin: .zero, size: Self.size),
            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false
        )
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        animationBehavior = .none
        level = .normal
        collectionBehavior = [.fullScreenAuxiliary, .ignoresCycle]
        contentView = NSHostingView(rootView: GuideView(model: model))
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

struct GuideView: View {
    @ObservedObject var model: GuideModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var nudge = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Button(action: model.onBack) {
                    Image(systemName: "chevron.left").frame(width: 22, height: 22).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tr("Picky로 돌아가기", "Back to Picky"))
                if model.phase == .ready || model.phase == .dragging {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(.blue)
                        .offset(y: nudge ? -3 : 2)
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.6).repeatForever(), value: nudge)
                }
                Text(message).font(.system(size: 12, weight: .medium)).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if !model.isAttached {
                    Button(tr("설정 열기", "Open Settings"), action: model.onOpenSettings).controlSize(.small)
                }
                if model.phase == .needsRestart {
                    Button(tr("재시작", "Restart"), action: model.onRestart).controlSize(.small)
                }
            }
            AppTile(isLifted: model.phase == .dragging)
                .overlay(DragSource(model: model))
        }
        .padding(12)
        .frame(width: GuidePanel.size.width, height: GuidePanel.size.height)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(nsColor: .windowBackgroundColor)))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color.primary.opacity(0.14)))
        .onAppear { nudge = true }
    }

    private var message: String {
        switch model.phase {
        case .ready, .dragging:
            model.isAttached
                ? tr("아래 앱을 맨 위 목록으로 끌어다 놓으세요. 이미 있는 항목도 이렇게 켜집니다.",
                     "Drag the app below to the first list. This also turns on an entry that is off.")
                : tr("아래 앱을 시스템 설정의 목록으로 끌어다 놓으세요.",
                     "Drag the app below to the list in System Settings.")
        case .dropped: tr("시스템 설정에서 허용을 마치면 자동으로 돌아갑니다.", "Finish allowing it in System Settings. This closes by itself.")
        case .needsRestart: tr("아직 허용되지 않았습니다. 다시 끌어다 놓거나 앱을 재시작하세요.", "Not allowed yet. Drag it again, or restart the app.")
        }
    }
}

struct AppTile: View {
    var isLifted = false

    var body: some View {
        HStack(spacing: 10) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 28, height: 28)
            Text(appName).font(.system(size: 13, weight: .semibold))
            Spacer()
            Image(systemName: "hand.draw").foregroundStyle(.secondary)
        }
        .padding(.horizontal, 12)
        .frame(height: 44)
        .background(RoundedRectangle(cornerRadius: 9).fill(Color.primary.opacity(0.07)))
        .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Color.primary.opacity(0.12)))
        .opacity(isLifted ? 0.3 : 1)
    }
}

var appName: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "Picky" }

/// AppKit owns the drag because SwiftUI's `onDrag` does not report how the drop ended.
struct DragSource: NSViewRepresentable {
    let model: GuideModel

    func makeNSView(context: Context) -> DragSourceView { DragSourceView(model: model) }
    func updateNSView(_ view: DragSourceView, context: Context) {}
}

final class DragSourceView: NSView, NSDraggingSource {
    private let model: GuideModel
    private var pressed: NSEvent?

    init(model: GuideModel) {
        self.model = model
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityRole(.image)
        setAccessibilityLabel(tr("\(appName) 앱, 목록으로 끌어다 놓기", "\(appName) app, drag to the list"))
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func mouseDown(with event: NSEvent) { pressed = event }

    override func mouseDragged(with event: NSEvent) {
        guard let start = pressed,
              hypot(event.locationInWindow.x - start.locationInWindow.x, event.locationInWindow.y - start.locationInWindow.y) > 3
        else { return }
        pressed = nil
        // The payload is only the bundle's file URL, the same thing Finder hands over.
        let item = NSDraggingItem(pasteboardWriter: Bundle.main.bundleURL as NSURL)
        let tile = NSHostingView(rootView: AppTile().frame(width: bounds.width))
        tile.frame = bounds
        tile.layoutSubtreeIfNeeded()
        item.setDraggingFrame(bounds, contents: tile.snapshot())
        let session = beginDraggingSession(with: [item], event: start, source: self)
        session.animatesToStartingPositionsOnCancelOrFail = true
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? [.copy, .link, .generic] : []
    }

    func draggingSession(_ session: NSDraggingSession, willBeginAt screenPoint: NSPoint) {
        Log.write("drag began at \(screenPoint) payload=\(Bundle.main.bundleURL.path)")
        model.phase = .dragging
    }

    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        Log.write("drag ended at \(screenPoint) operation=\(operation.rawValue)")
        model.onDragEnded(operation)
    }
}

extension NSView {
    func snapshot() -> NSImage {
        let image = NSImage(size: bounds.size)
        if let bitmap = bitmapImageRepForCachingDisplay(in: bounds) {
            cacheDisplay(in: bounds, to: bitmap)
            image.addRepresentation(bitmap)
        }
        return image
    }
}
