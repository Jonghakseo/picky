"""The desktop pages' design tokens, read from the Swift HUD and Hub by `extract-tokens.py`.

Every named constant under the scanned Swift folders becomes a token, or is listed in EXCLUDED with a reason:
sizes, opacities, limits, durations, colors, and animations declared as `static let` or as a computed `static var`.
A new Swift constant therefore appears here without a change to this file. Swift literals written straight into a
view have no name; the shadows and animations among them are named in INLINE, and the run fails on one that is not.

How a value comes out:

- Fixed numbers, and Swift formulas over fixed numbers, are computed here. CSS and TypeScript then agree by
  construction, and the formula stays readable in the CSS comment.
- A formula over the live app font scale stays a formula: `calc()` in CSS and a function in TypeScript.
- A color at an opacity of a themable color is `color-mix()` over that color's variable, so it follows a user theme.
- Lengths are px, durations are ms, counts, ratios and opacities are bare numbers, and booleans are 0 or 1 in CSS.
- A SwiftUI spring becomes a `linear()` easing sampled from the spring's own equation, with the time it needs to settle.
- A shadow is a whole `box-shadow`. Its blur is twice the SwiftUI radius: CSS blur is two standard deviations wide
  and SwiftUI's radius is one, as far as it can be judged by eye (parity row P05-182).
"""

from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import swift_constants as swift

# (group, files or folders). The group is the first part of a token's name.
SOURCES: list[tuple[str, list[str]]] = [
    ("hud", ["Picky/HUD", "Picky/DesignSystem.swift"]),
    ("hub", ["Picky/Hub"]),
    ("quick-input", ["Picky/QuickInput"]),
    ("floating-chrome", ["Picky/Overlay/PickyFloatingChromeSurface.swift"]),
    ("toggle", ["Picky/PickyToggleStyles.swift"]),
    ("settings", ["Picky/App/Settings/PickySettings.swift"]),
]
SETTINGS_TYPES = {"PickyHUDCardSize", "PickyFontScales", "PickySettings"}

# Constants that are not design values, by regular expression over the full Swift name, each with the reason.
# An entry that matches nothing fails the run.
EXCLUDED: dict[str, str] = {
    r"\.defaultValue$": "SwiftUI environment and preference plumbing",
    r"(KeyCode|HistoryNavigationPolicy\.newline)$": "macOS virtual key codes",
    r"LogThreshold$": "when a slow layout is logged",
    r"^PickyHUDFocusDiagnostics\.": "diagnostics",
    r"(Bytes|SourceLength|cacheCountLimit|CacheLimit|maximumCached\w+|reportedLayoutsLimit|tileWidth|rememberedIDLimit)$": "memory and file limits of the Swift code",
    r"^PickyReviewLimits\.maxListedFiles$|^PickyReviewSyntaxEngine\.maximumLength$|^PickyReviewFindModel\.matchLimit$": "work limits of the Swift review engine",
    r"^PickyReviewHostLoader\.|^PickyConnectorClient\.|^PickyComposerSender\.": "time limits of requests, which client-core owns",
    r"^PickyBackgroundWorkFooterPresentation\.maximumReportedDuration$": "guards a date calculation",
    r"^PickyHubConversationReplyTarget\.timestampTolerance$": "compares timestamps",
    r"^PickyHUDModalAlert\.windowLevel$": "an AppKit window level",
    r"^PickyHUDTypography\.": "in tokens.css as --hud-size-* and --hud-type-*",
    r"^PickyHUDDockMetrics\.(medium|notchShoulder)$": "part of the dock presets below",
    r"^PickySettings\.maxStored": "a storage limit",
    r"^PickyReviewMetrics\.(lineHeight|fileHeaderHeight|hunkHeight|noticeHeight|codeCharacterWidth|numberColumnWidth)$"
    r"|^PickyReview(Diff|Split|File)Gutter\.(numberWidth|markerX|affordanceX|textX)$|^PickyReviewDraftCell\.height$"
    r"|^PickyBubbleTimestampAccessory\.reserve$": "measured from the Mac font while drawing; a page measures or lays out its own text",
    r"^PickyReviewFonts\.": "Mac fonts at sizes of tokens.css; the review pages use the --hud-type-* roles",
}

# Swift names that do not say their unit. Everything else follows from the declared type and the name (`unit_of`).
UNITS: dict[str, str] = {
    "PickyFontScales.defaults": "number",
    "PickyHubCalendarWeekGrid.visibleHours": "number",
}
RATIO_NAME = re.compile(r"(Opacity|Tint|Fraction|Ratio|Multiple|Aspect|Share|Scale|Location|Snap\w*Threshold)$")
MS_NAME = re.compile(r"(Duration|cycle)$")

# Shadows and animations written into views, by the enclosing Swift type and the literal, with the token's name.
# The value is still read from Swift: a changed literal is an unknown one, and the run fails until it is looked at.
INLINE: dict[tuple[str, str], str] = {
    ("PickyReportViewerWindowView", ".easeInOut(duration: 0.2)"): "hud-motion-report-scroll",
    ("PickyReportViewerWindowView", ".shadow(color: .black.opacity(0.18), radius: 12, x: 0, y: 8)"): "hud-shadow-report-outline",
    ("PickyNotifyBubbleView", ".easeInOut(duration: 0.16)"): "hud-motion-bubble-expand",
    ("PickyUserBubbleView", ".easeInOut(duration: 0.16)"): "hud-motion-bubble-expand",
    ("PickyOpenAsReportHoverIconModifier", ".easeOut(duration: 0.12)"): "hud-motion-bubble-action-reveal",
    ("PickyQuestionBubbleView", ".easeInOut(duration: 0.18)"): "hud-motion-question-collapse",
    ("PickyComposerAutocompletePanelView", ".shadow(color: .black.opacity(0.18), radius: 12, x: 0, y: 8)"): "hud-shadow-autocomplete",
    # The keyboard hints that show while Command is held, and what they replace.
    ("PickyComposerUtilityPanelButton", ".easeOut(duration: 0.12)"): "hud-motion-shortcut-hint",
    ("PickyComposerMicButton", ".easeOut(duration: 0.12)"): "hud-motion-shortcut-hint",
    ("PickyConversationHeaderView", ".easeOut(duration: 0.12)"): "hud-motion-shortcut-hint",
    ("PickyConversationArchiveButton", ".easeOut(duration: 0.12)"): "hud-motion-shortcut-hint",
    ("PickyConversationCloseButton", ".easeOut(duration: 0.12)"): "hud-motion-shortcut-hint",
    ("PickyShortcutKeyBadge", ".shadow(color: Color.black.opacity(0.18), radius: 4, x: 0, y: 1.5)"): "hud-shadow-shortcut-hint",
    ("PickyConversationHeaderView", ".spring(response: 0.22, dampingFraction: 0.78)"): "hud-motion-sticky-arm",
    ("PickyConversationHeaderView", ".shadow(color: DS.Colors.accentText.opacity(0.34), radius: 4, x: 0, y: 0)"): "hud-shadow-sticky-arm",
    ("PickyConversationHeaderView", ".easeOut(duration: 0.18)"): "hud-motion-sticky-arm-release",
    ("PickyHUDArchivedSessionRow", ".easeOut(duration: 0.12)"): "hud-motion-delete-arm",
    ("PickyRewindPickerContent", ".easeOut(duration: 0.12)"): "hud-motion-list-key-scroll",
    ("PickyHUDView", ".easeOut(duration: 0.12)"): "hud-motion-card-resize-handle",
    # The dock.
    ("PickyHUDDockChrome", ".shadow(color: .black.opacity(0.12), radius: 8, y: 3)"): "hud-shadow-dock",
    ("PickyHUDHorizontalDockChrome", ".shadow(color: .black.opacity(0.12), radius: 8, y: 3)"): "hud-shadow-dock",
    ("PickyHUDDockMinimizedButton", ".shadow(color: .black.opacity(0.10), radius: 4, y: 2)"): "hud-shadow-dock-minimized",
    ("PickyHUDDockResizeTab", ".shadow(color: .black.opacity(0.12), radius: 2)"): "hud-shadow-dock-resize-tab",
    ("PickyHUDDockSessionRow", ".shadow(color: .black.opacity(isDragging ? 0.28 : 0), radius: isDragging ? 8 : 0, y: isDragging ? 3 : 0)"): "hud-shadow-dock-dragged-row",
    ("PickyHUDDockPinRibbon", ".easeOut(duration: 0.15)"): "hud-motion-dock-pin-ribbon",
    ("PickyHUDDockScrollReveal", ".easeOut(duration: 0.18)"): "hud-motion-dock-scroll-reveal",
    ("PickyHUDDockRowGlyph", ".easeOut(duration: 0.2)"): "hud-motion-dock-progress",
    ("PickyHUDDockSessionRow", ".easeOut(duration: 0.12)"): "hud-motion-dock-row-hover",
    ("PickyHUDDockGroupHeaderRow", ".easeOut(duration: 0.12)"): "hud-motion-dock-row-hover",
    ("PickyHUDDockGroupAddSlot", ".easeOut(duration: 0.12)"): "hud-motion-dock-row-hover",
    ("PickyHUDDockSessionRow", ".easeOut(duration: 0.18)"): "hud-motion-dock-completion-flash-in",
    ("PickyHUDDockSessionRow", ".easeIn(duration: 0.45)"): "hud-motion-dock-completion-flash-out",
    ("PickyHUDDockRailView", ".easeOut(duration: 0.18)"): "hud-motion-dock-expand",
    ("PickyHUDDockRailView", ".spring(response: 0.38, dampingFraction: 0.78)"): "hud-motion-dock-reorder",
    ("PickyHUDDockRailView", ".easeOut(duration: 0.16)"): "hud-motion-dock-pull-out",
    ("PickyHUDDockRailView", ".easeOut(duration: 0.12)"): "hud-motion-dock-auto-scroll",
    ("PickyPinnedFolderReorderDropDelegate", ".easeInOut(duration: 0.18)"): "hud-motion-pinned-folder-reorder",
    # The Hub, Quick Input, and the switch.
    ("PickyHubMeetingTranscriptView", ".easeOut(duration: 0.2)"): "hub-motion-transcript-scroll",
    ("PickyHubConversationTranscript", ".easeOut(duration: 0.18)"): "hub-motion-conversation-scroll",
    ("PickyHubMcpModeTabs", ".shadow(color: isSelected ? PickyHubTheme.Shadow.subtleColor : .clear, radius: 3, y: 1)"): "hub-shadow-selected-segment",
    ("PickyHubVaultSegmentedControl", ".shadow(color: isSelected ? PickyHubTheme.Shadow.subtleColor : .clear, radius: 3, y: 1)"): "hub-shadow-selected-segment",
    ("PickyMainQuestionPanelView", ".shadow(color: Color.black.opacity(0.18), radius: 12, x: 0, y: 6)"): "quick-input-shadow-question-panel",
    ("PickySwitchToggleBody", ".shadow(color: Color.black.opacity(0.2), radius: 1, y: 0.5)"): "toggle-shadow-knob",
    ("PickySwitchToggleBody", ".easeOut(duration: 0.16)"): "toggle-motion-switch",
}
# The state a conditional shadow is drawn for; without it there is none.
INLINE_STATE = {"isDragging": True, "isSelected": True}

# Numbers written into code that a behavior of the parity inventory depends on: token name -> (file, pattern with the
# number as its group, unit). The pattern must match exactly once.
LITERALS: dict[str, tuple[str, str, str]] = {
    "hud-interaction-hover-brightness": ("Picky/DesignSystem.swift", r"func hoverAffordance\(brightness amount: Double = ([\d.]+)\)", "number"),
    "hud-dock-shell-border-width": ("Picky/HUD/Dock/PickyHUDDockChrome.swift", r"shape\.strokeBorder\(DS\.Colors\.borderSubtle, lineWidth: ([\d.]+)\)\)\s*\.shadow", "px"),
    "hud-dock-pin-ribbon-length-pinned": ("Picky/HUD/Dock/PickyHUDDockChrome.swift", r"if isPinned \{ return ([\d.]+) \}", "px"),
    "hud-dock-pin-ribbon-length-hovered": ("Picky/HUD/Dock/PickyHUDDockChrome.swift", r"return hovered \|\| focused \? ([\d.]+) : [\d.]+", "px"),
    "hud-dock-pin-ribbon-length-rest": ("Picky/HUD/Dock/PickyHUDDockChrome.swift", r"return hovered \|\| focused \? [\d.]+ : ([\d.]+)", "px"),
    "hud-dock-completion-flash-count": ("Picky/HUD/Dock/PickyHUDDockListViews.swift", r"for _ in 0\.\.<(\d+) \{\s*if Task\.isCancelled \{ return \}\s*withAnimation", "number"),
    "hud-dock-completion-flash-opacity": ("Picky/HUD/Dock/PickyHUDDockListViews.swift", r"DS\.Colors\.success\.opacity\(([\d.]+) \* completionFlashIntensity\)", "number"),
    "hud-dock-completion-flash-hold": ("Picky/HUD/Dock/PickyHUDDockListViews.swift", r"completionFlashIntensity = 1\.0 \}\s*try\? await Task\.sleep\(nanoseconds: ([\d_]+)\)", "ns"),
    "hud-dock-completion-flash-gap": ("Picky/HUD/Dock/PickyHUDDockListViews.swift", r"completionFlashIntensity = 0\.0 \}\s*try\? await Task\.sleep\(nanoseconds: ([\d_]+)\)", "ns"),
    "hud-dock-pull-out-margin": ("Picky/HUD/Dock/PickyHUDDockRailPolicy.swift", r"return cross \* 0\.5 \+ (\d+)", "px"),
    "hud-dock-pull-out-dwell": ("Picky/HUD/Dock/PickyHUDDockRailView.swift", r"asyncAfter\(deadline: \.now\(\) \+ ([\d.]+), execute: work\)", "s"),
    "hud-dock-pull-out-opacity": ("Picky/HUD/Dock/PickyHUDDockRailView.swift", r"\.opacity\(sessionPullOutArmed \? ([\d.]+) : 1\)", "number"),
}

# Shadows whose parts are named constants: token name -> (color or opacity, radius, y offset).
SHADOWS: dict[str, tuple[str, str, str]] = {
    "hud-shadow-card": ("PickyHUDExpansion.cardShadowOpacity", "PickyHUDExpansion.cardShadowRadius", "PickyHUDExpansion.cardShadowYOffset"),
    "hud-shadow-notice": ("PickyHUDNoticeMetrics.shadowOpacity", "PickyHUDNoticeMetrics.shadowRadius", "PickyHUDNoticeMetrics.shadowYOffset"),
    "hud-shadow-floating-panel": (
        "DS.Elevation.floatingPanelShadowOpacity", "DS.Elevation.floatingPanelShadowRadius", "DS.Elevation.floatingPanelShadowYOffset"),
    "floating-chrome-shadow-main": (
        "PickyFloatingChromeSurface.mainShadowOpacity", "PickyFloatingChromeSurface.mainShadowRadius", "PickyFloatingChromeSurface.mainShadowYOffset"),
    "floating-chrome-shadow-tight": (
        "PickyFloatingChromeSurface.tightShadowOpacity", "PickyFloatingChromeSurface.tightShadowRadius", "PickyFloatingChromeSurface.tightShadowYOffset"),
    "hub-shadow-subtle": ("PickyHubTheme.Shadow.subtleColor", "PickyHubTheme.Shadow.subtleRadius", "PickyHubTheme.Shadow.subtleY"),
    "hub-shadow-modal": ("PickyHubTheme.Shadow.modalColor", "PickyHubTheme.Shadow.modalRadius", "PickyHubTheme.Shadow.modalY"),
}

DOCK_METRICS = "PickyHUDDockMetrics"
DOCK_PRESETS = {"s": "small", "m": "medium", "l": "large"}
CONTROL_SIZES = ("mini", "small", "regular")
HUB_THEME_SECTIONS = {"Colors": "color", "Typography": "size", "Spacing": "space"}
TOKEN_TYPES = re.compile(
    r"^(CGFloat|Double|Float|TimeInterval|Duration|U?Int\d*|CGSize|NSSize|EdgeInsets|ClosedRange<\w+>|Color|NSColor|(SwiftUI\.)?Animation|Metrics)$")
TOKEN_BODY = re.compile(r"^(-?[\d.]+\b|DS\.|Picky\w+(Metrics|Layout|Theme|Policy|Expansion)\.|(NS)?Color\b|CGSize\b|(SwiftUI\.)?Animation\b)")


def kebab(name: str) -> str:
    """`shadowYOffset` -> `shadow-y-offset`. The variables of tokens.css keep that file's own rule."""
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", "-", name).lower()


def camel(name: str) -> str:
    """`DockLayout` -> `dockLayout`, `quick-input` -> `quickInput`."""
    words = name.split("-")
    name = words[0] + "".join(word[0].upper() + word[1:] for word in words[1:])
    return name[0].lower() + name[1:]


@dataclass
class Token:
    group: str
    path: tuple[str, ...]  # camelCase parts after the group
    css: str
    ts: str | None  # None: a color or a shadow, which code reads from CSS only
    section: str
    note: str = ""
    dark: str | None = None

    @property
    def name(self) -> str:
        return "--picky-" + "-".join((self.group, *(kebab(part) for part in self.path)))


@dataclass
class DesktopTokens:
    tokens: list[Token] = field(default_factory=list)
    presets: dict[str, dict[str, tuple[str, str, str]]] = field(default_factory=dict)  # preset -> name -> (css, ts, note)
    dock_functions: dict[str, str] = field(default_factory=dict)
    theme_variables: dict[str, str] = field(default_factory=dict)  # Swift case -> CSS variable
    derived_variables: list[tuple[str, str, float]] = field(default_factory=list)


def source_files(root: Path) -> list[tuple[str, Path]]:
    out = []
    for group, places in SOURCES:
        for place in places:
            path = root / place
            out += [(group, file) for file in (sorted(path.rglob("*.swift")) if path.is_dir() else [path])]
    return out


def index_declarations(declarations: list[swift.Declaration]) -> dict[str, swift.Declaration]:
    found: dict[str, swift.Declaration] = {}
    for item in declarations:
        key = f"{item.key}()" if item.function and item.key in found and not found[item.key].function else item.key
        found.setdefault(key, item)
    return found


class Reader:
    def __init__(self, root: Path, problem: Callable[[str], None], css_color: Callable, ds_color_name: Callable, themed: dict) -> None:
        self.root, self.problem, self.css_color, self.ds_color_name, self.themed = root, problem, css_color, ds_color_name, themed
        self.files = source_files(root)
        self.group_of = {file.relative_to(root).as_posix(): group for group, file in self.files}
        self.declarations = swift.read_files(root, [file for _, file in self.files])
        self.index = index_declarations(self.declarations)
        self.evaluator = swift.Evaluator(self.index)
        self.evaluator.live[f"{DOCK_METRICS}.medium"] = self.dock_instance("medium")
        self.out = DesktopTokens()
        self.used_exclusions: set[str] = set()
        self.constants: dict[str, Token] = {}

    # ---- names and units

    def excluded(self, key: str) -> bool:
        hits = [pattern for pattern in EXCLUDED if re.search(pattern, key)]
        self.used_exclusions.update(hits)
        return bool(hits)

    @staticmethod
    def type_parts(path: tuple[str, ...], group: str) -> tuple[str, ...]:
        """The enclosing types as name parts: without the Picky, HUD and Hub prefixes and the words that say nothing."""
        if path[0] == "PickyHubTheme":
            return tuple(HUB_THEME_SECTIONS.get(part, camel(part)) for part in path[1:])
        parts = []
        for part in path:
            part = re.sub(r"^Picky(HUD|Hub)?(?=[A-Z])", "", part)
            if group == "quick-input":
                part = re.sub(r"^QuickInput(?=[A-Z])", "", part)
            if group == "toggle":
                part = re.sub(r"^Toggle(?=[A-Z])", "", part)
            if part in ("Metrics", "FloatingChromeSurface"):
                continue
            parts.append(camel(re.sub(r"(?<=[a-z])(NSView|ViewModel|View|Policy|Metrics)$", "", part)))
        return tuple(parts)

    def unit_of(self, item: swift.Declaration, seen: frozenset[str] = frozenset()) -> str:
        if item.key in UNITS:
            return UNITS[item.key]
        declared = item.type or ""
        if declared in ("TimeInterval", "Duration") or MS_NAME.search(item.name) or re.search(r"(Nanos|S|s)econds$", item.name):
            return "ms"
        if RATIO_NAME.search(item.name):
            return "number"
        if "CGFloat" in declared or declared in ("CGSize", "NSSize", "EdgeInsets", "Metrics", "NSFont"):
            return "px"
        if declared:
            return "number"
        if re.match(r"Int\(", item.body):
            return "number"
        # Untyped: it has the unit of what it is made of. A bare literal is a count or an opacity.
        for name in re.findall(r"[A-Za-z_][\w.]*", item.body):
            if re.match(r"DS\.(Spacing|CornerRadius)\.|(CG|NS)Size$|Metrics$|Style$", name):
                return "px"
            if name.startswith("DS.Animation."):
                return "ms"
            for depth in range(len(item.path), -1, -1):
                other = self.index.get(".".join((*item.path[:depth], name)))
                if other is not None and other.key not in seen | {item.key}:
                    unit = self.unit_of(other, seen | {item.key})
                    if unit != "number":
                        return unit
        return "number"

    def variable(self, color: swift.ThemedColor) -> str:
        name = f"var({self.out.theme_variables[color.token]})"
        return name if color.alpha == 1 else f"color-mix(in srgb, {name} {swift.number_text(color.alpha * 100)}%, transparent)"

    # ---- values

    def leaves(self, value: object, unit: str, path: tuple[str, ...]) -> list[tuple[tuple[str, ...], str, str | None]]:
        """(path, CSS, TypeScript) of a value, one per number inside it. Empty for a value that is not a token."""
        if isinstance(value, bool):
            return [(path, str(int(value)), str(value).lower())]
        if isinstance(value, (int, float)):
            number = float(value) * (1000 if unit == "ms" else 1)
            text = swift.number_text(number)
            return [(path, text if unit == "number" else f"{text}{unit}", text)]
        if isinstance(value, swift.Duration):
            return self.leaves(value.seconds, "ms", path)
        if isinstance(value, swift.Formula):
            if not value.css or value.parameters != {"fontScale"}:
                raise swift.Unreadable("a live value without a CSS form")
            css = f"calc({_bare(value.css)})" if unit == "number" else f"calc({value.css} * 1{unit})"
            return [(path, css, f"(fontScale: number) => {_bare(value.js)}")]
        if isinstance(value, swift.FontSize):
            return self.leaves(value.pointSize, "px", path)
        if isinstance(value, swift.ThemedColor):
            return [(path, self.variable(value), None)]
        if isinstance(value, swift.FixedColor):
            return [(path, self.css_color((value.red, value.green, value.blue, value.alpha)), None)]
        if isinstance(value, swift.Motion):
            duration, easing = motion(value)
            return [*self.leaves(duration, "ms", (*path, "duration")), ((*path, "easing"), easing, f'"{easing}"')]
        parts: list[tuple[str, object]] = []
        if isinstance(value, swift.Size):
            parts = [("width", value.width), ("height", value.height)]
        elif isinstance(value, swift.Range):
            parts = [("minimum", value.lower), ("maximum", value.upper)]
        elif isinstance(value, swift.Insets):
            parts = [(edge, getattr(value, edge)) for edge in ("top", "leading", "bottom", "trailing")]
        elif isinstance(value, swift.Record):
            usable = (int, float, swift.Formula, swift.ThemedColor, swift.FixedColor)
            if all(isinstance(item, usable) for _, item in value.fields):
                parts = list(value.fields)
        return [leaf for name, item in parts for leaf in self.leaves(item, unit, (*path, name))]

    def add(self, item: swift.Declaration, value: object) -> None:
        group = self.group_of[item.file]
        if group == "settings":
            group = "app" if item.path[0] == "PickyFontScales" else "hud"
        name = re.sub(r"(Nanoseconds|Seconds)$", "", item.name)
        unit = self.unit_of(item)
        if isinstance(value, swift.Record) and unit == "number" and item.key not in UNITS:
            unit = "px"  # the fields of a metrics struct
        if item.path[:2] == ("PickyHubTheme", "Typography"):
            value = swift.Evaluator.arithmetic("*", value, swift.FONT_SCALE)
        if item.name.endswith("Nanoseconds"):
            value = value / 1e9
        note = " ".join(item.body.split()) if isinstance(value, (int, float)) and not re.fullmatch(r"-?[\d._]+", item.body) else ""
        for path, css, ts in self.leaves(value, unit, (*self.type_parts(item.path, group), name)):
            token = Token(group, path, css, ts, f"{item.path[0]} ({item.file})", note)
            twin = self.constants.setdefault(token.name, token)
            if twin is token:
                self.out.tokens.append(token)
            elif twin.css != token.css:  # `closeDelay` and `closeDelayNanoseconds` are one token
                self.problem(f"{item.file}:{item.line} {item.key}: {token.name} already has another value ({twin.css})")

    # ---- what is read

    def read_theme_colors(self) -> None:
        """Which CSS variable each themable token is, and the plain variables that follow one."""
        for item in self.declarations:
            design_system = item.path[0] == "DS"
            if item.function or not item.static or not (design_system or item.path[:2] == ("PickyHubTheme", "Colors")):
                continue
            try:
                value = self.evaluator.value(item.key)
            except swift.Unreadable:
                continue  # tokens.css reports the design system's own; `read_constants` reports the Hub's
            if not isinstance(value, swift.ThemedColor):
                continue
            name = self.ds_color_name(item.path, item.name) if design_system else f"--picky-hub-color-{kebab(item.name)}"
            if value.alpha == 1 and value.token not in self.out.theme_variables:
                self.out.theme_variables[value.token] = name
                if not design_system:
                    light, dark = (self.css_color(color) for color in self.themed[value.token])
                    self.out.tokens.append(Token(
                        "hub", ("color", item.name), light, None, f"PickyHubTheme ({item.file})", dark=dark if dark != light else None))
            elif design_system:
                self.out.derived_variables.append((name, value.token, value.alpha))
        for token in self.themed:
            if token not in self.out.theme_variables:
                self.problem(f"PickyColorToken.swift: {token} is drawn by no color of DS.Colors or PickyHubTheme.Colors, so it has no CSS variable")

    def read_constants(self) -> None:
        for item in self.declarations:
            if not item.static or item.function or item.mutable or item.path[0] == "DS" or item.path[:2] == ("PickyHubTheme", "Colors"):
                continue
            if self.group_of[item.file] == "settings" and item.path[0] not in SETTINGS_TYPES:
                continue
            if self.excluded(item.key):
                continue
            try:
                self.add(item, self.evaluator.value(item.key))
            except swift.Unreadable as error:
                if TOKEN_TYPES.match(item.type or "") or (item.type is None and TOKEN_BODY.match(item.body)):
                    self.problem(f"{item.file}:{item.line} {item.key} = {' '.join(item.body.split())[:80]!r} could not be read ({error})")

    def read_switch_sizes(self) -> None:
        """Switch and check box sizes, which Swift keeps in functions of the control size."""
        for size in CONTROL_SIZES:
            for function, name in (("switchSize", "switch"), ("checkboxSide", "checkbox")):
                item = self.index.get(f"PickyToggleMetrics.{function}")
                if item is None:
                    self.problem(f"PickyToggleStyles.swift: PickyToggleMetrics.{function} is gone")
                    continue
                value = self.evaluator.call(item.key, {item.parameters[0][1]: swift.EnumCase(size)})
                for path, css, ts in self.leaves(value, "px", (name, size)):
                    self.out.tokens.append(Token("toggle", path, css, ts, f"{item.path[0]} ({item.file})"))

    def dock_instance(self, case: str) -> swift.Instance:
        scale = self.index["PickyHUDDockSizePreset.scale"]
        preset = swift.EnumCase(case)
        return swift.Instance(DOCK_METRICS, (("preset", preset), ("scale", swift.Evaluator(self.index).run(scale, {"self": preset}, None))))

    def read_dock_presets(self) -> None:
        for preset, case in DOCK_PRESETS.items():
            instance = self.dock_instance(case)
            values: dict[str, tuple[str, str, str]] = {}
            for item in self.declarations:
                if item.path != (DOCK_METRICS,) or item.mutable or (not item.computed and not item.static) or item.key == f"{DOCK_METRICS}.medium":
                    continue
                if item.function and item.type != "CGFloat":
                    continue  # builds another value, or decides something
                parameters = [name for _, name in item.parameters]
                scope = {name: swift.FONT_SCALE if name == "fontScale" else swift.Formula(name, "", frozenset({name})) for name in parameters}
                try:
                    value = (self.evaluator.run(item, scope, None if item.static else instance) if item.function
                             else self.evaluator.value(item.key, None if item.static else instance))
                    if item.function and parameters != ["fontScale"]:
                        signature = ", ".join(f"{name}: number" for name in parameters)
                        code = f"({signature}) => {_bare(swift.js_of(value))}"
                        if self.out.dock_functions.setdefault(item.name, code) != code:
                            raise swift.Unreadable("it differs between the presets")
                        continue
                    unit = "number" if item.type == "Bool" else self.unit_of(item)
                    for path, css, ts in self.leaves(value, unit, (item.name,)):
                        note = "" if re.fullmatch(r"[\d.]+", item.body) or "\n" in item.body else item.body
                        values[path[0]] = (css, ts or "", note)
                except swift.Unreadable as error:
                    self.problem(f"{item.file}:{item.line} {item.key} for the {case} dock could not be read ({error})")
            self.out.presets[preset] = values

    def read_shadows(self) -> None:
        for name, (color, radius, y) in SHADOWS.items():
            group, path = _split_name(name)
            try:
                paint = self.evaluator.value(color)
                css = self.shadow(paint if isinstance(paint, swift.FixedColor) else swift.FixedColor(0, 0, 0, paint), self.evaluator.value(radius), self.evaluator.value(y))
                self.out.tokens.append(Token(group, path, css, None, "Shadows from named parts", f"{color.rsplit('.', 1)[0]}"))
            except swift.Unreadable as error:
                self.problem(f"shadow {name}: {error}")

    def shadow(self, color: object, radius: float, y: float) -> str:
        paint = self.leaves(color, "number", ())[0][1]
        return f"0 {_px(y)} {_px(radius * 2)} {paint}"

    def read_inline(self) -> None:
        """Shadows and animations written into views."""
        unused = dict(INLINE)
        named: dict[str, str] = {}
        for group, file in self.files:
            if group == "settings":
                continue
            relative = file.relative_to(self.root).as_posix()
            code, masked = swift.mask(file.read_text())
            types = [(m.end() - 1, swift.closing_bracket(masked, m.end() - 1), m.group(1)) for m in swift.TYPE_PATTERN.finditer(masked)]
            for at, text in inline_literals(code, masked):
                enclosing = [name for start, end, name in types if start < at < end]
                owner = ".".join(enclosing) or file.stem
                if self.is_constant(relative, code, at):
                    continue
                key = (owner, text)
                line = source_line(code, at)
                name = INLINE.get(key)
                if name is None:
                    self.problem(f"{relative}:{line} {owner} draws {text}, which has no token name; add it to INLINE in web/ui/tools/desktop_tokens.py")
                    continue
                unused.pop(key, None)
                try:
                    self.add_inline(name, text, enclosing, f"{owner} ({relative})", named)
                except swift.Unreadable as error:
                    self.problem(f"{relative}:{line} {owner} draws {text}, which could not be read ({error})")
        for owner, text in unused:
            self.problem(f"INLINE names {text} in {owner}, which Swift no longer draws; look at what replaced it")

    def is_constant(self, file: str, code: str, at: int) -> bool:
        """Whether the literal is the value of a named constant, which has its own token."""
        line = source_line(code, at)
        return any(item.file == file and item.static and not item.function and item.line <= line <= item.line + item.body.count("\n") for item in self.declarations)

    def add_inline(self, name: str, text: str, enclosing: list[str], where: str, named: dict[str, str]) -> None:
        group, path = _split_name(name)
        call = swift.Parser(text if not text.startswith(".shadow") else "shadow" + text[len(".shadow"):]).expression()
        context = swift.Context(tuple(enclosing), dict(INLINE_STATE), None, "")
        if text.startswith(".shadow"):
            arguments = {label: self.evaluator.evaluate(value, context) for label, value in call[2]}
            leaves = [(path, self.shadow(arguments["color"], arguments["radius"], arguments.get("y", 0.0)), None)]
        else:
            leaves = self.leaves(self.evaluator.evaluate(call, context), "number", path)
        for leaf, css, ts in leaves:
            token = Token(group, leaf, css, ts, "Shadows and animations written into views", f"{where}")
            if token.name in named:
                if named[token.name] != css:
                    self.problem(f"{token.name} names two different literals: {named[token.name]} and {css}")
                continue
            named[token.name] = css
            self.out.tokens.append(token)

    def read_literals(self) -> None:
        for name, (file, pattern, unit) in LITERALS.items():
            code, _ = swift.mask((self.root / file).read_text())
            found = re.findall(pattern, code)
            if len(found) != 1:
                self.problem(f"{file}: the number of --picky-{name} was found {len(found)} times; fix its pattern in LITERALS in desktop_tokens.py")
                continue
            value = float(found[0].replace("_", "")) / {"ns": 1e9}.get(unit, 1)
            group, path = _split_name(name)
            for leaf, css, ts in self.leaves(value, {"ns": "ms", "s": "ms"}.get(unit, unit), path):
                self.out.tokens.append(Token(group, leaf, css, ts, "Numbers written into code", file))

    def read(self) -> DesktopTokens:
        self.read_theme_colors()
        self.read_constants()
        self.read_switch_sizes()
        self.read_dock_presets()
        self.read_shadows()
        self.read_inline()
        self.read_literals()
        names = [token.name for token in self.out.tokens] + [f"--picky-hud-dock-{kebab(name)}" for name in self.out.presets["m"]]
        for name in sorted(name for name, count in Counter(names).items() if count > 1):
            self.problem(f"{name} would be declared twice; give one of them another name")
        for key in UNITS:
            if key not in self.index:
                self.problem(f"UNITS in desktop_tokens.py names {key}, which Swift no longer declares; remove the entry")
        for pattern in EXCLUDED:
            if pattern not in self.used_exclusions:
                self.problem(f"EXCLUDED in desktop_tokens.py names {pattern}, which matches no Swift constant any more; remove the entry")
        return self.out


def _split_name(name: str) -> tuple[str, tuple[str, ...]]:
    group = next(group for group in ("floating-chrome", "quick-input", "toggle", "hud", "hub") if name.startswith(f"{group}-"))
    kind, _, rest = name[len(group) + 1:].partition("-")
    return group, (kind, camel(rest))


def _px(value: float) -> str:
    return "0" if value == 0 else f"{swift.number_text(value)}px"


def _bare(text: str) -> str:
    """Without the parentheses around the whole expression."""
    if text.startswith("(") and swift.closing_bracket(text, 0) == len(text) - 1:
        return text[1:-1]
    return text


def source_line(code: str, at: int) -> int:
    return code.count("\n", 0, at) + 1


INLINE_START = re.compile(r"\.(?:easeInOut|easeOut|easeIn|linear|spring)\((?=duration:|response:)|\.shadow\(")


def inline_literals(code: str, masked: str) -> list[tuple[int, str]]:
    """(offset, normalized text) of each animation and shadow with a literal number in it."""
    found = []
    for match in INLINE_START.finditer(masked):
        end = swift.closing_bracket(masked, match.end() - 1)
        text = re.sub(r"\s+", " ", code[match.start():end + 1]).replace("( ", "(").replace(" )", ")")
        numbers = r"(?:radius|duration|response):\s*(?:\w+\s*\?\s*)?\d"
        if re.search(numbers, text):
            found.append((match.start(), text))
    return found


def motion(value: swift.Motion) -> tuple[float, str]:
    """(seconds, CSS easing). SwiftUI's named curves are the CSS keywords of the same name."""
    if value.curve != "spring":
        return value.duration, value.curve
    omega, zeta = 2 * math.pi / value.response, value.damping
    settle = math.log(1000) / (zeta * omega)  # the oscillation has faded to a thousandth

    def position(t: float) -> float:
        if zeta >= 1:
            return 1 - math.exp(-omega * t) * (1 + omega * t)
        damped = omega * math.sqrt(1 - zeta * zeta)
        return 1 - math.exp(-zeta * omega * t) * (math.cos(damped * t) + zeta * omega / damped * math.sin(damped * t))

    steps = 24
    points = [swift.number_text(round(position(settle * step / steps), 4)) for step in range(steps)]
    return round(settle, 3), f"linear({', '.join([*points, '1'])})"


# ---------------------------------------------------------------- output

def render_css(tokens: DesktopTokens, header: list[str], image_slots: list[str]) -> str:
    lines = [*header, "", ":root {"]
    section = None
    for token in sorted(tokens.tokens, key=lambda item: item.section):
        if token.section != section:
            section = token.section
            lines += ["" if lines[-1] != ":root {" else None, f"  /* {section} */"]
        note = f" /* {token.note.replace('*/', '')} */" if token.note else ""
        lines.append(f"  {token.name}: {token.css};{note}")
    lines += ["", "  /* Images of a user theme; none means Picky's own drawing (web/ui/src/desktop/theme.ts) */"]
    lines += [f"  {name}: none;" for name in image_slots]

    def preset(names: dict[str, tuple[str, str, str]]) -> list[str]:
        return [f"  --picky-hud-dock-{kebab(name)}: {css};{f' /* {note} */' if note else ''}" for name, (css, _, note) in names.items()]

    medium = tokens.presets["m"]
    changing = [name for name in medium if len({tokens.presets[size][name][0] for size in tokens.presets}) > 1]
    lines += ["", f"  /* {DOCK_METRICS} at M, the default */", *preset(medium), "}", ""]
    lines += ["/* What S and L change. The attribute sits on the dock's own element; M is there for a dock inside another. */"]
    for size, values in tokens.presets.items():
        lines += [f'[data-dock-size="{size}"] {{', *preset({name: (*values[name][:2], "") for name in changing}), "}", ""]
    dark = [f"  {token.name}: {token.dark};" for token in tokens.tokens if token.dark]
    lines += ['html[data-theme="dark"] {', *dark, "}", ""]
    lines += ["@media (prefers-color-scheme: dark) {", '  html:not([data-theme="light"]) {', *(f"  {line}" for line in dark), "  }", "}", ""]
    return "\n".join(line for line in lines if line is not None)


# One module per page, so a page loads its own numbers: file -> group -> exported name.
MODULES: dict[str, dict[str, str]] = {
    "hud.ts": {"hud": "hudTokens"},
    "hub.ts": {"hub": "hubTokens"},
    "quick-input.ts": {"quick-input": "quickInputTokens"},
    "shared.ts": {"floating-chrome": "floatingChromeTokens", "toggle": "toggleTokens", "app": "appTokens"},
}


def render_modules(tokens: DesktopTokens, header: list[str], image_slots: list[str]) -> dict[str, str]:
    """The TypeScript modules, by file name."""
    out = {}
    for file, groups in MODULES.items():
        lines = [*header, ""]
        for group, export in groups.items():
            tree: dict = {}
            for token in tokens.tokens:
                if token.group != group or token.ts is None:
                    continue
                node = tree
                for part in token.path[:-1]:
                    node = node.setdefault(part, {})
                node[token.path[-1]] = token.ts
            lines += [f"/** `--picky-{group}-*` */", f"export const {export} = {_object(tree, 0)} as const;", ""]
        if file == "hud.ts":
            presets = {size: {name: ts for name, (_, ts, _) in values.items()} for size, values in tokens.presets.items()}
            lines += ["/** `--picky-hud-dock-*` at each dock size; the same names under `[data-dock-size]` in CSS. */"]
            lines += [f"export const dockSizeTokens = {_object(presets, 0)} as const;", ""]
            lines += ["/** Dock shapes that depend on a length only the layout knows; the same at every dock size. */"]
            lines += [f"export const dockShape = {_object(dict(sorted(tokens.dock_functions.items())), 0)} as const;", ""]
        out[file] = "\n".join(lines)
    names = [token.name for token in tokens.tokens] + [f"--picky-hud-dock-{kebab(name)}" for name in tokens.presets["m"]] + image_slots
    lines = [*header, "", "/** Every variable desktop-tokens.css declares: `cssVar(name)` cannot name one that does not exist. */", "export const desktopTokenNames = ["]
    lines += [f'  "{name}",' for name in sorted(names)]
    lines += ["] as const;", "", "export type DesktopTokenName = (typeof desktopTokenNames)[number];", ""]
    lines += ["export function cssVar(name: DesktopTokenName): string {", "  return `var(${name})`;", "}", ""]
    out["names.ts"] = "\n".join(lines)
    return out


def _object(tree: dict, depth: int) -> str:
    pad = "  " * (depth + 1)
    lines = ["{"]
    for name, value in tree.items():
        lines.append(f"{pad}{name}: {_object(value, depth + 1) if isinstance(value, dict) else value},")
    return "\n".join([*lines, "  " * depth + "}"])


def render_theme_ts(tokens: DesktopTokens, header: list[str], keys: dict[str, str], fixed: dict, following: dict, slots: dict[str, str | None]) -> str:
    def value(case: str, appearance: int) -> str:
        if case in fixed:
            r, g, b, a = fixed[case][appearance]
            return f'{{ color: "#{r:02x}{g:02x}{b:02x}", alpha: {swift.number_text(a)} }}'
        base, alpha = following[case][appearance]
        return f'{{ follows: "{keys[base]}", alpha: {swift.number_text(alpha)} }}'

    lines = [
        *header, "",
        "/** What a color draws while the theme does not set it: a value, or another token's at an opacity. */",
        "export type ThemeTokenDefault = { color: string; alpha: number } | { follows: string; alpha: number };", "",
        "export interface ThemableToken {", "  /** The CSS variable that draws it. */", "  variable: string;",
        "  light: ThemeTokenDefault;", "  dark: ThemeTokenDefault;", "}", "",
        "/** Every color a theme may set, by its name in a theme document (`PickyColorToken`). */",
        "export const themableTokens: Readonly<Record<string, ThemableToken>> = {",
    ]
    for case, key in keys.items():
        lines.append(f'  "{key}": {{ variable: "{tokens.theme_variables.get(case, "")}", light: {value(case, 0)}, dark: {value(case, 1)} }},')
    lines += ["};", "", "/** Variables with a value of their own in tokens.css that Swift draws from a themable color. */"]
    lines += ["export const derivedColors: readonly { variable: string; follows: string; alpha: number }[] = ["]
    lines += [f'  {{ variable: "{name}", follows: "{keys[token]}", alpha: {swift.number_text(alpha)} }},' for name, token, alpha in tokens.derived_variables]
    lines += ["];", "", "/** Every image a theme may set (`PickyImageSlot`), and the slot whose image it borrows when the theme has none for it. */"]
    lines += ["export const themeImageSlots = {"]
    for key, fallback in slots.items():
        lines.append(f'  "{key}": {{ variable: "{image_variable(key)}", fallback: {f"{chr(34)}{fallback}{chr(34)}" if fallback else "null"} }},')
    lines += ["} as const;", "", "export type ThemeImageSlot = keyof typeof themeImageSlots;", ""]
    return "\n".join(lines)


def image_variable(key: str) -> str:
    return "--picky-image-" + "-".join(kebab(part) for part in key.split("."))


def read_image_slots(source: str) -> dict[str, str | None]:
    """Slot key -> the key of the slot it falls back to."""
    code, _ = swift.mask(source)
    enum = code[code.index("enum PickyImageSlot"):]
    keys = {}
    for case, raw in re.findall(r'^    case (\w+)(?:\s*=\s*"([^"]+)")?$', enum[:enum.index("var key")], re.M):
        keys[case] = raw or case
    body = enum[enum.index("var fallback"):enum.index("var assetName")]
    fallback: dict[str, str | None] = {key: None for key in keys.values()}
    for cases, target in re.findall(r"case ([^:]+): \.(\w+)", body):
        for case in re.findall(r"\.(\w+)", cases):
            fallback[keys[case]] = keys[target]
    return fallback
