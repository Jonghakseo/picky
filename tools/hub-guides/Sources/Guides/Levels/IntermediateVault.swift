// vault: keep an API token in the Vault, choose what happens before Picky uses it, then the two things the user sees when it
// is used: the countdown card in the corner and the question in the Pickle's conversation.
// The Hub page, the Add and detail dialogs, the corner card, and the conversation card are production views; the vault store
// is fed the Host's snapshot. The Add dialog keeps what is typed in its own state, so its fields are filled by typing into
// them in an offscreen window (`GuideInput`), the way a user fills them.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
extension IntermediateGuides {
    static var vaultGuide: GuideDefinition {
        GuideDefinition(id: "vault", steps: [
            .init(clip: vaultAddClip),
            .init(clip: vaultApprovalClip),
            .init(clip: vaultNoticeClip),
            .init(clip: vaultAskClip),
        ])
    }

    // MARK: Fixtures

    static var vaultTokenName: String { tr("지표 API", "Metrics API") }
    /// An invented service under the reserved `.example` domain.
    static let vaultTokenHost = "api.metrics.example"
    static var vaultTokenNote: String { tr("주간 지표 리포트를 만들 때", "For the weekly metrics report") }
    /// Typed into the token field, which shows it as dots; an obvious placeholder, not a token of any service.
    static let vaultTokenValue = "example-token-0000000000"
    static let vaultRequest = "GET api.metrics.example/v1/weekly"

    /// What the list holds before the token is added: a login the main agent asks before using, and a token Pickles use
    /// without asking.
    static var vaultExisting: [PickyVaultItem] {
        [
            PickyVaultItem(id: "wiki", name: tr("사내 위키", "Team wiki"), kind: .login,
                           target: PickyVaultTarget(hosts: ["wiki.example.com"], username: "me@example.com"),
                           subject: .main, approval: .ask, createdAt: StageClock.ago(40 * 86_400), lastUsedAt: StageClock.ago(2 * 86_400)),
            PickyVaultItem(id: "translate", name: tr("번역 API", "Translation API"),
                           target: PickyVaultTarget(hosts: ["api.translate.example"], header: "Authorization", prefix: "Bearer "),
                           subject: .pickle, approval: .direct, createdAt: StageClock.ago(25 * 86_400), lastUsedAt: StageClock.ago(3 * 3600)),
        ]
    }

    /// The token as the Host lists it once the Add dialog sent it: the form's defaults (both may use it, notify and use after
    /// 5 seconds) with what was typed.
    static func vaultMetrics(_ approval: PickyVaultApproval) -> PickyVaultItem {
        PickyVaultItem(id: "metrics", name: vaultTokenName,
                       target: PickyVaultTarget(hosts: [vaultTokenHost], header: "Authorization", prefix: "Bearer "),
                       subject: .both, approval: approval, notifySeconds: 5, createdAt: StageClock.ago(60), note: vaultTokenNote)
    }

    /// A store with `items` and a value in this Mac's (in-memory) Keychain for each, so no row reads "value missing".
    static func vaultStore(_ items: [PickyVaultItem]) async -> PickyVaultStore {
        let values = PickyVaultInMemoryValueStore()
        for item in items { try? values.write("value", itemID: item.id, slot: item.kind == .login ? .password : .token) }
        let store = PickyVaultStore(environment: .init(send: { _ in }, log: { _ in }, values: values))
        store.connectionStarted()
        store.apply(PickyVaultSnapshot(revision: 1, items: items, grants: [], notices: []))
        await store.settleForTesting()
        return store
    }

    // MARK: Layers

    /// Async: the Add dialog is typed into once it is in a window, and the Hub's modal host removes a dialog on a later turn.
    static func renderVaultLayers(hub: StageHubFixture) async throws {
        let modal = hub.dependencies.modalHost
        let before = await vaultStore(vaultExisting)
        modal.present(width: 560, accessibilityLabel: L10n.t("vault.add.title")) {
            PickyHubVaultAddDialog(store: before, startsAs: .token, onClose: {})
        }
        // The filled dialog from its top (the kind and the name) down to "Add": a mount for each scroll position.
        for step in 0...vaultScrollSteps {
            try await StageLayers.renderHubWindowMounted("vt-hub-add-\(step)", hub: hub, page: .vault, inWindow: true,
                                                         beforeCapture: { window, root in
                try await fillAddDialog(window: window, root: root, scrolled: Double(step) / Double(vaultScrollSteps))
            }) {
                PickyHubVaultContent(store: before, modalHost: modal)
            }
        }
        try await GuideStores.dismiss(modal)

        let added = await vaultStore(vaultExisting + [vaultMetrics(.notify)])
        try StageLayers.renderHubWindow("vt-hub-added", hub: hub, page: .vault, settle: true) {
            PickyHubVaultContent(store: added, modalHost: modal)
        }
        modal.present(width: 560, accessibilityLabel: vaultTokenName) {
            PickyHubVaultDetailDialog(store: added, itemID: "metrics", onClose: {}, preloadedUses: [])
        }
        try await StageLayers.renderHubWindowMounted("vt-hub-detail-notify", hub: hub, page: .vault, inWindow: true,
                                                     beforeCapture: { _, root in
            let menu = try notifyMenu(in: root)
            vaultNotifyMenu = GuideInput.frame(of: menu)
            vaultDetailTop = GuideInput.contentTop(containing: menu)
        }) {
            PickyHubVaultContent(store: added, modalHost: modal)
        }
        // The radio's choice as the Host answers it: the item now asks first.
        added.apply(PickyVaultSnapshot(revision: 2, items: vaultExisting + [vaultMetrics(.ask)], grants: [], notices: []))
        try await StageLayers.renderHubWindowMounted("vt-hub-detail-ask", hub: hub, page: .vault, inWindow: true) {
            PickyHubVaultContent(store: added, modalHost: modal)
        }
        try await GuideStores.dismiss(modal)
    }

    /// Types the token's name, value, destination, and purpose into the open Add dialog, then takes the cursor out of it so
    /// no field shows its focus ring. The form keeps the kind (API token) it opened on and its defaults.
    static func fillAddDialog(window: NSWindow, root: NSView, scrolled: Double) async throws {
        let fields = GuideInput.views(NSTextField.self, in: root).filter(\.isEditable)
        guard let name = fields.first(where: { GuideInput.placeholder($0) == "Linear API" }),
              let token = fields.first(where: { $0 is NSSecureTextField }) else {
            throw StageError.bitmap("vault add dialog: fields \(fields.map(GuideInput.placeholder))")
        }
        // The hosts box, then the purpose box (TextEditor), top to bottom.
        let boxes = GuideInput.views(NSTextView.self, in: root).filter { $0.isEditable && !$0.isFieldEditor }
        guard boxes.count == 2 else { throw StageError.bitmap("vault add dialog: \(boxes.count) text boxes") }
        try await GuideInput.type(vaultTokenName, into: name, window: window)
        try await GuideInput.type(vaultTokenValue, into: token, window: window)
        try await GuideInput.type(vaultTokenHost, into: boxes[0], window: window)
        try await GuideInput.type(vaultTokenNote, into: boxes[1], window: window)
        window.makeFirstResponder(nil)
        // The dialog is taller than the window, so the modal scrolls it; the user scrolls down to "Add".
        if let visible = GuideInput.scroll(containing: name, to: scrolled) { vaultAddVisible = visible }
    }

    /// The "Use after 5 seconds" menu under the selected "Notify, then use unless stopped" radio: an AppKit pop-up, so its
    /// place in the window can be read (the radios are SwiftUI).
    static func notifyMenu(in root: NSView) throws -> NSPopUpButton {
        let title = L10n.t("vault.approval.notify.after", PickyVaultDuration.text(5))
        guard let menu = GuideInput.views(NSPopUpButton.self, in: root).first(where: { $0.titleOfSelectedItem == title }) else {
            throw StageError.bitmap("vault detail: no “\(title)” menu")
        }
        return menu
    }

    /// Where the notify menu was drawn, in window points from the top-left, read while the layers render.
    static var vaultNotifyMenu: CGRect?
    /// Where the details dialog starts, in window points from the top, read while the layers render. It scrolls in the Hub's
    /// modal when it is taller than the window and is centered in it when it is not, which depends on how its text wraps.
    static var vaultDetailTop: CGFloat?

    static let vaultScrollSteps = 6
    /// The part of the Add dialog the modal shows, in window points from the top-left, read while the layers render.
    static var vaultAddVisible: CGRect?

    static func renderVaultHUDLayers() throws {
        // The corner card, every half second of its 5-second wait down to the last second left (at 0 the use goes ahead and
        // the card leaves). The card counts against the moment it is drawn.
        for step in 0...vaultNoticeSteps {
            let remaining = 5 - Double(step) * 0.5
            let now = Date()
            let notice = PickyVaultNotice(
                id: "n1", itemId: "metrics", itemName: vaultTokenName,
                requester: PickyVaultRequester(kind: .main, sessionId: "picky", label: "Picky"),
                target: vaultRequest, startedAt: now.addingTimeInterval(remaining - 5.05), firesAt: now.addingTimeInterval(remaining - 0.05))
            try StageLayers.render("vt-notice-\(step)") {
                PickyHUDVaultNoticePanelRoot(notices: [notice], onAction: { _, _ in })
                    .frame(width: PickyHUDVaultNoticePanelPolicy.panelWidth)
            }
        }
        try AdvLayers.renderReply("vt-reply", vaultReply)

        // A Pickle asks before it uses the token.
        let layout = PickyDockLayout(entries: ["login", "webhook", "copy", "report", "qa", "deps"].map { .session(id: $0) })
        try BeginnerFixtures.renderDock("vt-dock-ask", layout: layout, opened: "report", statuses: ["report": .waiting_for_input])
        try BeginnerFixtures.renderCard("vt-card-ask", BeginnerFixtures.store(try vaultAskSpec()))
    }

    static let vaultNoticeSteps = 9

    static var vaultReply: String {
        tr("이번 주 방문자는 12,480명, 지난주보다 8% 늘었어요.", "12,480 visitors this week, up 8% from last week.")
    }

    /// The Pickle that asks: the dock's weekly report, waiting for the answer to a `vaultUseApproval` question shaped as the
    /// daemon sends it (docs/vault-implementation.md 7.3).
    static func vaultAskSpec() throws -> BeginnerFixtures.SessionSpec {
        let title = tr("주간 지표 리포트", "Weekly report")
        let object: [String: Any] = [
            "id": "vq", "sessionId": "report", "method": "askUserQuestion",
            "title": "Use \(vaultTokenName)?", "createdAt": ISO8601DateFormatter().string(from: StageClock.ago(8)),
            "questions": [["id": "scope", "type": "radio", "options": ["once", "session", "always"].map { ["value": $0, "label": $0] }]],
            "presentation": ["code": "vaultUseApproval", "params": [
                "item": vaultTokenName, "requesterKind": "pickle", "requesterLabel": title, "target": vaultRequest,
                "scopes": ["once", "session", "always"],
            ] as [String: Any]],
        ]
        let request = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyExtensionUiRequest.self, from: try JSONSerialization.data(withJSONObject: object))
            .localizedForDisplay()
        let F = StageFixtures.self
        // The request and the question it led to; the card is as tall as the stage allows, and with more above it the
        // question's buttons would sit under the composer.
        let messages = [
            F.message("u1", .userText, ago: 120, tr("이번 주 지표로 리포트 만들어 줘", "Make this week's metrics report")),
            PickySessionMessage(id: "vq", kind: .agentQuestion, createdAt: StageClock.ago(8), originatedBy: nil, text: nil,
                                question: request, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil),
        ]
        return .init(id: "report", title: title, status: .waiting_for_input,
                     summary: tr("인증 정보 사용 허락을 기다려요", "Waiting for permission to use a credential"),
                     messages: messages, pendingRequest: request)
    }

    // MARK: Clips

    /// The whole Hub window, whatever its height, with 15 points of desktop above and below it.
    static var vaultHubCamera: Camera {
        let size = PickyHubTheme.Layout.defaultWindowSize
        return Camera(zoom: DesktopState.size.height / (size.height + 30), focus: CGPoint(x: AdvancedGuides.hubOrigin.x + size.width / 2, y: AdvancedGuides.hubOrigin.y + size.height / 2))
    }

    /// The details dialog from its title down to the Before use choices, measured from the dialog's top (24 points into the
    /// window when it scrolls).
    static var vaultDetailCamera: Camera {
        let top = vaultDetailTop ?? 24
        return Camera(zoom: 1.5, focus: CGPoint(x: AdvancedGuides.hubOrigin.x + PickyHubTheme.Layout.defaultWindowSize.width / 2,
                                                y: AdvancedGuides.hubOrigin.y + top + 301))
    }

    /// The dialog's Add button, from the bottom-right of the part of the dialog the modal shows once scrolled to the end
    /// (measured on `vt-hub-add-6`: the button spans 723–770 × 643–676 against a corner at 790 × 696; the pointer rests right of its label).
    static var vaultAddButton: CGPoint {
        // The modal's scroll view keeps 24 points above and below it in the window.
        let visible = vaultAddVisible ?? CGRect(x: 230, y: 24, width: 560, height: PickyHubTheme.Layout.defaultWindowSize.height - 48)
        return CGPoint(x: AdvancedGuides.hubOrigin.x + visible.maxX - 38, y: AdvancedGuides.hubOrigin.y + visible.maxY - 33)
    }

    /// The "Ask before use" radio, the next row under the notify menu: on `vt-hub-detail-notify` the menu starts at x 382 and
    /// ends at y 514 (Korean; 544 in English, whose descriptions wrap longer), and the radio's circle is centered at x 365,
    /// 22 pt below it in both languages.
    static var vaultAskRadio: CGPoint {
        let menu = vaultNotifyMenu ?? CGRect(x: 382, y: 484, width: 114, height: 30)
        return CGPoint(x: AdvancedGuides.hubOrigin.x + menu.minX - 17, y: AdvancedGuides.hubOrigin.y + menu.maxY + 22)
    }

    static func vaultHub(_ layer: String, from previous: String? = nil, mix: Double = 1) -> DesktopState {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.dock = "bg-al-none"
        var windows: [StageOverlay] = []
        if let previous, mix < 1 { windows.append(StageOverlay(name: previous, origin: AdvancedGuides.hubOrigin)) }
        windows.append(StageOverlay(name: layer, origin: AdvancedGuides.hubOrigin, opacity: previous == nil ? 1 : mix))
        s.windows = windows
        return s
    }

    /// The filled Add dialog: it scrolls from its top (the API token kind and the name) down to "Add", the pointer clicks
    /// it, the dialog closes, and the token is in the list.
    static let vaultAddClip = GuideClip(duration: 7.0) { t in
        let scroll = easeInOut(prog(t, 1.0, 1.2))
        var s = vaultHub("vt-hub-add-\(Int((scroll * Double(vaultScrollSteps)).rounded()))")
        if t >= 3.5 { s = vaultHub("vt-hub-added", from: "vt-hub-add-\(vaultScrollSteps)", mix: easeOut(prog(t, 3.5, 0.3))) }
        let rest = CGPoint(x: vaultAddButton.x - 180, y: vaultAddButton.y - 260)
        s.cursor = pointerPath(t, from: rest, to: vaultAddButton, start: 2.3, duration: 0.9)
        if t >= 3.3 && t < 3.75 { s.clickRipple = (vaultAddButton, prog(t, 3.3, 0.45)) }
        return GuideFrame(desktop: s, camera: vaultHubCamera)
    }

    /// The token's details: "Notify, then use unless stopped" is chosen; a click on "Ask before use" changes it.
    static let vaultApprovalClip = GuideClip(duration: 5.6) { t in
        var s = vaultHub("vt-hub-detail-notify")
        if t >= 2.0 { s = vaultHub("vt-hub-detail-ask", from: "vt-hub-detail-notify", mix: easeOut(prog(t, 2.0, 0.2))) }
        let start = CGPoint(x: vaultAskRadio.x + 260, y: vaultAskRadio.y + 40)
        s.cursor = pointerPath(t, from: start, to: vaultAskRadio, start: 0.5, duration: 1.0)
        if t >= 1.8 && t < 2.25 { s.clickRipple = (vaultAskRadio, prog(t, 1.8, 0.45)) }
        return GuideFrame(desktop: s, camera: vaultDetailCamera)
    }

    /// Where a corner card's panel (`layer`, inset included) sits: `PickyHUDAlarmPanelLayout.panelFrame` on the stage's
    /// screen, the top-right corner under the 26-pt menu bar. The Vault and Chrome auto-allow cards share that corner.
    static func cornerPanelOrigin(_ layer: String) -> CGPoint {
        let size = StageLayers.load(layer).size
        let frame = PickyHUDAlarmPanelLayout.panelFrame(
            visibleFrame: CGRect(x: 0, y: 0, width: DesktopState.size.width, height: DesktopState.size.height - 26),
            panelSize: size)
        // AppKit's y runs up from the bottom; the stage's runs down from the top.
        return CGPoint(x: frame.minX, y: DesktopState.size.height - frame.maxY)
    }

    static var vaultNoticeOrigin: CGPoint { cornerPanelOrigin("vt-notice-0") }

    /// Picky works on a request; the card counts down in the corner, and when the time is up the token is used and the answer
    /// arrives.
    static let vaultNoticeClip = GuideClip(duration: 8.0) { t in
        var s = DesktopState()
        s.showBrowser = false
        s.dock = "bg-al-none"
        s.cursor = CGPoint(x: 1060, y: 320)
        s.mascotTime = t
        let used = 5.7
        s.mascot = t < used + 0.3 ? .processing : .responding
        if t < used + 0.2 { s.chips = "chips-thinking"; s.chipsOpacity = 1 - prog(t, used, 0.2) }
        if t >= 0.4 && t < used + 0.3 {
            let step = min(vaultNoticeSteps, max(0, Int(((t - 0.6) / 0.5).rounded(.down)) + (t >= 0.6 ? 1 : 0)))
            let appear = easeOut(prog(t, 0.4, 0.25))
            let leave = prog(t, used, 0.25)
            s.aboveHUD = [StageOverlay(name: "vt-notice-\(step)", origin: CGPoint(x: vaultNoticeOrigin.x + 24 * (1 - appear), y: vaultNoticeOrigin.y),
                                       opacity: appear * (1 - leave))]
        }
        if t >= used + 0.3 { s.reply = prefixLayer("vt-reply", vaultReply, words: true, prog(t, used + 0.3, 1.2)) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: 1150, y: 281)))
    }

    /// The Pickle's question in its conversation, with the pointer on Allow. Measured on `vt-card-ask` in card-local points:
    /// the button spans x 323–368 in Korean (311–368 in English) and y 442–467 in Korean, 471–496 in English, whose question
    /// wraps one line longer. The pointer rests right of its label, a little below the middle.
    static var vaultAllowButton: CGPoint {
        CGPoint(x: DesktopState.cardOrigin.x + 354, y: DesktopState.cardOrigin.y + (StageLang.isEnglish ? 487 : 458))
    }

    static let vaultAskClip = GuideClip.still {
        var s = BeginnerGuides.blank(dock: "vt-dock-ask")
        s.card = "vt-card-ask"
        s.cursor = vaultAllowButton
        return GuideFrame(desktop: s, camera: BeginnerGuides.cardCamera)
    }
}
