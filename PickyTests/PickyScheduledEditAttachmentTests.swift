//
//  PickyScheduledEditAttachmentTests.swift
//  PickyTests
//
//  Files added while a waiting message is edited, through the real composer:
//  the row's edit action, a dropped file, and Return in the native editor.
//

import AppKit
import Foundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyScheduledEditAttachmentTests {
    enum Waiting: CaseIterable {
        case followUp, held, timed

        var commandType: PickyCommandType { self == .timed ? .editScheduledMessage : .editQueuedFollowUp }
    }

    /// Saved, the message carries the file the way a send does, and the composer holds what it held before the edit.
    @Test(arguments: Waiting.allCases)
    func aFileAddedWhileEditingIsSavedWithTheMessageAndLeavesTheComposer(_ waiting: Waiting) async throws {
        let composer = try Composer(waiting: waiting, draft: "my draft", files: ["mine.png"])
        defer { composer.close() }
        let added = try composer.makeImage("added.png")

        try await composer.beginEdit()
        try await composer.waitUntil { composer.attachmentPaths.isEmpty }
        try await composer.drop(added)
        composer.press(.return)
        try await composer.waitUntil { composer.edits.count == 1 }

        #expect(composer.edits.map(\.type) == [waiting.commandType])
        #expect(composer.edits.first?.text == "inspect this\n\(added)")
        try await composer.waitUntil { composer.holds("my draft", ["mine.png"]) }
        #expect(composer.sends.isEmpty)
    }

    @Test func anEditLeftWithOnlyAFileIsSaved() async throws {
        let composer = try Composer(waiting: .followUp)
        defer { composer.close() }
        let added = try composer.makeImage("added.png")

        try await composer.beginEdit()
        composer.type("")
        try await composer.drop(added)
        composer.press(.return)

        try await composer.waitUntil { composer.edits.map(\.text) == [added] && composer.holds("", []) }
    }

    @Test func cancellingAnEditDropsItsFileAndBringsTheDraftBack() async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft", files: ["mine.png"])
        defer { composer.close() }

        try await composer.beginEdit()
        try await composer.drop(composer.makeImage("added.png"))
        composer.press(.escape)

        try await composer.waitUntil { composer.holds("my draft", ["mine.png"]) }
        #expect(composer.edits.isEmpty)
    }

    @Test func aRefusedSaveKeepsTheEditAndTheNextReturnSavesItAgain() async throws {
        let composer = try Composer(waiting: .timed, draft: "my draft", files: ["mine.png"])
        defer { composer.close() }
        composer.client.sendAwaitingErrorResult = PickyErrorEvent(code: "delayRejected", message: "no", commandId: nil)

        try await composer.beginEdit()
        composer.type("changed")
        try await composer.drop(composer.makeImage("added.png"))
        composer.press(.return)
        try await composer.waitUntil { composer.edits.count == 1 && composer.holds("changed", ["added.png"]) }

        composer.client.sendAwaitingErrorResult = nil
        composer.press(.return)
        try await composer.waitUntil { composer.edits.count == 2 && composer.holds("my draft", ["mine.png"]) }
        #expect(composer.edits[0].text == composer.edits[1].text)
        #expect(composer.sends.isEmpty)
    }

    /// The unchanged words were sent, so only the file is left to send.
    @Test(arguments: [("inspect this", "my draft"), ("changed", "changed\n\nmy draft")])
    func aMessageSentDuringItsEditLeavesOnlyWhatWasNotSent(typed: String, left: String) async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft", files: ["mine.png"])
        defer { composer.close() }

        try await composer.beginEdit()
        composer.type(typed)
        try await composer.drop(composer.makeImage("added.png"))
        composer.setWaiting(nil)

        try await composer.waitUntil { composer.holds(left, ["added.png", "mine.png"]) }
        #expect(composer.edits.isEmpty)
    }

    /// The refusal comes after the row is gone, so there is no later list change to end the edit.
    @Test func aMessageSentWhileItsSaveIsOnTheWayEndsTheEdit() async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft")
        defer { composer.close() }
        composer.client.sendAwaitingErrorResult = PickyErrorEvent(code: "queueItemNotFound", message: "gone", commandId: nil)
        let gate = Gate()
        composer.client.beforeSend = { if $0.type == .editQueuedFollowUp { await gate.wait() } }

        try await composer.beginEdit()
        try await composer.drop(composer.makeImage("added.png"))
        composer.press(.return)
        try await composer.waitUntil { composer.holds("my draft", []) }
        composer.setWaiting(nil)
        try await composer.settle()
        gate.open()

        try await composer.waitUntil { composer.holds("my draft", ["added.png"]) }
        #expect(composer.model.composerScheduledEdit(for: "pickle-a") == nil)
    }

    @Test func closingTheCardDuringAnEditLosesNeitherTheEditNorTheDraft() async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft", files: ["mine.png"])
        defer { composer.close() }

        try await composer.beginEdit()
        let added = try composer.makeImage("added.png")
        try await composer.drop(added)
        try await composer.remount()
        try await composer.waitUntil { composer.holds("inspect this", ["added.png"]) }
        composer.press(.return)

        try await composer.waitUntil { composer.edits.count == 1 && composer.holds("my draft", ["mine.png"]) }
        #expect(composer.edits.first?.text == "inspect this\n\(added)")
        #expect(composer.sends.isEmpty)
    }

    @Test func aMessageSentWhileTheCardIsClosedLeavesItsUnsentFileInTheDraft() async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft", files: ["mine.png"])
        defer { composer.close() }

        try await composer.beginEdit()
        try await composer.drop(composer.makeImage("added.png"))
        try await composer.remount { composer.setWaiting(nil) }

        try await composer.waitUntil { composer.holds("my draft", ["added.png", "mine.png"]) }
    }

    /// The message still waits, so the edit goes on: as a plain draft, the next Return would send it a second time.
    @Test func aSaveRefusedAfterTheCardClosedIsAnEditAgainWhenItOpens() async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft", files: ["mine.png"])
        defer { composer.close() }
        let gate = composer.holdEdits(answer: "queueItemBeingSent")

        try await composer.beginEdit()
        try await composer.drop(composer.makeImage("added.png"))
        composer.press(.return)
        try await composer.waitUntil { composer.holds("my draft", ["mine.png"]) }
        try await composer.remount { gate.open() }
        try await composer.waitUntil { composer.holds("inspect this", ["added.png"]) }
        composer.client.sendAwaitingErrorResult = nil
        composer.press(.return)

        try await composer.waitUntil { composer.edits.count == 2 && composer.holds("my draft", ["mine.png"]) }
        #expect(composer.sends.isEmpty)
    }

    @Test func aMessageSentDuringASaveAfterTheCardClosedLeavesOnlyItsFile() async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft")
        defer { composer.close() }
        let gate = composer.holdEdits(answer: "queueItemNotFound")

        try await composer.beginEdit()
        try await composer.drop(composer.makeImage("added.png"))
        composer.press(.return)
        try await composer.waitUntil { composer.holds("my draft", []) }
        try await composer.remount {
            composer.setWaiting(nil)
            gate.open()
        }

        try await composer.waitUntil { composer.holds("my draft", ["added.png"]) }
    }

    /// No answer is not a refusal: the message may have gone out with the edit, so nothing may claim that it did not.
    @Test func aMessageSentAfterASaveWithoutAnAnswerKeepsTheWholeEdit() async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft")
        defer { composer.close() }
        composer.client.sendAwaitingErrorFailure = URLError(.timedOut)

        try await composer.beginEdit()
        try await composer.drop(composer.makeImage("added.png"))
        composer.press(.return)
        try await composer.waitUntil { composer.edits.count == 1 && composer.holds("inspect this", ["added.png"]) }
        #expect(composer.model.composerScheduledEdit(for: "pickle-a")?.isUnconfirmed == true)
        composer.setWaiting(nil)

        try await composer.waitUntil { composer.holds("inspect this\n\nmy draft", ["added.png"]) }
    }

    /// The card is open again before the answer, so the old composer's late verdict reaches one that saw the message go.
    @Test(arguments: [Waiting.followUp, .timed])
    func anEditComingBackAfterItsMessageLeftTheListEnds(_ waiting: Waiting) async throws {
        let composer = try Composer(waiting: waiting, draft: "my draft")
        defer { composer.close() }
        composer.client.sendAwaitingErrorFailure = URLError(.timedOut)
        let gate = Gate()
        composer.client.beforeSend = { if $0.type == waiting.commandType { await gate.wait() } }

        try await composer.beginEdit()
        try await composer.drop(composer.makeImage("added.png"))
        composer.press(.return)
        try await composer.waitUntil { composer.holds("my draft", []) }
        try await composer.remount { composer.setWaiting(nil) }
        gate.open()

        try await composer.waitUntil { composer.holds("inspect this\n\nmy draft", ["added.png"]) }
        #expect(composer.model.composerScheduledEdit(for: "pickle-a") == nil)
    }

    /// The failed message belongs to the draft, not to the waiting message on screen.
    @Test func aSendThatFailsDuringAnEditWaitsWithTheDraft() async throws {
        let composer = try Composer(waiting: .followUp, draft: "failed words")
        defer { composer.close() }
        let failed = try composer.makeImage("failed.png")
        let gate = Gate()
        composer.client.beforeSend = { if $0.type == .steer { await gate.wait() } }
        composer.client.sendAwaitingErrorResult = PickyErrorEvent(code: "runtimeUnavailable", message: "no", commandId: nil)

        try await composer.drop(failed)
        composer.press(.return)
        try await composer.waitUntil { composer.holds("", []) }
        try await composer.beginEdit()
        gate.open()
        try await composer.waitUntil { composer.sends.count == 1 }
        try await composer.settle()
        #expect(composer.holds("inspect this", []))
        composer.press(.escape)

        try await composer.waitUntil { composer.holds("failed words", ["failed.png"]) }
    }

    /// Nothing runs at a crash, so what is stored at any moment of an edit has to be enough for the next launch.
    @Test(arguments: [("inspect this", "my draft"), ("changed", "changed\n\nmy draft")])
    func aCrashDuringAnEditLeavesTheDraftAndWhatTheEditAdded(typed: String, left: String) async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft", files: ["mine.png"])
        defer { composer.close() }

        try await composer.beginEdit()
        let atStart = composer.relaunched()
        #expect(atStart.text == "my draft")
        #expect(atStart.files == ["mine.png"])

        try await composer.restartEdit()
        composer.type(typed)
        try await composer.drop(composer.makeImage("added.png"))
        try await Task.sleep(for: .milliseconds(700)) // typed text is stored after a pause
        let later = composer.relaunched()
        #expect(later.text == left)
        #expect(later.files == ["added.png", "mine.png"])
        // Recovered once, not again at the launch after that.
        #expect(composer.relaunched() == later)
    }

    @Test func quittingDuringAnEditSavesTheDraftAndWhatTheEditAdded() async throws {
        let composer = try Composer(waiting: .followUp, draft: "my draft", files: ["mine.png"])
        defer { composer.close() }

        try await composer.beginEdit()
        try await composer.drop(composer.makeImage("added.png"))
        composer.model.composerDraftController.saveForQuit()
        try await composer.remount()

        #expect(composer.model.persistedComposerDraft(for: "pickle-a") == "my draft")
        #expect(composer.attachmentPaths.map { ($0 as NSString).lastPathComponent } == ["added.png", "mine.png"])
    }
}

@MainActor
private final class Gate {
    private var isOpen = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    func open() {
        isOpen = true
        waiting.forEach { $0.resume() }
        waiting = []
    }
}

/// The composer of one Pickle that has one waiting message, hosted offscreen.
@MainActor
private final class Composer {
    static let rowID = "row-1"
    static let original = "inspect this"

    let client = FakePickyAgentClient()
    let model: PickySessionListViewModel
    let queueStore = PickySessionQueueStore()
    private let suite = "PickyScheduledEdit-\(UUID().uuidString)"
    private let draftStore: PickyUserDefaultsComposerDraftStore
    private let attachmentStore: PickyUserDefaultsComposerAttachmentDraftStore
    private let directory: URL
    private let dropped = Dropped()
    private let window: NSWindow
    private var host: NSHostingView<Root>
    private let metaStore = PickySessionMetaStore()

    @Observable final class Dropped { var paths: [String] = [] }

    struct Root: View {
        @Bindable var dropped: Dropped
        let metaStore: PickySessionMetaStore
        let queueStore: PickySessionQueueStore
        let model: PickySessionListViewModel
        var isOpen = true

        @ViewBuilder var body: some View {
            if isOpen { composer }
        }

        private var composer: some View {
            PickyConversationComposerView(
                metaStore: metaStore, conversationStore: PickyConversationStore(), queueStore: queueStore,
                viewModel: model, droppedFilePaths: $dropped.paths
            )
            .frame(width: 560, height: 400, alignment: .bottom)
        }
    }

    init(waiting: PickyScheduledEditAttachmentTests.Waiting, draft: String = "", files: [String] = []) throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(suite)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let defaults = try #require(UserDefaults(suiteName: suite))
        draftStore = PickyUserDefaultsComposerDraftStore(defaults: defaults)
        attachmentStore = PickyUserDefaultsComposerAttachmentDraftStore(defaults: defaults)
        model = PickySessionListViewModel(
            client: client, notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore,
            composerAttachmentDraftStore: attachmentStore
        )
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        metaStore.replace(PickySessionMetadata(card: .fromAgentSession(PickyAgentSession(
            id: "pickle-a", title: "Edit test", status: .running, cwd: "/tmp/picky",
            createdAt: date, updatedAt: date, logs: [], tools: [], artifacts: [], changedFiles: []))))
        host = NSHostingView(rootView: Root(dropped: dropped, metaStore: metaStore, queueStore: queueStore, model: model))
        host.frame = NSRect(x: 0, y: 0, width: 560, height: 400)
        window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        setWaiting(waiting)
        model.updateComposerDraft(draft, sessionID: "pickle-a")
        model.updateComposerAttachmentPaths(try files.map(makeImage), sessionID: "pickle-a")
        Self.setAccessibilityTree(true)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
    }

    func close() {
        window.contentView = nil
        window.close()
        Self.setAccessibilityTree(false)
        UserDefaults().removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: directory)
    }

    func makeImage(_ name: String) throws -> String {
        let url = directory.appendingPathComponent(name)
        try Data([0x89, 0x50, 0x4E, 0x47]).write(to: url)
        return url.path
    }

    func setWaiting(_ waiting: PickyScheduledEditAttachmentTests.Waiting?) {
        let now = Date()
        queueStore.replace(
            steers: [],
            followUps: waiting == .followUp ? [PickyQueueItem(text: Self.original, enqueuedAt: now, id: Self.rowID)] : [],
            scheduled: waiting == .timed ? [PickyScheduledMessage(id: Self.rowID, text: Self.original, dueAt: now.addingTimeInterval(600), createdAt: now)] : [],
            held: waiting == .held ? [PickyHeldInput(id: Self.rowID, kind: .followUp, text: Self.original, enqueuedAt: now, heldAt: now, attachedImagesCount: nil)] : [],
            steeringMode: .oneAtATime, followUpMode: .oneAtATime
        )
    }

    var edits: [PickyCommandEnvelope] {
        client.sentCommands.filter { $0.type == .editQueuedFollowUp || $0.type == .editScheduledMessage }
    }
    var attachmentPaths: [String] { model.persistedComposerAttachmentPaths(for: "pickle-a") }
    var editorText: String { editor?.string ?? "<no editor>" }

    /// Saves wait for the gate, then are refused with `code`.
    func holdEdits(answer code: String) -> Gate {
        client.sendAwaitingErrorResult = PickyErrorEvent(code: code, message: "no", commandId: nil)
        let gate = Gate()
        client.beforeSend = { if $0.type == .editQueuedFollowUp { await gate.wait() } }
        return gate
    }

    func beginEdit() async throws {
        let list = L10n.t("hud.scheduled.accessibilityLabel"), edit = L10n.t("hud.scheduled.row.edit")
        try await waitUntil { self.element { Self.attribute($0, "accessibilityLabel") as? String == list } != nil }
        if action(named: edit) == nil {
            _ = element { Self.attribute($0, "accessibilityLabel") as? String == list }?
                .perform(NSSelectorFromString("accessibilityPerformPress"))
        }
        try await waitUntil { self.action(named: edit) != nil }
        let action = try #require(action(named: edit))
        if let handler = action.handler { _ = handler() } else if let selector = action.selector { _ = action.target?.perform(selector, with: action) }
        try await waitUntil { self.editorText == Self.original }
    }

    func drop(_ path: String) async throws {
        dropped.paths = [path]
        try await waitUntil { self.attachmentPaths.contains(path) }
    }

    enum Key: UInt16 { case `return` = 36, escape = 53 }

    func press(_ key: Key) {
        let characters = key == .return ? "\r" : "\u{1B}"
        guard let event = NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
            characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: key.rawValue
        ) else { return }
        editor?.keyDown(with: event)
    }

    /// Replaces what the editor holds, as select-all and typing do.
    func type(_ text: String) {
        guard let editor else { return }
        editor.insertText(text, replacementRange: NSRange(location: 0, length: (editor.string as NSString).length))
    }

    /// The card is closed, `meanwhile` happens, and the card is opened again.
    func remount(_ meanwhile: () -> Void = {}) async throws {
        window.contentView = NSView()
        host = NSHostingView(rootView: Root(dropped: dropped, metaStore: metaStore, queueStore: queueStore, model: model, isOpen: false))
        try await settle()
        meanwhile()
        try await settle()
        host = NSHostingView(rootView: Root(dropped: dropped, metaStore: metaStore, queueStore: queueStore, model: model))
        host.frame = NSRect(x: 0, y: 0, width: 560, height: 400)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        try await settle()
    }

    struct Saved: Equatable { let text: String, files: [String] }

    /// What the next launch reads from the same stores.
    func relaunched() -> Saved {
        let next = PickySessionComposerDraftController(draftStore: draftStore, attachmentStore: attachmentStore)
        return Saved(
            text: next.persistedDraft(for: "pickle-a"),
            files: next.persistedAttachmentPaths(for: "pickle-a").map { ($0 as NSString).lastPathComponent }
        )
    }

    /// Puts this process's edit back into the stores after `relaunched` took it out.
    func restartEdit() async throws {
        let edit = try #require(model.composerScheduledEdit(for: "pickle-a"))
        model.setComposerScheduledEdit(edit, sessionID: "pickle-a")
        model.storeComposerContent(PickyComposerContent(text: Self.original), sessionID: "pickle-a")
    }

    func settle() async throws {
        for _ in 0..<10 {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    /// The editor and the saved draft agree on this text, and the chips are these files in this order.
    func holds(_ text: String, _ files: [String]) -> Bool {
        editorText == text && model.persistedComposerDraft(for: "pickle-a") == text
            && attachmentPaths.map { ($0 as NSString).lastPathComponent } == files
    }

    var sends: [PickyCommandEnvelope] { client.sentCommands.filter { $0.type == .steer || $0.type == .followUp } }

    func waitUntil(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(6))
        while !condition() {
            if ContinuousClock.now >= deadline {
                Issue.record("timed out; editor=\(editorText) attachments=\(attachmentPaths) edits=\(edits.map(\.text))")
                throw CancellationError()
            }
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    private var editor: PickyIMENSTextView? { Self.editor(in: host) }

    private static func editor(in view: NSView) -> PickyIMENSTextView? {
        (view as? PickyIMENSTextView) ?? view.subviews.lazy.compactMap { editor(in: $0) }.first
    }

    private func action(named name: String) -> NSAccessibilityCustomAction? {
        let holder = element { Self.actions($0).contains { $0.name == name } }
        return holder.flatMap { Self.actions($0).first { $0.name == name } }
    }

    private func element(_ matches: (NSObject) -> Bool) -> NSObject? { Self.find(host, matches) }

    /// SwiftUI's accessibility nodes answer the selectors without conforming to `NSAccessibilityProtocol`.
    private static func find(_ root: Any, _ matches: (NSObject) -> Bool) -> NSObject? {
        guard let object = root as? NSObject else { return nil }
        if matches(object) { return object }
        for child in attribute(object, "accessibilityChildren") as? [Any] ?? [] {
            if let match = find(child, matches) { return match }
        }
        return nil
    }

    private static func actions(_ object: NSObject) -> [NSAccessibilityCustomAction] {
        attribute(object, "accessibilityCustomActions") as? [NSAccessibilityCustomAction] ?? []
    }

    private static func attribute(_ object: NSObject, _ name: String) -> Any? {
        let selector = NSSelectorFromString(name)
        return object.responds(to: selector) ? object.perform(selector)?.takeUnretainedValue() : nil
    }

    /// What VoiceOver sets on an app; without it SwiftUI builds no accessibility nodes.
    private static func setAccessibilityTree(_ isOn: Bool) {
        NSApp.accessibilitySetValue(isOn, forAttribute: NSAccessibility.Attribute(rawValue: "AXEnhancedUserInterface"))
    }
}
