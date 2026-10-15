//
//  PickyMainAgentNameEditorTests.swift
//  PickyTests
//
//  The editor's draft rules against the real identity store and a real
//  temporary settings file. Only the daemon send is absent (no `sendName`).
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMainAgentNameEditorTests {
    /// A temporary settings file, the real store over it, and a way to read the file back.
    @MainActor
    private final class Harness {
        let root: URL
        let settingsStore: PickySettingsStore
        let identity: PickyMainAgentIdentityStore

        init(setupCompleted: Bool, name: String = PickyMainAgentNamePolicy.defaultName, persistenceGate: PickySettingsTransactionGate? = nil) throws {
            root = FileManager.default.temporaryDirectory
                .appendingPathComponent("PickyMainAgentNameEditor-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            let settingsStore = PickySettingsStore(appSupportRoot: root)
            self.settingsStore = settingsStore
            var settings = settingsStore.load()
            settings.mainAgentDisplayName = name
            settings.mainAgentNameSetupCompleted = setupCompleted
            try settingsStore.save(settings)
            let persistence = persistenceGate.map { gate in
                PickySettingsPersistenceCoordinator(store: settingsStore, transactionObserver: { gate.observe() })
            }
            identity = PickyMainAgentIdentityStore(settingsStore: settingsStore, persistence: persistence)
        }

        var persisted: PickySettings { settingsStore.load() }

        func remove() { try? FileManager.default.removeItem(at: root) }
    }

    @Test func savingFromOnboardingStoresTheNameAndFinishesSetupTogether() async throws {
        let harness = try Harness(setupCompleted: false)
        defer { harness.remove() }
        let model = PickyMainAgentNameEditorModel(identity: harness.identity)
        #expect(harness.identity.needsNameSetup)

        model.draft = "  루미  "
        #expect(model.canSave)
        await model.save()

        #expect(harness.persisted.mainAgentDisplayName == "루미")
        #expect(harness.persisted.mainAgentNameSetupCompleted)
        #expect(harness.identity.displayName == "루미")
        #expect(!harness.identity.needsNameSetup)
        #expect(model.draft == "루미")
        #expect(model.didSave)
        #expect(model.failure == nil)
    }

    @Test func startingWithPickyFinishesSetupWithoutRenaming() async throws {
        let harness = try Harness(setupCompleted: false)
        defer { harness.remove() }
        let model = PickyMainAgentNameEditorModel(identity: harness.identity)
        // The default is the draft already, yet an unfinished setup can still be saved.
        #expect(model.normalizedDraft == "Picky")
        #expect(model.canSave)

        await model.saveDefaultName()

        #expect(harness.persisted.mainAgentDisplayName == "Picky")
        #expect(harness.persisted.mainAgentNameSetupCompleted)
        #expect(!harness.identity.needsNameSetup)
    }

    @Test func anUnchangedNameInFinishedSetupIsNotSavedAgain() throws {
        let harness = try Harness(setupCompleted: true, name: "루미")
        defer { harness.remove() }
        let model = PickyMainAgentNameEditorModel(identity: harness.identity)

        #expect(!model.canSave)
        model.draft = " 루미 "
        #expect(!model.canSave)
        model.draft = "루미2"
        #expect(model.canSave)
    }

    @Test func invalidDraftsShowAReasonOnlyOnceEditedAndNeverReachTheFile() async throws {
        let harness = try Harness(setupCompleted: true, name: "루미")
        defer { harness.remove() }
        let model = PickyMainAgentNameEditorModel(identity: harness.identity)
        #expect(model.visibleValidationMessage == nil)

        model.draft = " \t "
        #expect(model.validationError == .empty)
        #expect(model.visibleValidationMessage == PickyMainAgentNamePolicy.ValidationError.empty.errorDescription)
        #expect(!model.canSave)

        model.draft = String(repeating: "가", count: 25)
        #expect(model.validationError == .tooLong)
        await model.save()

        model.draft = "Lu\nmi"
        #expect(model.validationError == .invalidCharacters)
        await model.save()

        #expect(harness.persisted.mainAgentDisplayName == "루미")
        #expect(harness.identity.displayName == "루미")
    }

    @Test func aNameSavedElsewhereReplacesAnUntouchedFieldButNotAnEditInProgress() async throws {
        let harness = try Harness(setupCompleted: true, name: "Picky")
        defer { harness.remove() }
        let untouched = PickyMainAgentNameEditorModel(identity: harness.identity)
        let editing = PickyMainAgentNameEditorModel(identity: harness.identity)
        editing.draft = "typing…"

        try await harness.identity.save(name: "Lumi")

        #expect(untouched.draft == "Lumi")
        #expect(editing.draft == "typing…")
        // The user's later save wins over the name saved elsewhere.
        editing.draft = "Final"
        await editing.save()
        #expect(harness.persisted.mainAgentDisplayName == "Final")
        #expect(untouched.draft == "Final")
    }

    @Test func typingDuringASaveKeepsTheNewerDraftAndDoesNotClaimItWasSaved() async throws {
        let gate = PickySettingsTransactionGate()
        let harness = try Harness(setupCompleted: true, name: "Picky", persistenceGate: gate)
        defer { gate.releaseOne(); harness.remove() }
        let model = PickyMainAgentNameEditorModel(identity: harness.identity)
        model.draft = "A"

        let firstSave = Task { await model.save() }
        try await gate.waitUntilStarted(1)
        model.draft = "B"
        gate.releaseOne()
        await firstSave.value

        #expect(harness.persisted.mainAgentDisplayName == "A")
        #expect(model.draft == "B")
        #expect(!model.didSave, "Success for A must not be shown against the unsaved B")

        gate.releaseOne()
        await model.save()
        #expect(harness.persisted.mainAgentDisplayName == "B")
        #expect(model.draft == "B")
        #expect(model.didSave)
    }

    @Test func cancellingDuringASaveEndsOnTheDurableNameWithoutClaimingSuccess() async throws {
        let gate = PickySettingsTransactionGate()
        let harness = try Harness(setupCompleted: true, name: "Picky", persistenceGate: gate)
        defer { gate.releaseOne(); harness.remove() }
        let model = PickyMainAgentNameEditorModel(identity: harness.identity)
        model.draft = "A"

        let save = Task { await model.save() }
        try await gate.waitUntilStarted(1)
        // Cancel only discards the draft. It cannot undo a write already admitted.
        model.cancel()
        gate.releaseOne()
        await save.value

        #expect(harness.persisted.mainAgentDisplayName == "A")
        #expect(model.draft == harness.identity.displayName)
        #expect(!model.didSave)
    }

    @Test func cancelDiscardsOnlyTheUnsavedDraft() throws {
        let harness = try Harness(setupCompleted: true, name: "루미")
        defer { harness.remove() }
        let model = PickyMainAgentNameEditorModel(identity: harness.identity)
        model.draft = "Something else"

        model.cancel()

        #expect(model.draft == "루미")
        #expect(!model.isDirty)
        #expect(harness.persisted.mainAgentDisplayName == "루미")
    }

    @Test func aRejectedSaveKeepsTheDraftAndShowsTheRealCause() async throws {
        let harness = try Harness(setupCompleted: true, name: "루미")
        defer { harness.remove() }
        // Another field makes the whole settings file invalid, so the shared
        // validation rejects the save. The name flow must not bypass it.
        try FileManager.default.removeItem(atPath: harness.persisted.mainAgentCwd)
        let model = PickyMainAgentNameEditorModel(identity: harness.identity)
        model.draft = "Lumi"

        await model.save()

        #expect(harness.persisted.mainAgentDisplayName == "루미")
        #expect(harness.identity.displayName == "루미")
        #expect(model.draft == "Lumi")
        #expect(!model.didSave)
        let failure = try #require(model.failure)
        #expect(failure.message == L10n.t("mainAgent.name.saveFailed"))
        #expect(failure.detail?.isEmpty == false)
    }

    @Test func resetToPickySavesTheDefaultName() async throws {
        let harness = try Harness(setupCompleted: true, name: "루미")
        defer { harness.remove() }
        let model = PickyMainAgentNameEditorModel(identity: harness.identity)
        #expect(model.canResetToDefault)

        await model.saveDefaultName()

        #expect(harness.persisted.mainAgentDisplayName == "Picky")
        #expect(!model.canResetToDefault)
    }

    @Test func aStaleSettingsPanelDraftDoesNotRevertASavedNameWhenItSavesAnotherField() async throws {
        let harness = try Harness(setupCompleted: false)
        defer { harness.remove() }
        // The settings panel loaded its draft before the name was chosen.
        let panel = PickySettingsViewModel(store: harness.settingsStore)
        #expect(panel.settings.mainAgentDisplayName == "Picky")

        let model = PickyMainAgentNameEditorModel(identity: harness.identity)
        model.draft = "루미"
        await model.save()

        panel.settings.armedPickleDispatchMode = panel.settings.armedPickleDispatchMode == .steer ? .followUp : .steer
        #expect(await panel.saveDurably())

        let persisted = harness.persisted
        #expect(persisted.mainAgentDisplayName == "루미")
        #expect(persisted.mainAgentNameSetupCompleted)
        #expect(persisted.armedPickleDispatchMode == panel.settings.armedPickleDispatchMode)
        #expect(harness.identity.displayName == "루미")
    }

    @Test func aReadOnlyFallbackNeverOffersASave() async throws {
        let identity = PickyMainAgentIdentityStore.readOnlyFallbackForLeafViews()
        let model = PickyMainAgentNameEditorModel(identity: identity)
        model.draft = "Lumi"

        #expect(!model.canSave)
        await model.save()
        #expect(identity.displayName == PickyMainAgentNamePolicy.defaultName)
    }

    @Test func quickInputPromptShowsTheNameLiterally() {
        for name in ["루미", "Lu%@mi 100%", "👨‍👩‍👧‍👦 Lumi ✨"] {
            let prompt = QuickInputRecipientProjection.main.prompt(mainAgentName: name)
            #expect(prompt.contains(name), "The name must appear exactly as typed, not be treated as a format")
        }
        // A Pickle is named by its own label, never by the main agent's name.
        let pickle = QuickInputRecipientProjection.pickle(sessionID: "s", label: "Investigate logs")
        #expect(pickle.prompt(mainAgentName: "루미").contains("Investigate logs"))
        #expect(!pickle.prompt(mainAgentName: "루미").contains("루미"))
    }
}
