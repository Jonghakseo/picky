//
//  PickyAdvancedContextTests.swift
//  PickyTests
//

import AppKit
import CoreGraphics
import Foundation
import Testing
@testable import Picky

private struct FakeAdvancedBrowserProvider: PickyAdvancedBrowserContextProviding {
    let result: PickyContextCaptureResult<PickyBrowserContext>
    func browserContextResult() async -> PickyContextCaptureResult<PickyBrowserContext> { result }
}

private struct FakeSelectedTextProvider: PickySelectedTextProviding {
    let result: PickyContextCaptureResult<PickySelectedTextCapture>
    func selectedTextResult() -> PickyContextCaptureResult<PickySelectedTextCapture> { result }
}

private struct AdvancedFakeAppProvider: PickyApplicationContextProviding {
    func activeApplicationContext() -> PickyApplicationContext? {
        PickyApplicationContext(bundleId: "com.example.Browser", name: "Browser", pid: 7)
    }
}

private struct AdvancedFakeWindowProvider: PickyWindowContextProviding {
    func activeWindowContext() -> PickyWindowContext? {
        PickyWindowContext(title: "Front Window", frame: PickyCGRect(x: 100, y: 50, width: 900, height: 700))
    }
}

private struct MultiDisplayScreenProvider: PickyScreenContextProviding {
    func screenContexts() -> [PickyScreenContext] {
        [
            PickyScreenContext(label: "left display", frame: PickyCGRect(x: -1440, y: 0, width: 1440, height: 900), screenshotWidthInPixels: 2880, screenshotHeightInPixels: 1800, isCursorScreen: false, cursor: nil, imageData: Data()),
            PickyScreenContext(label: "main display", frame: PickyCGRect(x: 0, y: 0, width: 1512, height: 982), screenshotWidthInPixels: 3024, screenshotHeightInPixels: 1964, isCursorScreen: true, cursor: PickyCursorContext(globalPoint: PickyCGPoint(x: 100, y: 200), displayPoint: PickyCGPoint(x: 100, y: 782), screenshotPixel: PickyCGPoint(x: 200, y: 1564)), imageData: Data())
        ]
    }
}

struct PickyAdvancedContextTests {
    @Test func fakeBrowserAndSelectedTextProvidersAreIncludedWithWarnings() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-advanced-\(UUID().uuidString)", isDirectory: true)
        let assembler = PickyContextPacketAssembler(
            appProvider: AdvancedFakeAppProvider(),
            windowProvider: AdvancedFakeWindowProvider(),
            advancedBrowserProvider: FakeAdvancedBrowserProvider(result: .value(PickyBrowserContext(url: URL(string: "https://example.com/path")!, title: "Example", selectedText: nil))),
            selectedTextProvider: FakeSelectedTextProvider(result: .value(PickySelectedTextCapture(text: "selected neutral text", isTruncated: false, originalLength: 21), warnings: ["selection warning"])),
            screenProvider: MultiDisplayScreenProvider(),
            screenshotStore: PickyAppSupportScreenshotStore(screenshotsRoot: root),
            defaultCwd: "/tmp"
        )

        let packet = try await assembler.assemble(source: "voice", transcript: "help")

        #expect(packet.browser?.url?.absoluteString == "https://example.com/path")
        #expect(packet.browser?.title == "Example")
        #expect(packet.selectedText == "selected neutral text")
        #expect(packet.activeWindow?.frame == PickyCGRect(x: 100, y: 50, width: 900, height: 700))
        #expect(packet.screenshots.map(\.screenId) == ["screen1", "screen2"])
        #expect(packet.screenshots[1].bounds == PickyCGRect(x: 0, y: 0, width: 1512, height: 982))
        #expect(packet.warnings.contains("selection warning"))
    }

    @Test func browserPermissionFailureIsNonFatalWarning() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-browser-fail-\(UUID().uuidString)", isDirectory: true)
        let assembler = PickyContextPacketAssembler(
            appProvider: AdvancedFakeAppProvider(),
            advancedBrowserProvider: FakeAdvancedBrowserProvider(result: .unavailable(warnings: ["Browser context permission failure"])),
            screenProvider: MultiDisplayScreenProvider(),
            screenshotStore: PickyAppSupportScreenshotStore(screenshotsRoot: root),
            defaultCwd: nil
        )

        let packet = try await assembler.assemble(source: "voice", transcript: "help")

        #expect(packet.browser == nil)
        #expect(packet.warnings == ["Browser context permission failure"])
    }

    @Test func browserSelectedTextWinsOverClipboardFallback() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-browser-selection-\(UUID().uuidString)", isDirectory: true)
        let assembler = PickyContextPacketAssembler(
            appProvider: AdvancedFakeAppProvider(),
            advancedBrowserProvider: FakeAdvancedBrowserProvider(result: .value(PickyBrowserContext(url: URL(string: "https://example.com")!, title: "Example", selectedText: "browser selection"))),
            selectedTextProvider: FakeSelectedTextProvider(result: .value(PickySelectedTextCapture(text: "quick input draft", isTruncated: false, originalLength: 17))),
            screenProvider: MultiDisplayScreenProvider(),
            screenshotStore: PickyAppSupportScreenshotStore(screenshotsRoot: root),
            defaultCwd: nil
        )

        let packet = try await assembler.assemble(source: "text", transcript: "ask about this")

        #expect(packet.selectedText == "browser selection")
    }

    @Test func selectedTextTruncatesAndClipboardProviderRestoresPasteboard() throws {
        let capture = PickySelectedTextTruncator(maxCharacters: 5).truncate("abcdefg")
        #expect(capture?.isTruncated == true)
        #expect(capture?.text.contains("[truncated by Picky]") == true)

        let pasteboard = NSPasteboard(name: NSPasteboard.Name("picky-test-\(UUID().uuidString)"))
        pasteboard.clearContents()
        pasteboard.setString("original clipboard", forType: .string)
        let provider = ClipboardSelectedTextProvider(pasteboard: pasteboard, keyboardCopier: {
            pasteboard.clearContents()
            pasteboard.setString("copied selection", forType: .string)
            return true
        }, pickyOwnsKeyWindowProvider: { false }, truncator: PickySelectedTextTruncator(maxCharacters: 100))

        let result = provider.selectedTextResult()

        #expect(result.value?.text == "copied selection")
        #expect(pasteboard.string(forType: .string) == "original clipboard")
    }

    @Test func clipboardSelectedTextSkipsCopyWhenPickyOwnsKeyWindow() {
        #expect(!ClipboardSelectedTextProvider.shouldAttemptCopySelection(pickyOwnsKeyWindow: true))
        #expect(ClipboardSelectedTextProvider.shouldAttemptCopySelection(pickyOwnsKeyWindow: false))

        let pasteboard = NSPasteboard(name: NSPasteboard.Name("picky-test-key-window-\(UUID().uuidString)"))
        pasteboard.clearContents()
        pasteboard.setString("original clipboard", forType: .string)
        var copyAttempted = false
        let provider = ClipboardSelectedTextProvider(
            pasteboard: pasteboard,
            keyboardCopier: {
                copyAttempted = true
                return true
            },
            pickyOwnsKeyWindowProvider: { true }
        )

        let result = provider.selectedTextResult()

        #expect(result.value == nil)
        #expect(!copyAttempted)
        #expect(pasteboard.string(forType: .string) == "original clipboard")
    }

    @Test func selectedTextPermissionFailureReturnsWarning() {
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("picky-test-denied-\(UUID().uuidString)"))
        let provider = ClipboardSelectedTextProvider(
            pasteboard: pasteboard,
            keyboardCopier: { false },
            pickyOwnsKeyWindowProvider: { false }
        )

        let result = provider.selectedTextResult()

        #expect(result.value == nil)
        #expect(result.warnings.first?.contains("Accessibility permission") == true)
    }

    @Test func accessibilitySelectedTextProviderReturnsFocusedSelectionWithoutClipboard() async throws {
        let root = AXUIElementCreateSystemWide()
        var provider = AccessibilitySelectedTextProvider()
        provider.frontmostApplicationProvider = { NSRunningApplication.current }
        provider.ignoredBundleIds = []
        provider.axTrustChecker = { true }
        provider.candidateElementsProvider = { _ in [root] }
        provider.selectedTextFinder = { elements, bundleId in
            // The walk is blocking AX IPC; on the main thread it froze the UI
            // for seconds while sending from Slack.
            #expect(pthread_main_np() == 0)
            #expect(elements.count == 1)
            #expect(bundleId == NSRunningApplication.current.bundleIdentifier)
            return AccessibilitySelectedTextMatch(text: "AX selected text")
        }

        let result = await provider.selectedTextResult()

        #expect(result.value?.text == "AX selected text")
        #expect(result.warnings.isEmpty)
    }

    @Test func selectedTextWalkReadsEachElementOnceWithinTheSameVisits() {
        // The roots the walk starts from overlap as they do in an app: focused element < focused window < app.
        let tree: [String: [String]] = [
            "app": ["window", "otherWindow"],
            "window": ["toolbar", "focused"],
            "focused": ["caret"],
            "otherWindow": ["selection"],
        ]
        func walk(maxVisits: Int) -> (found: String?, read: [String]) {
            var read: [String] = []
            let found = AccessibilitySelectedTextProvider.firstMatch(
                in: ["focused", "window", "app"],
                maxVisits: maxVisits,
                isPastDeadline: { false },
                match: { node -> String? in
                    read.append(node)
                    return node == "selection" ? "selected text" : nil
                },
                children: { tree[$0] ?? [] }
            )
            return (found, read)
        }

        // Visits come in the order they always did: focused, window, app, caret, toolbar, focused, window, otherWindow,
        // caret, toolbar, focused, selection. The selection is the twelfth, so eleven visits do not reach it and twelve
        // do, as before. What changed is that a node visited again is not read again.
        let short = walk(maxVisits: 11)
        #expect(short.found == nil)
        #expect(short.read == ["focused", "window", "app", "caret", "toolbar", "otherWindow"])

        let enough = walk(maxVisits: 12)
        #expect(enough.found == "selected text")
        #expect(enough.read == ["focused", "window", "app", "caret", "toolbar", "otherWindow", "selection"])
    }

    @Test func selectedTextWalkStopsAtItsDeadlineAndSurvivesACycle() {
        var checks = 0
        let pastDeadline = AccessibilitySelectedTextProvider.firstMatch(
            in: [0], maxVisits: 100, isPastDeadline: { checks += 1; return checks > 3 },
            match: { node -> Int? in node == 50 ? node : nil }, children: { [$0 + 1] }
        )
        #expect(pastDeadline == nil)

        // An element that lists its parent as a child: the walk ends at its visit budget, having read each node once.
        var read = 0
        let cycle = AccessibilitySelectedTextProvider.firstMatch(
            in: ["a"], maxVisits: 50, isPastDeadline: { false },
            match: { _ -> String? in read += 1; return nil }, children: { $0 == "a" ? ["b"] : ["a"] }
        )
        #expect(cycle == nil)
        #expect(read == 2)
    }

    @Test func accessibilitySelectedTextIgnoresKnownBrowserOmnibox() {
        let omnibox = AccessibilityBrowserContextProvider.ElementSnapshot(
            role: kAXTextFieldRole as String,
            identifier: "AddressAndSearchBar",
            title: nil,
            description: nil,
            placeholder: nil,
            value: "excalidraw.com"
        )
        let regularField = AccessibilityBrowserContextProvider.ElementSnapshot(
            role: kAXTextFieldRole as String,
            identifier: "page-url-input",
            title: nil,
            description: nil,
            placeholder: nil,
            value: "excalidraw.com"
        )

        #expect(
            AccessibilitySelectedTextProvider.shouldIgnoreSelectedText(
                from: omnibox,
                frontmostBundleId: "com.google.Chrome"
            )
        )
        #expect(
            !AccessibilitySelectedTextProvider.shouldIgnoreSelectedText(
                from: regularField,
                frontmostBundleId: "com.google.Chrome"
            )
        )
        #expect(
            !AccessibilitySelectedTextProvider.shouldIgnoreSelectedText(
                from: omnibox,
                frontmostBundleId: "com.example.Editor"
            )
        )
    }

    @Test func accessibilitySelectedTextRequiresNonEmptySelectionRange() {
        #expect(
            AccessibilitySelectedTextProvider.resolvedSelectedText(
                selected: "excalidraw.com",
                value: "excalidraw.com",
                range: CFRange(location: 0, length: 0)
            ) == nil
        )
        #expect(
            AccessibilitySelectedTextProvider.resolvedSelectedText(
                selected: "selected domain",
                value: "selected domain",
                range: CFRange(location: 0, length: 15)
            ) == "selected domain"
        )
        #expect(
            AccessibilitySelectedTextProvider.resolvedSelectedText(
                selected: nil,
                value: "prefix selection suffix",
                range: CFRange(location: 7, length: 9)
            ) == "selection"
        )
    }

    @Test func chainedSelectedTextProviderFallsBackAfterAXMiss() async throws {
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("picky-chain-\(UUID().uuidString)"))
        pasteboard.clearContents()
        let provider = ChainedSelectedTextProvider(providers: [
            FakeSelectedTextProvider(result: .unavailable()),
            ClipboardSelectedTextProvider(
                pasteboard: pasteboard,
                keyboardCopier: {
                    pasteboard.clearContents()
                    pasteboard.setString("clipboard fallback text", forType: .string)
                    return true
                },
                pickyOwnsKeyWindowProvider: { false }
            )
        ])

        let result = await provider.selectedTextResult()

        #expect(result.value?.text == "clipboard fallback text")
    }

    @Test func unitTestsDoNotQueryTheWindowServerForActiveWindowContext() {
        var frontmostApplicationQueryCount = 0
        let provider = CGWindowPickyWindowContextProvider(frontmostApplicationProvider: {
            frontmostApplicationQueryCount += 1
            return NSWorkspace.shared.frontmostApplication
        })

        #expect(provider.activeWindowContext() == nil)
        #expect(frontmostApplicationQueryCount == 0)
    }

    @Test func regionMetadataValidatesBoundsAgainstScreen() {
        let screen = MultiDisplayScreenProvider().screenContexts()[1]
        let valid = PickyRegionScreenshotContext(label: "button", screenId: "screen2", bounds: PickyCGRect(x: 10, y: 10, width: 100, height: 80))
        let invalid = PickyRegionScreenshotContext(label: "outside", screenId: "screen2", bounds: PickyCGRect(x: 1500, y: 900, width: 100, height: 100))

        #expect(valid.validate(within: screen))
        #expect(!invalid.validate(within: screen))
    }

    // MARK: - AppleScriptBrowserContextProvider gating

    @Test func appleScriptProviderSkipsScriptWhenMultipleBrowserInstancesDetected() async {
        let scriptCalls = ScriptCallCounter()
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.google.Chrome" }
        provider.instanceCountProvider = { _ in 2 }
        provider.frontmostWindowTitleProvider = { "Anything" }
        provider.scriptRunner = { _ in
            scriptCalls.increment()
            return ""
        }

        let result = await provider.browserContextResult()

        #expect(result.value == nil)
        #expect(scriptCalls.count == 0)
        #expect(result.warnings.contains(where: { $0.contains("multiple Google Chrome instances") }))
    }

    @Test func appleScriptProviderReturnsUnavailableWhenFrontmostWindowMissingFromAppleScriptList() async {
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.google.Chrome" }
        provider.instanceCountProvider = { _ in 1 }
        provider.frontmostWindowTitleProvider = { "Personal Access Tokens (Classic)" }
        provider.scriptRunner = { _ in
            "http://localhost:5173/\nAdmin | Example\n1\nAdmin | Example\u{1F}"
        }

        let result = await provider.browserContextResult()

        #expect(result.value == nil)
        #expect(result.warnings.contains(where: { $0.contains("not visible to AppleScript") }))
    }

    @Test func appleScriptProviderReturnsValueWhenFrontmostTitleMatchesAppleScriptList() async throws {
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.google.Chrome" }
        provider.instanceCountProvider = { _ in 1 }
        provider.frontmostWindowTitleProvider = { "Picky Docs" }
        provider.scriptRunner = { _ in
            "https://example.com/picky\nPicky Docs\n2\nPicky Docs\u{1F}Other Tab\u{1F}\nselected browser text"
        }

        let result = await provider.browserContextResult()
        let context = try #require(result.value)

        #expect(context.url?.absoluteString == "https://example.com/picky")
        #expect(context.title == "Picky Docs")
        #expect(context.selectedText == "selected browser text")
        #expect(result.warnings.isEmpty)
    }

    @Test func appleScriptProviderKeepsMultilineSelectedTextFromFifthField() async throws {
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.google.Chrome" }
        provider.instanceCountProvider = { _ in 1 }
        provider.frontmostWindowTitleProvider = { "Picky Docs" }
        provider.scriptRunner = { _ in
            "https://example.com/picky\nPicky Docs\n1\nPicky Docs\u{1F}\nfirst line\nsecond line"
        }

        let result = await provider.browserContextResult()
        let context = try #require(result.value)

        #expect(context.selectedText == "first line\nsecond line")
    }

    @Test func appleScriptProviderWarnsWhenBrowserSelectedTextIsTruncated() async throws {
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.google.Chrome" }
        provider.instanceCountProvider = { _ in 1 }
        provider.frontmostWindowTitleProvider = { "Picky Docs" }
        provider.selectedTextTruncator = PickySelectedTextTruncator(maxCharacters: 5)
        provider.scriptRunner = { _ in
            "https://example.com/picky\nPicky Docs\n1\nPicky Docs\u{1F}\nabcdefg"
        }

        let result = await provider.browserContextResult()
        let context = try #require(result.value)

        #expect(context.selectedText?.contains("[truncated by Picky]") == true)
        #expect(result.warnings.contains(where: { $0.contains("Selected text truncated") }))
    }

    @Test func appleScriptProviderSkipsCrossCheckWhenFrontmostWindowTitleUnavailable() async throws {
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.google.Chrome" }
        provider.instanceCountProvider = { _ in 1 }
        provider.frontmostWindowTitleProvider = { nil }
        provider.scriptRunner = { _ in
            "https://example.com/path\nSome Title\n1\nSome Title\u{1F}"
        }

        let result = await provider.browserContextResult()
        let context = try #require(result.value)

        #expect(context.url?.absoluteString == "https://example.com/path")
        #expect(context.title == "Some Title")
    }

    @Test func appleScriptProviderTreatsZeroWindowCountAsUnavailable() async {
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.google.Chrome" }
        provider.instanceCountProvider = { _ in 1 }
        provider.frontmostWindowTitleProvider = { nil }
        provider.scriptRunner = { _ in "\n\n0\n" }

        let result = await provider.browserContextResult()

        #expect(result.value == nil)
        #expect(result.warnings.contains(where: { $0.contains("no active tab URL") }))
    }

    @Test func appleScriptProviderReturnsUnavailableForUnsupportedFrontmostBundle() async {
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.example.NotABrowser" }
        provider.instanceCountProvider = { _ in 1 }
        provider.frontmostWindowTitleProvider = { "x" }
        provider.scriptRunner = { _ in "unused" }

        let result = await provider.browserContextResult()

        #expect(result.value == nil)
        #expect(result.warnings.isEmpty)
    }

    @Test func appleScriptInstanceCountIgnoresHeadlessPlaywrightChromeArguments() {
        let arguments = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "--headless",
            "--user-data-dir=/var/folders/tmp/playwright_chromiumdev_profile-abc123",
            "--no-startup-window"
        ]

        #expect(!AppleScriptBrowserContextProvider.shouldCountBrowserInstance(arguments: arguments))
    }

    @Test func appleScriptInstanceCountKeepsRegularChromeArguments() {
        let arguments = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "--profile-directory=Default"
        ]

        #expect(AppleScriptBrowserContextProvider.shouldCountBrowserInstance(arguments: arguments))
        #expect(AppleScriptBrowserContextProvider.shouldCountBrowserInstance(arguments: nil))
    }

    /// Regression test for the "picky CLI freezes Picky.app" beachball: a hung
    /// browser used to block the main actor on `NSAppleScript.executeAndReturnError`.
    /// The provider must instead fall back to `.unavailable` once the wall-clock
    /// `scriptExecutionTimeout` elapses, so the await on the main actor unblocks.
    @Test func appleScriptProviderReturnsUnavailableWhenRunnerExceedsExecutionTimeout() async {
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.google.Chrome" }
        provider.instanceCountProvider = { _ in 1 }
        provider.frontmostWindowTitleProvider = { "Picky Docs" }
        provider.scriptExecutionTimeout = 0.1
        provider.scriptRunner = { _ in
            Thread.sleep(forTimeInterval: 1.0)
            return "https://example.com/picky\nPicky Docs\n1\nPicky Docs\u{1F}\n"
        }

        let result = await provider.browserContextResult()

        #expect(result.value == nil)
        #expect(result.warnings.contains(where: { $0.contains("timed out") }))
    }

    @Test func appleScriptProviderDoesNotBlockTheMainActorWhileRunnerHangs() async {
        var provider = AppleScriptBrowserContextProvider()
        provider.frontmostBundleIdProvider = { "com.google.Chrome" }
        provider.instanceCountProvider = { _ in 1 }
        provider.frontmostWindowTitleProvider = { "Picky Docs" }
        provider.scriptExecutionTimeout = 0.2
        let release = DispatchSemaphore(value: 0)
        let runnerFinished = ScriptCallCounter()
        provider.scriptRunner = { _ in
            // Hangs like an unresponsive browser until the test releases it (5 s cap so a regression cannot deadlock).
            _ = release.wait(timeout: .now() + 5)
            runnerFinished.increment()
            return ""
        }

        let result = await provider.browserContextResult()

        #expect(result.value == nil)
        #expect(runnerFinished.count == 0, "browserContextResult must return on scriptExecutionTimeout before the runner finishes")
        release.signal()
    }
}

private final class ScriptCallCounter: @unchecked Sendable {
    private(set) var count = 0
    func increment() { count += 1 }
}

struct PickyChainedBrowserContextProviderTests {
    private struct Stub: PickyAdvancedBrowserContextProviding {
        let result: PickyContextCaptureResult<PickyBrowserContext>
        func browserContextResult() async -> PickyContextCaptureResult<PickyBrowserContext> { result }
    }

    @Test func chainReturnsFirstValueAndCarriesEarlierWarnings() async throws {
        let chain = ChainedBrowserContextProvider(providers: [
            Stub(result: .unavailable(warnings: ["first failed"])),
            Stub(result: .value(PickyBrowserContext(url: URL(string: "https://example.com"), title: "T", selectedText: nil), warnings: ["AX used"])),
            Stub(result: .value(PickyBrowserContext(url: URL(string: "https://other.com"), title: "X", selectedText: nil)))
        ])

        let result = await chain.browserContextResult()
        let context = try #require(result.value)

        #expect(context.url?.absoluteString == "https://example.com")
        #expect(context.title == "T")
        #expect(result.warnings == ["first failed", "AX used"])
    }

    @Test func chainReturnsUnavailableWithAllWarningsWhenEveryProviderFails() async {
        let chain = ChainedBrowserContextProvider(providers: [
            Stub(result: .unavailable(warnings: ["a"])),
            Stub(result: .unavailable(warnings: ["b", "c"]))
        ])

        let result = await chain.browserContextResult()

        #expect(result.value == nil)
        #expect(result.warnings == ["a", "b", "c"])
    }
}

struct PickyAccessibilityBrowserContextProviderTests {
    @Test func accessibilityProviderReturnsTitleOnlyWhenURLLookupFails() async throws {
        var provider = AccessibilityBrowserContextProvider()
        provider.frontmostApplicationProvider = { NSRunningApplication.current }
        provider.axTrustChecker = { true }
        provider.supportedBundleIds = [NSRunningApplication.current.bundleIdentifier ?? ""]
        provider.titleExtractor = { _ in "  Personal Access Tokens (Classic)  " }
        provider.urlExtractor = { _, _ in nil }

        let result = await provider.browserContextResult()
        let context = try #require(result.value)

        #expect(context.title == "Personal Access Tokens (Classic)")
        #expect(context.url == nil)
    }

    @Test func accessibilityProviderReturnsURLAndTitleWhenBothPresent() async throws {
        var provider = AccessibilityBrowserContextProvider()
        provider.frontmostApplicationProvider = { NSRunningApplication.current }
        provider.axTrustChecker = { true }
        provider.supportedBundleIds = [NSRunningApplication.current.bundleIdentifier ?? ""]
        provider.titleExtractor = { _ in "GitHub" }
        provider.urlExtractor = { _, _ in
            // The omnibox search walks the AX tree; it must not block the UI.
            #expect(pthread_main_np() == 0)
            return "https://github.com/settings/tokens"
        }

        let result = await provider.browserContextResult()
        let context = try #require(result.value)

        #expect(context.title == "GitHub")
        #expect(context.url?.absoluteString == "https://github.com/settings/tokens")
    }

    @Test func accessibilityProviderPrependsHTTPSWhenURLLacksScheme() async throws {
        var provider = AccessibilityBrowserContextProvider()
        provider.frontmostApplicationProvider = { NSRunningApplication.current }
        provider.axTrustChecker = { true }
        provider.supportedBundleIds = [NSRunningApplication.current.bundleIdentifier ?? ""]
        provider.titleExtractor = { _ in nil }
        provider.urlExtractor = { _, _ in "github.com/settings/tokens" }

        let result = await provider.browserContextResult()
        let context = try #require(result.value)

        #expect(context.url?.absoluteString == "https://github.com/settings/tokens")
    }

    @Test func accessibilityProviderReturnsUnavailableForUnsupportedBundle() async {
        var provider = AccessibilityBrowserContextProvider()
        provider.frontmostApplicationProvider = { NSRunningApplication.current }
        provider.axTrustChecker = { true }
        provider.supportedBundleIds = ["com.example.NotABrowser"]
        provider.titleExtractor = { _ in "X" }

        let result = await provider.browserContextResult()

        #expect(result.value == nil)
        #expect(result.warnings.isEmpty)
    }

    @Test func accessibilityProviderReturnsUnavailableWithWarningWhenAXNotTrusted() async {
        var provider = AccessibilityBrowserContextProvider()
        provider.frontmostApplicationProvider = { NSRunningApplication.current }
        provider.axTrustChecker = { false }
        provider.supportedBundleIds = [NSRunningApplication.current.bundleIdentifier ?? ""]
        provider.titleExtractor = { _ in "X" }

        let result = await provider.browserContextResult()

        #expect(result.value == nil)
        #expect(result.warnings.contains(where: { $0.contains("Accessibility permission") }))
    }

    @Test func defaultURLExtractorReturnsNilForBundlesWithoutOmniboxMapping() {
        let pid = ProcessInfo.processInfo.processIdentifier
        #expect(AccessibilityBrowserContextProvider.defaultURLExtractor(pid: pid, bundleId: "com.apple.Safari") == nil)
        #expect(AccessibilityBrowserContextProvider.defaultURLExtractor(pid: pid, bundleId: "company.thebrowser.Browser") == nil)
        #expect(AccessibilityBrowserContextProvider.defaultURLExtractor(pid: pid, bundleId: "com.example.NotABrowser") == nil)
    }

    @Test func accessibilityOmniboxHeuristicsRecognizeIdentifierAndLocalizedLabels() throws {
        let target = try #require(AccessibilityBrowserContextProvider.omniboxTarget(for: "com.google.Chrome"))
        let identifierSnapshot = AccessibilityBrowserContextProvider.ElementSnapshot(
            role: kAXTextFieldRole as String,
            identifier: "AddressAndSearchBar",
            title: nil,
            description: nil,
            placeholder: nil,
            value: "https://github.com/example/product/pull/1005"
        )
        let localizedSnapshot = AccessibilityBrowserContextProvider.ElementSnapshot(
            role: kAXTextFieldRole as String,
            identifier: nil,
            title: nil,
            description: "주소 및 검색창",
            placeholder: nil,
            value: "github.com/example/product/pull/1005"
        )

        #expect(AccessibilityBrowserContextProvider.isExplicitOmnibox(identifierSnapshot, target: target))
        #expect(AccessibilityBrowserContextProvider.isExplicitOmnibox(localizedSnapshot, target: target))
    }

    @Test func accessibilityURLHeuristicsAcceptBrowserURLValuesAndRejectPlainText() {
        #expect(AccessibilityBrowserContextProvider.looksLikeBrowserURL("https://github.com/example/product/pull/1005"))
        #expect(AccessibilityBrowserContextProvider.looksLikeBrowserURL("github.com/example/product/pull/1005"))
        #expect(AccessibilityBrowserContextProvider.looksLikeBrowserURL("localhost:5173/admin"))
        #expect(!AccessibilityBrowserContextProvider.looksLikeBrowserURL("search query with spaces"))
        #expect(!AccessibilityBrowserContextProvider.looksLikeBrowserURL("jonghak@example.com"))
    }

    @Test func accessibilityProviderReturnsUnavailableWhenNoTitleAndNoURL() async {
        var provider = AccessibilityBrowserContextProvider()
        provider.frontmostApplicationProvider = { NSRunningApplication.current }
        provider.axTrustChecker = { true }
        provider.supportedBundleIds = [NSRunningApplication.current.bundleIdentifier ?? ""]
        provider.titleExtractor = { _ in nil }
        provider.urlExtractor = { _, _ in nil }

        let result = await provider.browserContextResult()

        #expect(result.value == nil)
        #expect(result.warnings.contains(where: { $0.contains("no AX title/URL") }))
    }
}
