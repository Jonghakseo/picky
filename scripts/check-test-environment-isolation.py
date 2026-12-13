#!/usr/bin/env python3
"""Fail closed when default Swift tests can affect the logged-in macOS session."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI_EFFECT_GATE = "@Test(.enabled(if: PickyRuntimeEnvironment.runsPrePushUIEffectTests))"
UI_EFFECT_TESTS = {
    # Hub lifecycle tests restore the test host's activation policy and prior
    # foreground app in defer, and remain enabled only in isolated UI hosts.
    ("PickyTests/PickyHubWindowLifecycleTests.swift", "openMinimizeReopenAndClosePreserveTheHubApplicationLifecycle"),
    ("PickyTests/PickyIMETextViewTests.swift", "responderActionsUndoAndRedoTheFocusedEditorsPrivateHistory"),
    ("PickyTests/PickyHubNativeFocusTests.swift", "dismissingTheProductionModalReturnsKeyboardActivationToItsTrigger"),
    ("PickyTests/PickyHUDUnreadFocusRoutingTests.swift", "sessionFocusedFromAnotherWindowClosesOnFirstCommandW"),
    ("PickyTests/PickyHubFocusPerformanceTests.swift", "productionHubFocusTransitionsMeetTheLocalLatencyBudget"),
    ("PickyTests/PickySecureSurfaceWindowCoordinatorTests.swift", "secureSuppressionAndRestorationUpdateTheHUDActualVisibilityStore"),
    ("PickyTests/PickyInstantPopoverTests.swift", "contentUpdatesOfAnUnchangedSizeLeaveTheShownPopoverWindowInPlace"),
    ("PickyTests/PickyInstantPopoverTests.swift", "hidingTheAnchorsPageClosesThePopoverAndClearsTheBinding"),
}
UI_EFFECT_HELPERS: set[tuple[str, str]] = set()
UI_EFFECT_CALLERS = {
    ("PickyTests/PickyIMETextViewTests.swift", "responderActionsUndoAndRedoTheFocusedEditorsPrivateHistory"),
    ("PickyTests/PickyHubNativeFocusTests.swift", "dismissingTheProductionModalReturnsKeyboardActivationToItsTrigger"),
    ("PickyTests/PickyHUDUnreadFocusRoutingTests.swift", "sessionFocusedFromAnotherWindowClosesOnFirstCommandW"),
    ("PickyTests/PickyHubFocusPerformanceTests.swift", "productionHubFocusTransitionsMeetTheLocalLatencyBudget"),
    ("PickyTests/PickySecureSurfaceWindowCoordinatorTests.swift", "secureSuppressionAndRestorationUpdateTheHUDActualVisibilityStore"),
    ("PickyTests/PickyInstantPopoverTests.swift", "contentUpdatesOfAnUnchangedSizeLeaveTheShownPopoverWindowInPlace"),
    ("PickyTests/PickyInstantPopoverTests.swift", "hidingTheAnchorsPageClosesThePopoverAndClearsTheBinding"),
} | UI_EFFECT_HELPERS
UI_EFFECT_CALL = re.compile(
    r"\.(?:makeKeyAndOrderFront|orderFrontRegardless|orderFront|makeKey)\s*\(|"
    r"\b(?:window|panel|hud)\.isVisible\s*=\s*true|"
    r"\bNSApp\.activate\s*\(|"
    r"\bNSApplication\.shared\.activate\s*\("
)
FORBIDDEN_TEST_BOUNDARY_CALL = re.compile(
    r"\bSecItem(?:Add|CopyMatching|Delete|Update)\s*\(|"
    r"\bAVAudioEngine\s*\(|"
    r"\bAVCaptureDevice\.requestAccess\s*\(|"
    r"\bSFSpeechRecognizer\.requestAuthorization\s*\(|"
    r"\bCGEvent\.tapCreate\s*\(|"
    r"\bNSEvent\.add(?:Local|Global)MonitorForEvents\s*\(|"
    r"\bUserDefaults\.standard\.(?:set|removeObject|removePersistentDomain|register)\s*\("
)
EVENT_MONITOR_INSTALL_CALL = re.compile(
    r"\bCGEvent\.tapCreate\s*\(|"
    r"\bNSEvent\.add(?:Local|Global)MonitorForEvents\s*\("
)
FUNCTION_DECLARATION = re.compile(r"\bfunc\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(")

REQUIRED_BOUNDARY_SNIPPETS = {
    "Picky/PickyAdvancedContext.swift": {
        "PickyRuntimeEnvironment.allowsUserEnvironmentEffects && AXIsProcessTrusted()": 1,
        "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }": 1,
        "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return nil }": 1,
    },
    "Picky/Context/AccessibilityBrowserContextProvider.swift": {
        "PickyRuntimeEnvironment.allowsUserEnvironmentEffects && AXIsProcessTrusted()": 1,
    },
    "Picky/Context/PickyAnnotationSceneMonitor.swift": {
        "window: PickyRuntimeEnvironment.allowsUserEnvironmentEffects": 1,
    },
    "Picky/Sessions/PickyGitRepositoryStatus.swift": {
        "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }": 1,
    },
    "Picky/Sessions/PickyGitHubPullRequestStatus.swift": {
        "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }": 1,
    },
}

REQUIRED_GUARDS = {
    "Picky/Context/PickyAppSupport.swift": "unit-tests.\\(ProcessInfo.processInfo.processIdentifier)",
    "Picky/QuickInput/QuickInputPanelManager.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else {",
    "Picky/Hub/Components/PickyHubModal.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }",
    "Picky/Companion/CompanionManager.swift": "if PickyRuntimeEnvironment.allowsUserEnvironmentEffects {",
    "Picky/Companion/Dictation/GlobalPushToTalkShortcutMonitor.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }",
    "Picky/BuddyDictationManager.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }",
    "Picky/Shortcuts/ShortcutCaptureRecorder.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }",
    "Picky/HUD/Conversation/PickyConversationComposerView.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }",
    "Picky/HUD/PickyHUDView.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }",
    "Picky/Overlay/PickyInkCaptureController.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }",
    "Picky/Context/PickyAnnotationSceneMonitor.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }",
    "Picky/Context/PickySystemPermissionGateway.swift": "guard isRunningUnitTests() else { return }",
    "Picky/Localization/LocaleManager.swift": "if PickyRuntimeEnvironment.allowsUserEnvironmentEffects {",
    "Picky/App/WindowPositionManager.swift": "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }",
    "Picky/Companion/AzureOpenAI/AzureOpenAIKeychainStore.swift": "guard allowsKeychainAccess else { return nil }",
    "Picky/PickyApp.swift": "PickyRuntimeEnvironment.resetUnitTestUserDefaults()",
}


def fail(message: str) -> None:
    print(f"❌ test environment isolation: {message}", file=sys.stderr)
    raise SystemExit(1)


INJECTED_LOCAL_MONITOR_CONTROLLERS = (
    "PickyDockReorderDragController",
)
INJECTED_LOCAL_MONITOR_FILE = "Picky/HUD/Dock/PickyHUDDockReorderDragController.swift"
INJECTED_LOCAL_MONITOR_DEFAULT = re.compile(
    r"installLocalMonitor:\s*@escaping\s+LocalEventMonitorInstaller\s*=\s*"
    r"\{\s*mask,\s*handler\s+in\s*"
    r"NSEvent\.addLocalMonitorForEvents\(matching:\s*mask,\s*handler:\s*handler\)\s*\}",
    re.DOTALL,
)
INJECTED_LOCAL_MONITOR_CALL = re.compile(
    r"\b(?:CGEvent\.tapCreate|NSEvent\.add(?:Local|Global)MonitorForEvents)\s*\("
)


def swift_braced_block(source: str, declaration: re.Pattern[str]) -> str | None:
    match = declaration.search(source)
    if match is None:
        return None
    opening = source.find("{", match.end())
    if opening < 0:
        return None
    depth = 0
    for index in range(opening, len(source)):
        if source[index] == "{":
            depth += 1
        elif source[index] == "}":
            depth -= 1
            if depth == 0:
                return source[opening + 1:index]
    return None


def injected_local_monitor_controller_is_valid(source: str, controller: str) -> bool:
    controller_body = swift_braced_block(
        source,
        re.compile(rf"\bfinal\s+class\s+{re.escape(controller)}\b"),
    )
    if controller_body is None:
        return False
    if not re.search(r"\bprivate\s+let\s+allowsUserEnvironmentEffects\s*:\s*Bool\b", controller_body):
        return False
    if "allowsUserEnvironmentEffects: Bool = PickyRuntimeEnvironment.allowsUserEnvironmentEffects" not in controller_body:
        return False
    if "self.allowsUserEnvironmentEffects = allowsUserEnvironmentEffects" not in controller_body:
        return False
    if len(INJECTED_LOCAL_MONITOR_CALL.findall(controller_body)) != 1:
        return False
    if len(INJECTED_LOCAL_MONITOR_DEFAULT.findall(controller_body)) != 1:
        return False
    if len(re.findall(r"\bfunc\s+begin\s*\(", controller_body)) != 1:
        return False
    if controller_body.count("installLocalMonitor(") != 1:
        return False

    begin_body = swift_braced_block(controller_body, re.compile(r"\bfunc\s+begin\s*\("))
    if begin_body is None:
        return False
    install_at = begin_body.find("installLocalMonitor(")
    if install_at < 0:
        return False
    guard_match = re.search(
        r"\bguard\s+allowsUserEnvironmentEffects(?:\s*,[^\n{]+)?\s+else\s*\{\s*return\s*\}",
        begin_body[:install_at],
    )
    return guard_match is not None


def injected_local_monitor_file_is_valid(source: str, controllers: tuple[str, ...]) -> bool:
    return (
        len(INJECTED_LOCAL_MONITOR_CALL.findall(source)) == len(controllers)
        and all(injected_local_monitor_controller_is_valid(source, controller) for controller in controllers)
    )


def validate_injected_local_monitor_guards() -> None:
    source = (ROOT / INJECTED_LOCAL_MONITOR_FILE).read_text()
    if not injected_local_monitor_file_is_valid(source, INJECTED_LOCAL_MONITOR_CONTROLLERS):
        fail(
            f"{INJECTED_LOCAL_MONITOR_FILE} must default each injected allowsUserEnvironmentEffects "
            "property to PickyRuntimeEnvironment.allowsUserEnvironmentEffects and guard it before installing a monitor"
        )


def validate_injected_local_monitor_guard_fixtures() -> None:
    valid = """
    final class Fixture {
        private let allowsUserEnvironmentEffects: Bool
        init(allowsUserEnvironmentEffects: Bool = PickyRuntimeEnvironment.allowsUserEnvironmentEffects,
             installLocalMonitor: @escaping LocalEventMonitorInstaller = { mask, handler in
                 NSEvent.addLocalMonitorForEvents(matching: mask, handler: handler)
             }) {
            self.allowsUserEnvironmentEffects = allowsUserEnvironmentEffects
        }
        func begin() {
            guard allowsUserEnvironmentEffects else { return }
            installLocalMonitor(.leftMouseUp) { event in event }
        }
    }
    """
    if not injected_local_monitor_file_is_valid(valid, ("Fixture",)):
        fail("injected monitor guard fixture rejected the protected controller")
    for mutation in (
        ("Bool = PickyRuntimeEnvironment.allowsUserEnvironmentEffects", "Bool = true"),
        ("guard allowsUserEnvironmentEffects else { return }", "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }"),
        ("guard allowsUserEnvironmentEffects else { return }\n            installLocalMonitor", "installLocalMonitor"),
    ):
        broken = valid.replace(*mutation)
        if injected_local_monitor_file_is_valid(broken, ("Fixture",)):
            fail("injected monitor guard fixture accepted an unprotected controller")
    if injected_local_monitor_file_is_valid(
        valid + "\nNSEvent.addGlobalMonitorForEvents(matching: .leftMouseUp, handler: { _ in })",
        ("Fixture",),
    ):
        fail("injected monitor guard fixture accepted an unverified monitor installer")


def test_functions(source: str) -> dict[str, bool]:
    functions: dict[str, bool] = {}
    pending_gate = False
    for line in source.splitlines():
        stripped = line.strip()
        if stripped == UI_EFFECT_GATE:
            pending_gate = True
            continue
        match = FUNCTION_DECLARATION.search(line)
        if match:
            functions[match.group(1)] = pending_gate
            pending_gate = False
        elif stripped and not stripped.startswith("@"):
            pending_gate = False
    return functions


def validate_ui_effect_tests() -> None:
    observed_effect_callers: set[tuple[str, str]] = set()
    observed_gated_tests: set[tuple[str, str]] = set()

    for path in sorted((ROOT / "PickyTests").glob("*.swift")):
        relative = path.relative_to(ROOT).as_posix()
        source = path.read_text()
        functions = test_functions(source)
        current_function: str | None = None
        for line_number, line in enumerate(source.splitlines(), start=1):
            match = FUNCTION_DECLARATION.search(line)
            if match:
                current_function = match.group(1)
            if not UI_EFFECT_CALL.search(line):
                continue
            if current_function is None:
                fail(f"{relative}:{line_number} UI-effect call is outside a test function")
            key = (relative, current_function)
            observed_effect_callers.add(key)
            if key not in UI_EFFECT_CALLERS:
                fail(f"{relative}:{line_number} {current_function} is not in the UI-effect caller allowlist")
            if key not in UI_EFFECT_HELPERS and not functions.get(current_function, False):
                fail(f"{relative}:{line_number} {current_function} lacks the pre-push-only Swift Testing gate")

        for function, is_gated in functions.items():
            if is_gated:
                observed_gated_tests.add((relative, function))

    if observed_effect_callers != UI_EFFECT_CALLERS:
        missing = sorted(UI_EFFECT_CALLERS - observed_effect_callers)
        extra = sorted(observed_effect_callers - UI_EFFECT_CALLERS)
        fail(f"UI-effect caller allowlist drifted, missing={missing}, extra={extra}")
    if observed_gated_tests != UI_EFFECT_TESTS:
        missing = sorted(UI_EFFECT_TESTS - observed_gated_tests)
        extra = sorted(observed_gated_tests - UI_EFFECT_TESTS)
        fail(f"pre-push UI-effect gates drifted, missing={missing}, extra={extra}")

def validate_test_boundary_calls() -> None:
    for path in sorted((ROOT / "PickyTests").rglob("*.swift")):
        relative = path.relative_to(ROOT).as_posix()
        for line_number, line in enumerate(path.read_text().splitlines(), start=1):
            if FORBIDDEN_TEST_BOUNDARY_CALL.search(line):
                fail(f"{relative}:{line_number} directly reaches a user-environment boundary")


def validate_runtime_guards() -> None:
    validate_injected_local_monitor_guards()
    for relative, required_snippet in REQUIRED_GUARDS.items():
        source = (ROOT / relative).read_text()
        if required_snippet not in source:
            fail(f"{relative} lost required guard: {required_snippet}")

    for relative, required_snippets in REQUIRED_BOUNDARY_SNIPPETS.items():
        source = (ROOT / relative).read_text()
        for required_snippet, minimum_count in required_snippets.items():
            if source.count(required_snippet) < minimum_count:
                fail(
                    f"{relative} lost boundary guard: {required_snippet} "
                    f"(expected at least {minimum_count})"
                )

    buddy_source = (ROOT / "Picky/BuddyDictationManager.swift").read_text()
    for required_snippet in (
        "private lazy var audioEngine = AVAudioEngine()",
        "private func stopAudioEngineAndRemoveInputTap()",
        "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }",
    ):
        if required_snippet not in buddy_source:
            fail(f"Picky/BuddyDictationManager.swift lost audio isolation guard: {required_snippet}")

    standard_defaults_callers: list[str] = []
    unguarded_monitor_installers: list[str] = []
    for path in sorted((ROOT / "Picky").rglob("*.swift")):
        relative = path.relative_to(ROOT).as_posix()
        lines = path.read_text().splitlines()
        if relative != "Picky/Context/PickyAppSupport.swift":
            for line_number, line in enumerate(lines, start=1):
                if "UserDefaults.standard" in line or "UserDefaults = .standard" in line:
                    standard_defaults_callers.append(f"{relative}:{line_number}")
                if "@AppStorage" in line and "store:" not in "\n".join(lines[line_number - 1:line_number + 3]):
                    standard_defaults_callers.append(f"{relative}:{line_number} (@AppStorage without isolated store)")

        for index, line in enumerate(lines):
            if relative == INJECTED_LOCAL_MONITOR_FILE:
                continue
            if line.lstrip().startswith("//") or not EVENT_MONITOR_INSTALL_CALL.search(line):
                continue
            function_start = next(
                (candidate for candidate in range(index, -1, -1) if FUNCTION_DECLARATION.search(lines[candidate])),
                None,
            )
            if function_start is None:
                unguarded_monitor_installers.append(f"{relative}:{index + 1} (outside a function)")
                continue
            enclosing_function_region = "\n".join(lines[function_start:index])
            if "guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else" not in enclosing_function_region:
                function_name = FUNCTION_DECLARATION.search(lines[function_start]).group(1)
                unguarded_monitor_installers.append(f"{relative}:{index + 1} ({function_name})")

    if standard_defaults_callers:
        fail(f"production UserDefaults.standard bypasses isolated routing: {standard_defaults_callers}")
    if unguarded_monitor_installers:
        fail(f"event monitor installers lack fail-closed runtime guards: {unguarded_monitor_installers}")


def validate_pre_push_gate() -> None:
    pre_push_path = ROOT / "scripts/pre-push-checks.sh"
    pre_push = pre_push_path.read_text()
    assignment = "TEST_RUNNER_PICKY_PRE_PUSH_UI_EFFECT_TESTS=1"
    if pre_push.count(assignment) != 1:
        fail(f"pre-push must opt into UI-effect tests exactly once with {assignment}")
    if "env PICKY_PRE_PUSH_UI_EFFECT_TESTS=1" in pre_push:
        fail("pre-push must pass UI-effect opt-in through Xcode's TEST_RUNNER_ environment bridge")

    if "UI_EFFECT_TEST_ENV=(" not in pre_push or 'env "${UI_EFFECT_TEST_ENV[@]}" xcodebuild' not in pre_push:
        fail("pre-push must pass the UI-effect opt-in through its single TEST_RUNNER_ environment array")

    swift_test_commands = [
        line for line in pre_push.splitlines()
        if "xcodebuild" in line and re.search(r"\btest\b|\$XCODE_TEST_ACTION\b", line)
    ]
    if len(swift_test_commands) != 1:
        fail("pre-push must keep one shared Swift test command implementation for regular and performance selectors")
    if "XCODE_TEST_ACTION=test-without-building" not in pre_push or "build-for-testing" not in pre_push:
        fail("isolated UI mode must compile once and launch each contract with test-without-building")
    if "-only-testing:PickyTests/PickyHubFocusPerformanceTests" not in pre_push:
        fail("pre-push --hub-focus-perf mode must select only the Hub focus performance suite")
    if "-skip-testing:PickyTests/PickyHubFocusPerformanceTests" not in pre_push:
        fail("the regular Swift suite must exclude the performance test so it executes only once")
    if "HUB_FOCUS_PERF_ONLY=true run_picky_tests \"$selected_test\"" not in pre_push:
        fail("isolated UI mode must give the performance contract a fresh host")
    if "HUB_FOCUS_PERF_ONLY=true run_picky_tests\necho" in pre_push:
        fail("local pre-push must not run the focus performance gate")
    for required in (
        '"TEST_RUNNER_PICKY_PRE_PUSH_UI_EFFECT_TESTS=0"',
        '"TEST_RUNNER_PICKY_UI_TEST_SESSION="',
        '"TEST_RUNNER_PICKY_UI_TEST_SESSION=isolated"',
        '${RUNNER_ENVIRONMENT:-}',
        'github-hosted',
        'validate-ui-effect-test-log.py',
    ):
        if required not in pre_push:
            fail(f"pre-push lost its desktop isolation boundary: {required}")
    if "test_hub_focus_perf_runner.py" not in pre_push:
        fail("pre-push must verify the Hub focus report and executed test evidence after xcodebuild")

    # The local VM gate's guest script is the only other opt-in. It runs inside
    # a disposable Apple Virtualization guest and must refuse any other
    # hardware before it can reach the opt-in (docs/test-desktop-isolation.md).
    guest_path = ROOT / "scripts/vm-ui-gate/guest-run.sh"
    if guest_path.exists():
        guest = guest_path.read_text()
        guard = guest.find("VirtualMac*)")
        refusal = guest.find("exit 78", guard)
        opt_in = guest.find(assignment)
        if guard < 0 or refusal < 0 or opt_in < 0 or not guard < refusal < opt_in:
            fail("vm-ui-gate guest must refuse non-VirtualMac hardware (exit 78) before opting into UI-effect tests")
        if guest.count(assignment) != 1 or "validate-ui-effect-test-log.py" not in guest:
            fail("vm-ui-gate guest must opt in once and verify each contract's executed-test log")

    for shell_script in sorted((ROOT / "scripts").rglob("*.sh")):
        if shell_script in (pre_push_path, guest_path):
            continue
        if assignment in shell_script.read_text():
            fail(f"{shell_script.relative_to(ROOT)} must not opt into UI-effect tests")

    scheme = (ROOT / "Picky.xcodeproj/xcshareddata/xcschemes/Picky.xcscheme").read_text()
    test_action = scheme.split("<TestAction", 1)[1].split("</TestAction>", 1)[0]
    if "PickyUITests" in test_action:
        fail("PickyUITests must stay excluded from the shared default TestAction")


def ui_effect_selectors(source_root: Path) -> list[str]:
    selectors = []
    for path in sorted((source_root / "PickyTests").glob("*.swift")):
        source = path.read_text()
        gated = [name for name, enabled in test_functions(source).items() if enabled]
        if not gated:
            continue
        if not re.search(rf"\b(?:struct|class)\s+{re.escape(path.stem)}\b", source):
            fail(f"UI suite does not match its filename: {path.name}")
        selectors.extend(f"{path.stem}/{name}()" for name in gated)
    if not selectors:
        fail("no UI-effect tests discovered; an empty run is not validation")
    if not any(value.startswith("PickyHubFocusPerformanceTests/") for value in selectors):
        fail("source under test has no Hub focus performance contract")
    return selectors


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ui-effect-selectors", action="store_true")
    parser.add_argument("--source-root", type=Path, default=ROOT)
    args = parser.parse_args()
    if args.ui_effect_selectors:
        print("\n".join(ui_effect_selectors(args.source_root)))
        return
    validate_injected_local_monitor_guard_fixtures()
    validate_ui_effect_tests()
    validate_test_boundary_calls()
    validate_runtime_guards()
    validate_pre_push_gate()
    print("✅ test environment isolation guard passed")


if __name__ == "__main__":
    main()
