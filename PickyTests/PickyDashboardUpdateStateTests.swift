//
//  PickyDashboardUpdateStateTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyDashboardUpdateStateTests {
    @Test func downloadedUpdateKeepsOfferingInstallUntilRestart() {
        var state = PickyDashboardUpdateState()
        #expect(state.card == nil)

        state.downloadStarted(version: "0.9.0", releaseNotesURL: URL(string: "https://example.com/notes"))
        #expect(state.card == .downloading(progress: nil))
        state.downloadProgress(0.5)
        #expect(state.card == .downloading(progress: 0.5))

        state.readyToRelaunch(version: nil)
        #expect(state.card == .ready)
        #expect(state.version == "0.9.0")

        let firstClick = state.beginInstall()
        #expect(firstClick)
        #expect(state.card == .installing)
        // A second click while restarting must not run the installer again.
        let secondClick = state.beginInstall()
        #expect(!secondClick)

        state.installDidNotRelaunch()
        #expect(state.card == .ready)
    }

    @Test func updateButtonInstallsDownloadedUpdateWhileSparkleBlocksChecks() {
        var state = PickyDashboardUpdateState()
        #expect(state.updateButtonAction(sparkleCanCheckForUpdates: true) == .checkForUpdates)
        #expect(state.updateButtonAction(sparkleCanCheckForUpdates: false) == nil)

        state.updateAvailable(version: "0.9.0", releaseNotesURL: nil)
        #expect(state.updateButtonAction(sparkleCanCheckForUpdates: true) == .startUpdate)

        // Sparkle keeps canCheckForUpdates false once it holds a downloaded
        // update; the install button must stay usable, even after "Later".
        state.downloadStarted(version: "0.9.0", releaseNotesURL: nil)
        #expect(state.updateButtonAction(sparkleCanCheckForUpdates: false) == nil)
        state.readyToRelaunch(version: nil)
        state.dismiss()
        #expect(state.updateButtonAction(sparkleCanCheckForUpdates: false) == .installReadyUpdate)

        _ = state.beginInstall()
        #expect(state.updateButtonAction(sparkleCanCheckForUpdates: false) == nil)
        state.installDidNotRelaunch()
        #expect(state.updateButtonAction(sparkleCanCheckForUpdates: false) == .installReadyUpdate)
    }

    @Test func informationOnlyUpdateOpensItsPageInsteadOfDownloading() {
        var state = PickyDashboardUpdateState()
        state.updateAvailable(
            version: "1.0.0",
            releaseNotesURL: URL(string: "https://example.com/info"),
            isInformationOnly: true
        )
        #expect(state.card == .available)
        #expect(state.updateButtonAction(sparkleCanCheckForUpdates: true) == .openReleaseNotes)
    }

    @Test func laterHidesOnlyThatVersion() {
        var state = PickyDashboardUpdateState()
        state.updateAvailable(version: "0.9.0", releaseNotesURL: nil)
        state.dismiss()
        #expect(state.card == nil)

        var relaunched = PickyDashboardUpdateState(dismissedVersion: state.dismissedVersion)
        relaunched.updateAvailable(version: "0.9.0", releaseNotesURL: nil)
        #expect(relaunched.card == nil)
        relaunched.updateAvailable(version: "0.9.1", releaseNotesURL: nil)
        #expect(relaunched.card == .available)
    }

    @Test func askingForACheckUnhidesTheVersionLaterHid() {
        var state = PickyDashboardUpdateState(dismissedVersion: "0.9.0")
        state.checkStarted()
        #expect(state.card == .checking)
        state.updateAvailable(version: "0.9.0", releaseNotesURL: nil)
        #expect(state.card == .available)
        #expect(state.dismissedVersion == nil)
    }

    @Test func onlyRequestedChecksReportThatPickyIsUpToDate() {
        var scheduled = PickyDashboardUpdateState()
        scheduled.updateAvailable(version: "0.9.0", releaseNotesURL: nil)
        scheduled.noUpdateFound(userInitiated: false)
        #expect(scheduled.card == nil)

        var requested = PickyDashboardUpdateState()
        requested.checkStarted()
        requested.noUpdateFound(userInitiated: true)
        #expect(requested.card == .upToDate)
        requested.clearUpToDateNotice()
        #expect(requested.card == nil)
    }

    /// Settings and the sidebar report a check where it was started, and a
    /// failed check must not read as a failed install.
    @Test func checkResultIsReportedBesideTheButtonsOutsideTheDashboard() {
        let lastCheck = Date(timeIntervalSince1970: 1_793_579_000)
        var state = PickyDashboardUpdateState()
        #expect(PickyUpdateCheckStatus.make(state: state, lastCheckDate: nil) == nil)
        #expect(PickyUpdateCheckStatus.make(state: state, lastCheckDate: lastCheck) == .lastChecked(lastCheck))

        state.checkStarted()
        #expect(PickyUpdateCheckStatus.make(state: state, lastCheckDate: lastCheck) == .checking)
        state.noUpdateFound(userInitiated: true)
        #expect(PickyUpdateCheckStatus.make(state: state, lastCheckDate: lastCheck) == .upToDate)
        // The short notice ends; Settings keeps saying when it last checked.
        state.clearUpToDateNotice()
        #expect(PickyUpdateCheckStatus.make(state: state, lastCheckDate: lastCheck) == .lastChecked(lastCheck))

        state.checkStarted()
        state.updateFailed(version: nil)
        let checkFailed = PickyUpdateCheckStatus.make(state: state, lastCheckDate: lastCheck)
        #expect(checkFailed == .checkFailed)
        #expect(checkFailed?.sidebarTitleKey == "hub.sidebar.update.checkFailed")

        state.checkStarted()
        state.updateAvailable(version: "0.9.0", releaseNotesURL: nil)
        #expect(PickyUpdateCheckStatus.make(state: state, lastCheckDate: lastCheck) == .available(version: "0.9.0"))
        state.downloadStarted(version: "0.9.0", releaseNotesURL: nil)
        state.updateFailed(version: "0.9.0")
        #expect(PickyUpdateCheckStatus.make(state: state, lastCheckDate: lastCheck) == .updateFailed)

        // "Later" hides the failure, and the status falls back with the card.
        state.dismiss()
        #expect(PickyUpdateCheckStatus.make(state: state, lastCheckDate: lastCheck) == .lastChecked(lastCheck))
    }

    @Test func checkResultsNeverReplaceAnUpdateBeingInstalled() {
        var state = PickyDashboardUpdateState()
        state.downloadStarted(version: "0.9.1", releaseNotesURL: nil)
        state.updateAvailable(version: "0.9.0", releaseNotesURL: nil)
        state.noUpdateFound(userInitiated: true)
        state.checkStarted()
        #expect(state.card == .downloading(progress: nil))
        #expect(state.version == "0.9.1")
    }

    @Test func abortedSessionFallsBackToTheAvailableNotice() {
        var state = PickyDashboardUpdateState()
        state.downloadStarted(version: "0.9.1", releaseNotesURL: nil)
        state.updateSessionEnded()
        #expect(state.card == .available)
        #expect(state.version == "0.9.1")

        var empty = PickyDashboardUpdateState()
        empty.checkStarted()
        empty.updateSessionEnded()
        #expect(empty.card == nil)
    }

    @Test func restartConfirmationCountsOnlyPicklesMidResponse() {
        let statuses: [PickySessionStatus] = [.running, .queued, .waiting_for_input, .blocked, .completed, .failed, .cancelled]
        let impact = PickyUpdateRestartPolicy.impact(of: statuses.map { (status: $0, hasPendingQuestion: false) })
        #expect(impact == PickyUpdateRestartImpact(interruptedPickleCount: 2, waitingQuestionCount: 0))
        #expect(PickyUpdateRestartPolicy.impact(of: [(status: .completed, hasPendingQuestion: false)]).interruptedPickleCount == 0)
    }

    /// A background Host keeps running through the update from its copy outside the app, so a relaunch stops no response
    /// and the user who pressed "Update and Restart" is not asked again. A question waiting for an answer is still cancelled
    /// by the switch, so it is still counted.
    @Test func aHostThatOutlivesTheAppMakesTheRelaunchStopNoResponse() {
        let working: [(status: PickySessionStatus, hasPendingQuestion: Bool)] = [(status: .running, hasPendingQuestion: false), (status: .queued, hasPendingQuestion: false)]
        let impact = PickyUpdateRestartPolicy.impact(of: working, hostOutlivesApp: true)
        #expect(impact.interruptedPickleCount == 0)
        #expect(!PickyUpdateRestartPolicy.requiresConfirmation(trigger: .userPressedInstall, impact: impact))
        #expect(PickyUpdateRestartPolicy.impact(of: working, hostOutlivesApp: false).interruptedPickleCount == 2)

        let asking = PickyUpdateRestartPolicy.impact(of: working + [(status: .waiting_for_input, hasPendingQuestion: true)], hostOutlivesApp: true)
        #expect(asking == PickyUpdateRestartImpact(interruptedPickleCount: 1, waitingQuestionCount: 1))
    }

    /// A relaunch cancels a question waiting for the user's answer, so that
    /// Pickle counts and the confirmation says so. A new Pickle that waits for
    /// its first message loses nothing and is not counted.
    @Test func restartConfirmationCountsPicklesWhoseQuestionWaitsForAnAnswer() {
        let impact = PickyUpdateRestartPolicy.impact(of: [
            (status: .waiting_for_input, hasPendingQuestion: true),
            (status: .waiting_for_input, hasPendingQuestion: false),
            (status: .running, hasPendingQuestion: false),
        ])

        #expect(impact == PickyUpdateRestartImpact(interruptedPickleCount: 2, waitingQuestionCount: 1))
        #expect(PickyHubUpdateInstallConfirmation.confirmationMessage(for: impact) == L10n.t("hub.dashboard.update.confirm.messageWithQuestions"))
        #expect(
            PickyHubUpdateInstallConfirmation.confirmationMessage(for: PickyUpdateRestartImpact(interruptedPickleCount: 1, waitingQuestionCount: 0))
                == L10n.t("hub.dashboard.update.confirm.message")
        )
    }
}

/// Stands in for `SPUUpdater` so the check/download/install flow runs without
/// starting Sparkle. It mirrors Sparkle's session rule: a check occupies the
/// updater until the cycle finishes.
@MainActor
private final class FakeUpdaterEngine: PickyUpdaterEngine {
    private(set) var sessionInProgress = false
    private(set) var informationCheckCount = 0
    private(set) var fullCheckCount = 0

    func checkForUpdateInformation() {
        informationCheckCount += 1
        sessionInProgress = true
    }

    func checkForUpdates() {
        fullCheckCount += 1
        sessionInProgress = true
    }

    func finishSession() {
        sessionInProgress = false
    }
}

@MainActor
struct PickyUpdaterControllerFlowTests {
    private func makeController(
        engine: FakeUpdaterEngine,
        defaults: UserDefaults
    ) -> PickyUpdaterController {
        PickyUpdaterController(
            releaseChannel: "stable",
            automaticChecksEnabled: false,
            defaults: defaults,
            engine: engine
        )
    }

    private func makeDefaults() -> UserDefaults {
        UserDefaults(suiteName: "PickyUpdaterControllerFlowTests-\(UUID().uuidString)")!
    }

    /// The contract that motivated splitting information checks from installs:
    /// the version Picky advertises can go stale, so pressing Update must
    /// install whatever the fresh check returns, not the advertised build.
    @Test func updateInstallsTheVersionTheFreshCheckReturns() {
        let engine = FakeUpdaterEngine()
        let controller = makeController(engine: engine, defaults: makeDefaults())

        // A check that only reads the feed advertises 0.9.1 and downloads nothing.
        controller.checkForUpdates()
        controller.informationCheckDidFind(
            PickyUpdateCandidate(
                version: "0.9.1",
                releaseNotesURL: nil,
                isAlreadyDownloaded: false,
                isInformationOnly: false
            )
        )
        engine.finishSession()
        controller.updateCycleDidFinish(error: nil)
        #expect(controller.dashboardUpdate.card == .available)
        #expect(controller.dashboardUpdate.version == "0.9.1")
        #expect(engine.informationCheckCount == 1)
        #expect(engine.fullCheckCount == 0)

        // 0.9.2 ships before the user presses Update.
        #expect(controller.updateButtonAction == .startUpdate)
        controller.runUpdateButtonAction()
        #expect(engine.fullCheckCount == 1)

        var reply: PickyUpdateReply?
        controller.updateDriver(
            didFind: PickyUpdateCandidate(
                version: "0.9.2",
                releaseNotesURL: nil,
                isAlreadyDownloaded: false,
                isInformationOnly: false
            ),
            reply: { reply = $0 }
        )
        #expect(reply == .install)
        #expect(controller.dashboardUpdate.version == "0.9.2")
        #expect(controller.dashboardUpdate.card == .downloading(progress: nil))
    }

    @Test func repeatedClicksRunOneUpdateSession() {
        let engine = FakeUpdaterEngine()
        let controller = makeController(engine: engine, defaults: makeDefaults())
        controller.informationCheckDidFind(
            PickyUpdateCandidate(version: "0.9.1", releaseNotesURL: nil, isAlreadyDownloaded: false, isInformationOnly: false)
        )

        controller.runUpdateButtonAction()
        controller.runUpdateButtonAction()
        #expect(engine.fullCheckCount == 1)

        controller.updateDriver(
            didFind: PickyUpdateCandidate(version: "0.9.1", releaseNotesURL: nil, isAlreadyDownloaded: false, isInformationOnly: false),
            reply: { _ in }
        )
        #expect(controller.canRunUpdateButtonAction == false)
    }

    @Test func clickDuringACheckStartsTheUpdateWhenThatCheckEnds() {
        let engine = FakeUpdaterEngine()
        let controller = makeController(engine: engine, defaults: makeDefaults())

        controller.checkForUpdates()
        #expect(engine.informationCheckCount == 1)

        // Pressing Update while the feed is still being read must not be lost.
        controller.startUpdate()
        #expect(engine.fullCheckCount == 0)
        #expect(controller.dashboardUpdate.card == .checking)

        engine.finishSession()
        controller.updateCycleDidFinish(error: nil)
        #expect(engine.fullCheckCount == 1)
    }

    @Test func relaunchWaitsForTheHostConfirmationAndStaysInstallable() {
        let engine = FakeUpdaterEngine()
        let controller = makeController(engine: engine, defaults: makeDefaults())
        var triggers: [PickyUpdateInstallTrigger] = []
        controller.confirmReadyUpdateInstall = { triggers.append($0) }

        controller.startUpdate()
        controller.updateDriver(
            didFind: PickyUpdateCandidate(version: "0.9.2", releaseNotesURL: nil, isAlreadyDownloaded: false, isInformationOnly: false),
            reply: { _ in }
        )

        var relaunchReplies: [PickyUpdateReply] = []
        controller.updateDriverIsReadyToRelaunch { relaunchReplies.append($0) }
        // Confirmation is asked for, and nothing is installed until it returns.
        #expect(triggers == [.downloadFinished])
        #expect(relaunchReplies.isEmpty)
        #expect(controller.dashboardUpdate.card == .ready)
        #expect(controller.updateButtonAction == .installReadyUpdate)

        // Pressing the button that names the restart reports that it asked.
        controller.runUpdateButtonAction()
        #expect(triggers == [.downloadFinished, .userPressedInstall])

        // The user cancelled, then accepted from the card later.
        controller.installReadyUpdateNow()
        #expect(relaunchReplies == [.install])
        #expect(controller.dashboardUpdate.card == .installing)
        controller.installReadyUpdateNow()
        #expect(relaunchReplies == [.install])
    }

    /// The shared update button installs once an update is known, so its label
    /// must say so instead of "Check for updates" (field report: the app quit
    /// to update after a press labeled as a check).
    @Test func updateButtonLabelNamesWhatThePressDoes() {
        let engine = FakeUpdaterEngine()
        let controller = makeController(engine: engine, defaults: makeDefaults())
        controller.confirmReadyUpdateInstall = { _ in }
        #expect(controller.updateButtonTitleKey == "hub.settings.checkUpdates.action")

        controller.informationCheckDidFind(
            PickyUpdateCandidate(version: "0.9.1", releaseNotesURL: nil, isAlreadyDownloaded: false, isInformationOnly: false)
        )
        #expect(controller.updateButtonTitleKey == "hub.update.button.install")

        controller.startUpdate()
        controller.updateDriver(
            didFind: PickyUpdateCandidate(version: "0.9.1", releaseNotesURL: nil, isAlreadyDownloaded: false, isInformationOnly: false),
            reply: { _ in }
        )
        controller.updateDriverIsReadyToRelaunch { _ in }
        #expect(controller.updateButtonTitleKey == "hub.dashboard.update.install")
        #expect(PickyDashboardUpdateState.buttonTitleKey(for: .checkForUpdates, inMenu: true) == "menu.checkUpdates")
        #expect(PickyDashboardUpdateState.buttonTitleKey(for: .installReadyUpdate, inMenu: true) == "hub.dashboard.update.install")
    }

    /// A finished download never relaunches without asking, even with no Pickle
    /// running; "Update and Restart" asks only when Pickles would be cut off.
    @Test func relaunchAsksUnlessTheUserJustPressedRestartWithNothingRunning() {
        let idle = PickyUpdateRestartImpact(interruptedPickleCount: 0, waitingQuestionCount: 0)
        let busy = PickyUpdateRestartImpact(interruptedPickleCount: 1, waitingQuestionCount: 0)

        #expect(PickyUpdateRestartPolicy.requiresConfirmation(trigger: .downloadFinished, impact: idle))
        #expect(PickyUpdateRestartPolicy.requiresConfirmation(trigger: .downloadFinished, impact: busy))
        #expect(!PickyUpdateRestartPolicy.requiresConfirmation(trigger: .userPressedInstall, impact: idle))
        #expect(PickyUpdateRestartPolicy.requiresConfirmation(trigger: .userPressedInstall, impact: busy))
        #expect(PickyHubUpdateInstallConfirmation.confirmationTitle(for: idle) == L10n.t("hub.dashboard.update.confirmRestart.title"))
        #expect(PickyHubUpdateInstallConfirmation.confirmationMessage(for: idle) == L10n.t("hub.dashboard.update.confirmRestart.message"))
    }

    @Test func updatesSparkleAlreadyHoldsAreShownInsteadOfInstalledSilently() {
        let engine = FakeUpdaterEngine()
        let controller = makeController(engine: engine, defaults: makeDefaults())

        // An archive an older Picky downloaded in the background: Sparkle may
        // present it without the user asking, so it must not install itself.
        var reply: PickyUpdateReply?
        controller.updateDriver(
            didFind: PickyUpdateCandidate(version: "0.9.0", releaseNotesURL: nil, isAlreadyDownloaded: true, isInformationOnly: false),
            reply: { reply = $0 }
        )
        #expect(reply == .dismiss)
        #expect(controller.dashboardUpdate.card == .available)
        #expect(controller.dashboardUpdate.version == "0.9.0")
    }

    @Test func alphaBuildsDoNotStartTheUpdater() {
        let controller = PickyUpdaterController(
            releaseChannel: "alpha",
            automaticChecksEnabled: true,
            defaults: makeDefaults()
        )
        #expect(controller.isAvailable == false)
        #expect(controller.updateButtonAction == nil)
    }
}
