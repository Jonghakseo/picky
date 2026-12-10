//
//  PickyBackgroundHostControllerTests.swift
//  PickyTests
//
//  "Keep running after quitting" (docs/host-background-mode.md, U3): which Host
//  lifetime a launch uses, how a missing background Host is woken, and what the
//  switch, the restart button, and the quit choices do to macOS's registration
//  and to the Host. Every registration here goes to a fake service; nothing is
//  registered with launchd on the Mac running the tests.
//

import Darwin
import Foundation
import Testing
@testable import Picky

@MainActor
private final class FakeHostAgent: PickyBackgroundHostAgentService {
    var agentStatus: PickyBackgroundHostAgentStatus
    /// What a registration leaves: `.enabled`, or `.requiresApproval` when macOS asks the user first.
    var statusAfterRegister: PickyBackgroundHostAgentStatus = .enabled
    var hostRunning = false
    /// False for a Host that does not stop in time.
    var stopSucceeds = true
    /// How long the Host takes to stop.
    var stopDelay: TimeInterval = 0
    var failure: Error?
    var startFailure: Error?
    var events: [String] = []
    /// The app's launcher, kept here because the controller holds it weakly.
    lazy var launcher = FakeLauncher(agent: self)
    private(set) var statusReads = 0

    init(status: PickyBackgroundHostAgentStatus) { agentStatus = status }

    var status: PickyBackgroundHostAgentStatus {
        statusReads += 1
        return agentStatus
    }

    func register() throws {
        if let failure { throw failure }
        events.append("register")
        agentStatus = statusAfterRegister
    }

    func unregister() throws {
        if let failure { throw failure }
        events.append("unregister")
        agentStatus = .notRegistered
    }

    func start() async throws {
        if let startFailure { throw startFailure }
        events.append("start")
        hostRunning = true
    }

}

/// The launcher side: what turning off, restarting, and quitting ask of it.
@MainActor
private final class FakeLauncher: PickyBackgroundHostLink {
    weak var agent: FakeHostAgent?
    init(agent: FakeHostAgent) { self.agent = agent }

    func stopBackgroundHost() async -> Bool {
        guard let agent else { return true }
        agent.events.append("stopHost")
        if agent.stopDelay > 0 { try? await Task.sleep(nanoseconds: UInt64(agent.stopDelay * 1_000_000_000)) }
        guard agent.stopSucceeds else { return false }
        agent.hostRunning = false
        return true
    }

    func stop() { agent?.events.append("letGo") }
    func start() { agent?.events.append("attach") }
    func continueAsAppChild() { agent?.events.append("appChild") }
}

private struct FakeError: LocalizedError {
    var errorDescription: String? { "denied" }
}

@MainActor
struct PickyBackgroundHostControllerTests {
    private func makeController(
        _ agent: FakeHostAgent,
        isEnabled: Bool = false,
        availability: PickyBackgroundHostAvailability = .available,
        environment: [String: String] = [:],
        saved: @escaping (Bool) -> Void = { _ in }
    ) -> PickyBackgroundHostController {
        PickyBackgroundHostController(
            service: agent,
            host: agent.launcher,
            isEnabled: isEnabled,
            saveEnabled: saved,
            availability: availability,
            environment: environment,
            isRunningUnitTests: false
        )
    }

    // MARK: - Launch mode

    @Test func aReleaseWithTheSwitchOnRunsItsHostUnderLaunchdOnceMacOSAllowsIt() {
        func mode(_ status: PickyBackgroundHostAgentStatus, enabled: Bool = true, env: [String: String] = [:]) -> PickyHostLifetimeMode {
            PickyHostLifetimeMode.resolve(
                environment: env,
                settings: PickyBackgroundHostSettings(enabled: enabled),
                availability: .available,
                agentStatus: status,
                isRunningUnitTests: false
            )
        }
        #expect(mode(.enabled) == .background)
        // Waking a Host that is not registered registers it.
        #expect(mode(.notRegistered) == .background)
        // launchd will not run it yet, so this run keeps a Host of its own.
        #expect(mode(.requiresApproval) == .appChild)
        #expect(mode(.notFound) == .appChild)
        #expect(mode(.enabled, enabled: false) == .appChild)
        #expect(mode(.enabled, enabled: true, env: ["PICKY_BACKGROUND_HOST": "0"]) == .appChild)
        #expect(mode(.notRegistered, enabled: false, env: ["PICKY_BACKGROUND_HOST": "1"]) == .background)
        #expect(PickyBackgroundHostStart.resolve(.available) == .launchAgent)
    }

    @Test func developmentBuildsAndTheTestHostStayInAppLifetimeUnlessTheVariableAsks() {
        func mode(_ availability: PickyBackgroundHostAvailability, tests: Bool = false, env: [String: String] = [:]) -> PickyHostLifetimeMode {
            PickyHostLifetimeMode.resolve(
                environment: env,
                settings: PickyBackgroundHostSettings(enabled: true),
                availability: availability,
                agentStatus: .enabled,
                isRunningUnitTests: tests
            )
        }
        // A development build shares the support folder with the release: a switch turned on there does not move it.
        #expect(mode(.developmentBuild) == .appChild)
        #expect(mode(.developmentBuild, env: ["PICKY_BACKGROUND_HOST": "1"]) == .background)
        #expect(PickyBackgroundHostStart.resolve(.developmentBuild) == .detachedProcess)
        #expect(mode(.available, tests: true, env: ["PICKY_BACKGROUND_HOST": "1"]) == .appChild)
    }

    @Test func onlyTheInstalledReleaseBundleWithItsHostProgramMayRegister() throws {
        let app = FileManager.default.temporaryDirectory.appendingPathComponent("Picky-\(UUID().uuidString).app", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: app) }
        let program = app.appendingPathComponent(PickyBackgroundHostAvailability.programRelativePath)
        func resolve(_ bundleID: String = "com.jonghakseo.picky", env: [String: String] = [:]) -> PickyBackgroundHostAvailability {
            .resolve(bundleIdentifier: bundleID, bundleURL: app, environment: env)
        }

        // An Xcode build has no program: scripts/package-signed-app.sh adds it.
        #expect(resolve() == .developmentBuild)
        try FileManager.default.createDirectory(at: program.deletingLastPathComponent(), withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: program.path, contents: Data("#!/bin/sh\n".utf8), attributes: [.posixPermissions: 0o755])
        #expect(resolve() == .available)
        #expect(resolve("com.jonghakseo.picky.dev") == .developmentBuild)
        #expect(resolve(env: ["PICKY_AGENTD_ROOT": "/tmp/agentd"]) == .developmentBuild)
    }

    @Test func aDevelopmentBuildNeverAsksMacOSAboutTheAgentNorChangesIt() async {
        let agent = FakeHostAgent(status: .enabled)
        let controller = makeController(agent, isEnabled: true, availability: .developmentBuild)
        controller.applyLaunchPolicy()
        controller.refresh()
        await controller.setEnabled(false)
        #expect(controller.resolveLaunchMode() == .appChild)
        #expect(agent.statusReads == 0)
        #expect(agent.events.isEmpty)
    }

    // MARK: - Waking a missing Host

    @Test func wakingRegistersAnUnregisteredAgentAndKickstartsARegisteredOne() async {
        let unregistered = FakeHostAgent(status: .notRegistered)
        #expect(await makeController(unregistered, isEnabled: true).wakeHost() == .starting)
        #expect(unregistered.events == ["register"])

        // After stopHost (exit 0) or a crash loop launchd gave up on, the job is loaded but not running.
        let registered = FakeHostAgent(status: .enabled)
        #expect(await makeController(registered, isEnabled: true).wakeHost() == .starting)
        #expect(registered.events == ["start"])
    }

    @Test func wakingFallsBackToTheAppsOwnHostWhileMacOSWaitsForApproval() async {
        let firstRegistration = FakeHostAgent(status: .notRegistered)
        firstRegistration.statusAfterRegister = .requiresApproval
        #expect(await makeController(firstRegistration, isEnabled: true).wakeHost() == .unavailable(.requiresApproval))

        let waiting = FakeHostAgent(status: .requiresApproval)
        #expect(await makeController(waiting, isEnabled: true).wakeHost() == .unavailable(.requiresApproval))
        #expect(waiting.events.isEmpty)

        let failing = FakeHostAgent(status: .enabled)
        failing.startFailure = FakeError()
        #expect(await makeController(failing, isEnabled: true).wakeHost() == .failed("denied"))
    }

    // MARK: - The switch

    @Test func turningOnRegistersNowAndMovesTheHostAtTheNextStart() async throws {
        let agent = FakeHostAgent(status: .notRegistered)
        var saved: [Bool] = []
        let controller = makeController(agent, saved: { saved.append($0) })
        #expect(controller.resolveLaunchMode() == .appChild)

        await controller.setEnabled(true)

        #expect(agent.events == ["register"])
        #expect(saved == [true])
        #expect(controller.isEnabled)
        #expect(controller.agentStatus == .enabled)
        // This run's Host still ends with the app; quitting offers no background choice yet.
        #expect(!controller.hostRunsInBackground)
        #expect(PickyQuitCommands(backgroundHost: controller).items(requiresRestart: false) == [.quit])

        // The quit button reads Restart: a restart moves the Host to launchd.
        #expect(controller.needsRestartToRunInBackground)
    }

    @Test func aRestartIsOfferedWheneverItWouldMoveThisRunsHostToLaunchd() async {
        // Turned off and on again while the Host ran in the background: this run's Host is the app's child now.
        let agent = FakeHostAgent(status: .enabled)
        agent.hostRunning = true
        let controller = makeController(agent, isEnabled: true)
        _ = controller.resolveLaunchMode()
        #expect(!controller.needsRestartToRunInBackground)
        await controller.setEnabled(false)
        #expect(!controller.needsRestartToRunInBackground)
        await controller.setEnabled(true)
        #expect(controller.needsRestartToRunInBackground)

        // A run that fell back, with launchd able to run the agent next time.
        let fellBack = makeController(FakeHostAgent(status: .enabled), isEnabled: true)
        _ = fellBack.resolveLaunchMode()
        fellBack.hostFellBackToAppChild()
        #expect(fellBack.needsRestartToRunInBackground)

        // Waiting for approval: a restart would not change anything.
        #expect(!PickyBackgroundHostRestartPolicy.needsRestart(
            settingEnabled: true, availability: .available, agentStatus: .requiresApproval, hostRunsInBackground: false
        ))
        #expect(!PickyBackgroundHostRestartPolicy.needsRestart(
            settingEnabled: true, availability: .developmentBuild, agentStatus: .enabled, hostRunsInBackground: false
        ))
    }

    @Test func aRegistrationMacOSRefusesLeavesTheSwitchOff() async {
        let agent = FakeHostAgent(status: .notRegistered)
        agent.failure = FakeError()
        var saved: [Bool] = []
        let controller = makeController(agent, saved: { saved.append($0) })

        await controller.setEnabled(true)

        #expect(!controller.isEnabled)
        #expect(saved.isEmpty)
        #expect(controller.lastError == "denied")
    }

    @Test func turningOffStopsTheBackgroundHostBeforeRemovingTheAgent() async {
        let agent = FakeHostAgent(status: .enabled)
        agent.hostRunning = true
        var saved: [Bool] = []
        let controller = makeController(agent, isEnabled: true, saved: { saved.append($0) })
        #expect(controller.resolveLaunchMode() == .background)
        #expect(PickyQuitCommands(backgroundHost: controller).items(requiresRestart: false) == [.quitKeepingBackground, .quitStoppingBackground])

        await controller.setEnabled(false)

        // Let go of it, remove the agent before the slow stop (so a Picky that ends meanwhile leaves nothing registered),
        // stop it, then run an app-child Host for the rest of this run.
        #expect(agent.events == ["letGo", "unregister", "stopHost", "appChild"])
        #expect(!agent.hostRunning)
        #expect(saved == [false])
        #expect(!controller.hostRunsInBackground)
        #expect(controller.agentStatus == .notRegistered)
        #expect(PickyQuitCommands(backgroundHost: controller).items(requiresRestart: false) == [.quit])
    }

    @Test func aHostThatWillNotStopIsReportedApartFromRegistrationErrors() async {
        let agent = FakeHostAgent(status: .enabled)
        agent.stopSucceeds = false
        let controller = makeController(agent, isEnabled: true)
        _ = controller.resolveLaunchMode()
        await controller.setEnabled(false)
        #expect(controller.stopFailed)
        #expect(controller.lastError == nil)
        #expect(!controller.isEnabled)
    }

    @Test func aFallbackToTheAppsOwnHostEndsTheBackgroundQuitChoices() {
        let agent = FakeHostAgent(status: .enabled)
        let controller = makeController(agent, isEnabled: true)
        #expect(controller.resolveLaunchMode() == .background)
        controller.hostFellBackToAppChild()
        #expect(PickyQuitCommands(backgroundHost: controller).items(requiresRestart: false) == [.quit])
    }

    @Test func theEnvironmentOverrideLeavesTheRegistrationAsItIs() {
        for value in ["0", "1"] {
            let agent = FakeHostAgent(status: .enabled)
            makeController(agent, isEnabled: false, environment: ["PICKY_BACKGROUND_HOST": value]).applyLaunchPolicy()
            #expect(agent.events.isEmpty)
        }
        // A value the variable does not take is no override: the switch decides, and it is off.
        let other = FakeHostAgent(status: .enabled)
        makeController(other, isEnabled: false, environment: ["PICKY_BACKGROUND_HOST": "true"]).applyLaunchPolicy()
        #expect(other.events == ["unregister"])
    }

    @Test func aLaunchWithTheSwitchOffRemovesAnAgentLeftRegistered() {
        for status in [PickyBackgroundHostAgentStatus.enabled, .requiresApproval] {
            let agent = FakeHostAgent(status: status)
            makeController(agent, isEnabled: false).applyLaunchPolicy()
            #expect(agent.events == ["unregister"])
        }
        let kept = FakeHostAgent(status: .enabled)
        makeController(kept, isEnabled: true).applyLaunchPolicy()
        #expect(kept.events.isEmpty)
    }

    // MARK: - Restart and quit

    @Test func restartingStopsTheRunningHostAndHasLaunchdStartItAgain() async {
        let agent = FakeHostAgent(status: .enabled)
        agent.hostRunning = true
        let controller = makeController(agent, isEnabled: true)
        _ = controller.resolveLaunchMode()

        await controller.restartHost()

        #expect(agent.events == ["stopHost", "attach"])
        #expect(controller.lastError == nil)
        #expect(!controller.stopFailed)
    }

    @Test func quitChoicesLeaveOrStopTheBackgroundHost() async throws {
        let agent = FakeHostAgent(status: .enabled)
        agent.hostRunning = true
        let controller = makeController(agent, isEnabled: true)
        _ = controller.resolveLaunchMode()
        var terminated = 0
        var relaunched = 0
        let commands = PickyQuitCommands(
            backgroundHost: controller,
            terminate: { terminated += 1 },
            relaunch: { relaunched += 1 }
        )

        commands.perform(.quitKeepingBackground)
        #expect(terminated == 1)
        #expect(agent.events.isEmpty)

        commands.perform(.quitStoppingBackground)
        try await waitUntil { terminated == 2 }
        #expect(agent.events == ["stopHost"])

        // A setting that needs a restart is read by the Host at its start, so the Host goes first.
        agent.hostRunning = true
        // A pending restart still lets the user leave the background Host running.
        #expect(commands.items(requiresRestart: true) == [.quitKeepingBackground, .restart, .quitStoppingBackground])
        commands.perform(.restart)
        try await waitUntil { relaunched == 1 }
        #expect(agent.events == ["stopHost", "stopHost"])
    }

    @Test func quitChoicesWaitWhileTheBackgroundHostIsRestarting() async throws {
        let agent = FakeHostAgent(status: .enabled)
        agent.stopDelay = 0.3
        let controller = makeController(agent, isEnabled: true)
        _ = controller.resolveLaunchMode()
        var terminated = 0
        let commands = PickyQuitCommands(backgroundHost: controller, terminate: { terminated += 1 }, relaunch: {})

        let restart = Task { await controller.restartHost() }
        try await waitUntil { controller.isBusy }
        #expect(commands.isBusy)
        // Neither quit acts mid-restart: one would leave the Host launchd is about to start again.
        commands.perform(.quitStoppingBackground)
        commands.perform(.quitKeepingBackground)
        await restart.value
        #expect(terminated == 0)
        #expect(agent.events == ["stopHost", "attach"])
    }

    @Test func aHostThatDoesNotStopKeepsPickyOpenAndSaysSo() async throws {
        let agent = FakeHostAgent(status: .enabled)
        agent.hostRunning = true
        agent.stopSucceeds = false
        let controller = makeController(agent, isEnabled: true)
        _ = controller.resolveLaunchMode()
        var ended = 0
        var reported = 0
        let commands = PickyQuitCommands(
            backgroundHost: controller,
            terminate: { ended += 1 },
            relaunch: { ended += 1 },
            reportStopFailure: { reported += 1 }
        )

        commands.perform(.quitStoppingBackground)
        try await waitUntil { reported == 1 }
        commands.perform(.restart)
        try await waitUntil { reported == 2 }
        #expect(ended == 0)
    }

    @Test func theSettingsRowSaysWhyTheSwitchHasNotTakenEffect() {
        func row(
            _ status: PickyBackgroundHostAgentStatus,
            enabled: Bool = true,
            background: Bool = false,
            availability: PickyBackgroundHostAvailability = .available
        ) -> PickyBackgroundHostRowPresentation {
            .resolve(availability: availability, isEnabled: enabled, agentStatus: status, hostRunsInBackground: background)
        }
        #expect(!row(.enabled, availability: .developmentBuild).isVisible)
        // Hidden until a launcher that can attach to a background Host asks for the mode.
        #expect(!PickyBackgroundHostRowPresentation.resolve(
            availability: .available, isWiredToLauncher: false, isEnabled: true, agentStatus: .enabled, hostRunsInBackground: false
        ).isVisible)
        #expect(!makeController(FakeHostAgent(status: .enabled)).isWiredToLauncher)
        #expect(row(.notRegistered, enabled: false).statusKey == nil)
        #expect(row(.enabled).statusKey == "settings.general.backgroundHost.pendingRestart")
        #expect(row(.requiresApproval).statusKey == "settings.general.backgroundHost.requiresApproval")
        #expect(row(.requiresApproval).showsOpenLoginItems)
        #expect(row(.notFound).statusKey == "settings.general.backgroundHost.notFound")
        let running = row(.enabled, background: true)
        #expect(running.statusKey == nil)
        #expect(running.showsRestart)
        #expect(running.confirmsTurnOff)
        #expect(!row(.enabled).confirmsTurnOff)
    }

    // MARK: - Settings file

    @Test func theSettingsFileRecordsOnlyAChoiceTheUserMade() throws {
        func stored(_ settings: PickySettings) throws -> [String: Any]? {
            let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(settings)) as? [String: Any]
            return json?["backgroundHost"] as? [String: Any]
        }
        func decoded(_ backgroundHost: String) throws -> PickyBackgroundHostSettings {
            try JSONDecoder().decode(PickySettings.self, from: Data(#"{"backgroundHost":\#(backgroundHost)}"#.utf8)).backgroundHost
        }

        var settings = PickySettings.defaults(seedDefaultWorkspace: false)
        // On by default (D6) until the user turns it off.
        #expect(settings.backgroundHost.enabled)
        #expect(try stored(settings)?.isEmpty ?? true)

        settings.backgroundHost.enabled = false
        #expect(try stored(settings)?["enabled"] as? Bool == false)
        #expect(try stored(settings)?["userChose"] as? Bool == true)
        let reread = try JSONDecoder().decode(PickySettings.self, from: JSONEncoder().encode(settings))
        #expect(reread.backgroundHost.choice == false)

        // A false without the mark is no choice, so a later default can still apply; a true always was one.
        #expect(try decoded(#"{"enabled":false}"#).choice == nil)
        #expect(try decoded(#"{"enabled":true}"#).choice == true)
        #expect(try decoded(#"{"enabled":false,"userChose":true}"#).choice == false)
    }

    // MARK: - The real pieces

    @Test func theAppBundleCarriesTheLaunchAgentPlist() throws {
        let plist = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Library/LaunchAgents", isDirectory: true)
            .appendingPathComponent(PickySMAppServiceHostAgent.plistName)
        let data = try Data(contentsOf: plist)
        let agent = try #require(try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        #expect(agent["Label"] as? String == PickySMAppServiceHostAgent.label)
        #expect(agent["BundleProgram"] as? String == PickyBackgroundHostAvailability.programRelativePath)
        #expect(agent["RunAtLoad"] as? Bool == true)
        #expect((agent["KeepAlive"] as? [String: Any])?["SuccessfulExit"] as? Bool == false)
        #expect(agent["AbandonProcessGroup"] as? Bool == true)
        #expect(agent["ProcessType"] as? String == "Interactive")
        #expect((agent["EnvironmentVariables"] as? [String: String])?["PICKY_HOST_LIFETIME"] == "background")
        #expect(agent["StandardOutPath"] as? String == "/dev/null")
        // Only the agent's own copy: the plist is not also a bundle resource.
        #expect(Bundle.main.url(forResource: PickySMAppServiceHostAgent.label, withExtension: "plist") == nil)
    }

    private func waitUntil(_ condition: @escaping @MainActor () -> Bool) async throws {
        for _ in 0..<200 where !condition() {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        #expect(condition())
    }
}
