#!/usr/bin/env python3
"""Generate the web apps' design tokens from the Mac app's design system.

The HUD is the visual source of truth, so this script only reads Swift sources. It writes two sets.

tokens.css, for every web app:

  Picky/DesignSystem.swift            DS.Colors (and its component enums), GroupAccent, Syntax,
                                      Integration, Spacing, CornerRadius, Elevation, Animation, StateLayer
  Picky/Theme/PickyColorToken.swift   the default values of the themable colors, which DesignSystem.swift
                                      reads from the live theme (`.themed(.token)`)
  Picky/HUD/PickyHUDTypography.swift  text sizes and text roles

An app's own adjustments do not go in that file: they are a layer imported after it (a11y.css beside it, and
see web/phone/src/main.tsx).

For the desktop pages only, imported after tokens.css (`desktop_tokens.py` reads them and says how):

  styles/desktop-tokens.css    the constants of the HUD, the dock's three sizes, the Hub, and Quick Input
  desktop/tokens/*.ts          the same values as numbers, for code that lays out or waits
  desktop/theme-tokens.ts      what a user theme may set, and the variable that draws each

Usage (from the repository root):
  python3 web/ui/tools/extract-tokens.py           write the files
  python3 web/ui/tools/extract-tokens.py --check   exit 1 when one of them differs from the sources

Every `static let|var` under `DS` and `PickyHUDTypography`, whatever modifiers or attributes it carries,
becomes a CSS custom property or is listed in EXCLUDED with a reason. A declaration or value the script
cannot read (an array or optional type, a getter on the next line) fails both modes instead of being
skipped or guessed.
"""

from __future__ import annotations

import argparse
import difflib
import re
import sys
from dataclasses import dataclass
from pathlib import Path

import desktop_tokens

REPO = Path(__file__).resolve().parents[3]
DESIGN_SYSTEM = REPO / "Picky/DesignSystem.swift"
THEME_TOKENS = REPO / "Picky/Theme/PickyColorToken.swift"
TYPOGRAPHY = REPO / "Picky/HUD/PickyHUDTypography.swift"
IMAGE_SLOTS = REPO / "Picky/Theme/PickyImageSlot.swift"
OUTPUT = REPO / "web/ui/src/styles/tokens.css"
DESKTOP_CSS = REPO / "web/ui/src/styles/desktop-tokens.css"
DESKTOP_MODULES = REPO / "web/ui/src/desktop/tokens"
THEME_TS = REPO / "web/ui/src/desktop/theme-tokens.ts"
SCRIPT = "web/ui/tools/extract-tokens.py"

# Swift declarations left out of tokens.css on purpose, each with the reason: by their path under `DS`
# ("Colors.overlayCursorBlue") or their full path in the typography file ("PickyHUDTypography.Size.badge").
# An entry the sources no longer declare fails the run, so this list cannot outlive the token it names.
EXCLUDED: dict[str, str] = {
    "PickyHUDTypography.scale": "the live app font scale; CSS has its own --hud-font-scale",
}

# Modifiers and attributes that may come before `static` or `enum`: `public`, `@MainActor`, `private(set)`.
MODIFIERS = r"\s*(?:@\w+(?:\([^)]*\))?\s+|(?:public|internal|private|fileprivate|open|nonisolated|final)(?:\(set\))?\s+)*"
# Recorded for a `static let|var` the patterns below cannot read, so it fails instead of vanishing.
UNREADABLE = "<unreadable declaration>"

WEIGHTS = {
    "ultraLight": 100, "thin": 200, "light": 300, "regular": 400, "medium": 500,
    "semibold": 600, "bold": 700, "heavy": 800, "black": 900,
}
FAMILIES = {
    None: "var(--hud-font-family)",
    "default": "var(--hud-font-family)",
    "monospaced": "var(--hud-font-family-mono)",
    "rounded": "var(--hud-font-family-rounded)",
}
SYSTEM_COLORS = {"white": (255, 255, 255, 1.0), "black": (0, 0, 0, 1.0), "clear": (0, 0, 0, 0.0)}

problems: list[str] = []
excluded_seen: set[str] = set()


def problem(message: str) -> None:
    problems.append(message)


def is_excluded(key: str) -> bool:
    if key in EXCLUDED:
        excluded_seen.add(key)
        return True
    return False


def kebab(name: str) -> str:
    """camelCase -> kebab-case; digits stay on the word before them (surface1, blue600)."""
    return re.sub(r"(?<=[a-z0-9])([A-Z])", r"-\1", name).lower()


def strip_comments(source: str) -> str:
    """Remove // comments outside string literals, keeping line numbers."""
    out_lines = []
    for line in source.splitlines():
        in_string = False
        cut = len(line)
        i = 0
        while i < len(line):
            ch = line[i]
            if ch == '"' and (i == 0 or line[i - 1] != "\\"):
                in_string = not in_string
            elif not in_string and line.startswith("//", i):
                cut = i
                break
            i += 1
        out_lines.append(line[:cut])
    return "\n".join(out_lines)


@dataclass
class Statement:
    path: tuple[str, ...]
    name: str
    type: str | None
    expr: str
    line: int

    @property
    def key(self) -> str:
        return ".".join((*self.path[1:], self.name))

    @property
    def full_key(self) -> str:
        return ".".join((*self.path, self.name))


def iter_statements(source: str) -> list[Statement]:
    """Collect `static let NAME[: T] = EXPR` and `static var NAME: T { EXPR }` with their enum path."""
    lines = strip_comments(source).splitlines()
    statements: list[Statement] = []
    enum_stack: list[tuple[str, int]] = []  # (enum name, brace depth inside the enum)
    depth = 0
    i = 0
    while i < len(lines):
        line = lines[i]
        enum_match = re.match(MODIFIERS + r"enum\s+(\w+)\b[^{]*\{", line)
        let_match = re.match(MODIFIERS + r"static\s+(?:nonisolated\s+)?let\s+(\w+)\s*(?::\s*([^=]+?))?\s*=\s*(.*)$", line)
        var_match = re.match(MODIFIERS + r"static\s+(?:nonisolated\s+)?var\s+(\w+)\s*:\s*([^{=]+?)\s*\{(.*)$", line)
        path = tuple(name for name, _ in enum_stack)
        if let_match:
            expr = let_match.group(3)
            start = i
            while (expr.count("(") > expr.count(")") or expr.count("[") > expr.count("]")) and i + 1 < len(lines):
                i += 1
                expr += " " + lines[i].strip()
            statements.append(Statement(path, let_match.group(1), let_match.group(2), expr.strip(), start + 1))
            depth += expr.count("{") - expr.count("}")
        elif var_match:
            body = var_match.group(3)
            start = i
            balance = 1 + body.count("{") - body.count("}")
            while balance > 0 and i + 1 < len(lines):
                i += 1
                balance += lines[i].count("{") - lines[i].count("}")
                body += " " + lines[i].strip()
            body = body.strip()
            if body.endswith("}"):
                body = body[:-1].strip()
            statements.append(Statement(path, var_match.group(1), var_match.group(2), body, start + 1))
        else:
            unreadable = re.search(r"\bstatic\s+(?:\w+\s+)*(?:let|var)\s+(\w+)", line)
            if unreadable and not enum_match:
                statements.append(Statement(path, unreadable.group(1), UNREADABLE, line.strip(), i + 1))
            if enum_match:
                depth += 1
                enum_stack.append((enum_match.group(1), depth))
                line = line[enum_match.end():]
            for ch in line:
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    if enum_stack and enum_stack[-1][1] == depth:
                        enum_stack.pop()
                    depth -= 1
        i += 1
    return statements


# ---------------------------------------------------------------- colors

RGBA = tuple  # (r, g, b, a)
Pair = tuple  # (light RGBA, dark RGBA)


@dataclass
class ThemeTable:
    """The rows of `PickyColorToken.definitions`, by Swift case name."""
    keys: dict[str, str]  # the name in a theme document
    fixed: dict[str, Pair]
    following: dict[str, tuple[tuple[str, float], tuple[str, float]]]
    resolved: dict[str, Pair]  # what each token draws without a theme


def read_theme_table(source: str) -> ThemeTable:
    """A row is `.fixed(light:dark:[lightAlpha:darkAlpha:])` or one of the `.following(...)` forms, which take
    another token's value (per appearance) at an opacity."""

    def rgba(hex_value: str, alpha: float) -> RGBA:
        # Swift also takes #RRGGBBAA; read only the form this script can reproduce exactly.
        if not re.fullmatch(r"[0-9A-Fa-f]{6}", hex_value):
            raise ValueError(f"hex {hex_value!r} is not #RRGGBB")
        return (int(hex_value[0:2], 16), int(hex_value[2:4], 16), int(hex_value[4:6], 16), round(alpha, 4))

    def argument(arguments: str, label: str, default: str | None = None) -> str:
        match = re.search(rf"\b{label}:\s*([^,]+)", arguments)
        if match:
            return match.group(1).strip()
        if default is None:
            raise ValueError(f"missing {label}:")
        return default

    matches = re.findall(r'^\s*\.init\(\.(\w+),\s*"([^"]+)",\s*\.\w+,\s*(.*)$', source, re.M)
    rows = [(case, rest) for case, _, rest in matches]
    defaults: dict[str, Pair] = {}
    # case -> ((light base, light alpha), (dark base, dark alpha))
    following: dict[str, tuple[tuple[str, float], tuple[str, float]]] = {}
    for case, rest in rows:
        match = re.match(r"\.(fixed|following)\(([^)]*)\)", rest)
        if not match:
            problem(f"PickyColorToken.swift: {case} has a default this script cannot read: {rest[:60]!r}")
            continue
        kind, arguments = match.groups()
        try:
            if kind == "fixed":
                light = argument(arguments, "light").strip('"').lstrip("#")
                dark = argument(arguments, "dark").strip('"').lstrip("#")
                light_alpha = float(argument(arguments, "lightAlpha", "1"))
                dark_alpha = float(argument(arguments, "darkAlpha", "1"))
                defaults[case] = (rgba(light, light_alpha), rgba(dark, dark_alpha))
                continue
            split = re.fullmatch(r"\s*light:\s*\.(\w+),\s*dark:\s*\.(\w+)\s*", arguments)
            if split:
                following[case] = ((split.group(1), 1.0), (split.group(2), 1.0))
                continue
            # Exactly the forms PickyColorTokenDefault declares; any other argument fails.
            same = re.fullmatch(
                r"\s*\.(\w+)\s*(?:,\s*alpha:\s*([\d.]+)|,\s*lightAlpha:\s*([\d.]+),\s*darkAlpha:\s*([\d.]+))?\s*",
                arguments,
            )
            if not same:
                raise ValueError(f"unknown following form {arguments!r}")
            token, alpha, light_alpha, dark_alpha = same.groups()
            if light_alpha is not None:
                alphas = (float(light_alpha), float(dark_alpha))
            else:
                alphas = (float(alpha or "1"),) * 2
            following[case] = ((token, alphas[0]), (token, alphas[1]))
        except ValueError as error:
            problem(f"PickyColorToken.swift: {case} could not be read ({error})")

    def resolve(case: str, appearance: int, seen: tuple[str, ...]) -> RGBA | None:
        if case in defaults:
            return defaults[case][appearance]
        if case not in following:
            problem(f"PickyColorToken.swift: {' -> '.join(seen)} follows {case}, which has no row")
            return None
        if case in seen:
            problem(f"PickyColorToken.swift: {' -> '.join((*seen, case))} is a cycle")
            return None
        base, alpha = following[case][appearance]
        value = resolve(base, appearance, (*seen, case))
        if value is None:
            return None
        r, g, b, a = value
        return (r, g, b, round(a * alpha, 4))

    fixed = dict(defaults)
    for case in following:
        light = resolve(case, 0, ())
        dark = resolve(case, 1, ())
        if light is not None and dark is not None:
            defaults[case] = (light, dark)
    return ThemeTable({case: key for case, key, _ in matches}, fixed, following, defaults)


class ColorEvaluator:
    """Evaluates the small Color expression grammar used by DS tokens."""

    def __init__(self, themed: dict[str, Pair]) -> None:
        self.values: dict[str, Pair] = {}
        self.themed = themed
        self.error = ""

    def lookup(self, ident: str, enum: str) -> Pair | None:
        # Swift resolves a bare name in the enclosing enums from the inside out.
        parts = enum.split(".")
        candidates = [".".join((*parts[:n], ident)) for n in range(len(parts), 0, -1)] + [ident]
        if ident.startswith("Colors."):
            candidates = [ident]
        for key in candidates:
            if key in self.values:
                return self.values[key]
        return None

    def evaluate(self, expr: str, enum: str) -> Pair | None:
        self.text = expr.replace("\n", " ").strip()
        self.pos = 0
        self.enum = enum
        try:
            value = self.parse_expr()
            self.skip_ws()
            if self.pos != len(self.text):
                raise ValueError(f"unexpected {self.text[self.pos:]!r}")
            return value
        except ValueError as error:
            self.error = str(error)
            return None

    # grammar helpers
    def skip_ws(self) -> None:
        while self.pos < len(self.text) and self.text[self.pos].isspace():
            self.pos += 1

    def take(self, literal: str) -> bool:
        self.skip_ws()
        if self.text.startswith(literal, self.pos):
            self.pos += len(literal)
            return True
        return False

    def expect(self, literal: str) -> None:
        if not self.take(literal):
            raise ValueError(f"expected {literal!r} at {self.pos} in {self.text!r}")

    def number(self) -> float:
        self.skip_ws()
        match = re.match(r"-?\d+(?:\.\d+)?", self.text[self.pos:])
        if not match:
            raise ValueError("number")
        self.pos += match.end()
        return float(match.group(0))

    def ident(self) -> str:
        self.skip_ws()
        match = re.match(r"[A-Za-z_][\w.]*", self.text[self.pos:])
        if not match:
            raise ValueError("identifier")
        # Leave a trailing `.opacity` for the postfix loop.
        name = match.group(0)
        if ".opacity" in name:
            name = name.split(".opacity", 1)[0]
        self.pos += len(name)
        return name

    def parse_expr(self) -> Pair:
        value = self.parse_primary()
        while self.take(".opacity("):
            alpha = self.number()
            self.expect(")")
            value = tuple((r, g, b, round(a * alpha, 4)) for r, g, b, a in value)  # type: ignore[assignment]
        return value

    def parse_primary(self) -> Pair:
        if self.take("Color("):
            if self.take("hex:"):
                self.skip_ws()
                match = re.match(r'"#?([0-9A-Fa-f]{6})"', self.text[self.pos:])
                if not match:
                    raise ValueError("hex")
                self.pos += match.end()
                self.expect(")")
                hex_value = match.group(1)
                rgba = (int(hex_value[0:2], 16), int(hex_value[2:4], 16), int(hex_value[4:6], 16), 1.0)
                return (rgba, rgba)
            if self.take("light:"):
                light = self.parse_expr()
                self.expect(",")
                self.expect("dark:")
                dark = self.parse_expr()
                self.expect(")")
                return (light[0], dark[1])
            raise ValueError("unsupported Color initializer")
        if self.take(".themed(."):
            token = self.ident()
            self.expect(")")
            if token not in self.themed:
                raise ValueError(f"theme token {token} has no default in PickyColorToken.swift")
            return self.themed[token]
        if self.take("."):
            name = self.ident()
            if name not in SYSTEM_COLORS:
                raise ValueError(f"system color {name}")
            rgba = SYSTEM_COLORS[name]
            return (rgba, rgba)
        name = self.ident()
        found = self.lookup(name, self.enum)
        if found is None:
            raise ValueError(f"unknown reference {name}")
        return found


def css_color(rgba: RGBA) -> str:
    r, g, b, a = rgba
    if a >= 1:
        return f"#{r:02x}{g:02x}{b:02x}"
    alpha = f"{a:.4f}".rstrip("0").rstrip(".")
    return f"rgba({r}, {g}, {b}, {alpha})"


# ---------------------------------------------------------------- numbers

SCALAR_PREFIXES = {
    "Spacing": "--ds-space-",
    "CornerRadius": "--ds-radius-",
    "Elevation": "--ds-elevation-",
    "Animation": "--ds-duration-",
    "StateLayer": "--ds-state-",
}


def number_value(expr: str) -> float | None:
    expr = expr.strip()
    if expr == ".infinity":
        return float("inf")
    if re.fullmatch(r"-?\d+(?:\.\d+)?", expr):
        return float(expr)
    return None


def fmt(value: float) -> str:
    text = f"{value:.4f}".rstrip("0").rstrip(".")
    return text if text else "0"


def is_color(st: Statement) -> bool:
    return st.type == "Color" or (st.type is None and st.expr.startswith("Color("))


def scalar_tokens(statements: list[Statement]) -> list[tuple[str, str]]:
    """Spacing, radii, elevation, durations, and state layers as CSS custom properties."""
    out: list[tuple[str, str]] = []

    def var_name(enum: str, name: str) -> str:
        if enum == "Spacing":
            match = re.fullmatch(r"space(\d+)", name)
            if match:
                return f"--ds-space-{match.group(1)}"
        return SCALAR_PREFIXES[enum] + kebab(name)

    for st in statements:
        if len(st.path) != 2 or st.path[0] != "DS" or st.path[1] not in SCALAR_PREFIXES or is_color(st):
            continue
        if is_excluded(st.key):
            continue
        enum = st.path[1]
        name = var_name(enum, st.name)
        value = number_value(st.expr)
        if value is None:
            if re.fullmatch(r"\w+", st.expr):
                out.append((name, f"var({var_name(enum, st.expr)})"))
            else:
                problem(f"DesignSystem.swift:{st.line} DS.{st.key} = {st.expr!r} is not a literal")
            continue
        if enum == "Animation":
            out.append((name, f"{fmt(value * 1000)}ms"))
        elif enum == "StateLayer" or "Opacity" in st.name:
            out.append((name, fmt(value)))
        elif value == float("inf"):
            out.append((name, "9999px"))
        else:
            out.append((name, f"{fmt(value)}px"))
    return out


def color_name(path: tuple[str, ...], name: str) -> str:
    if path[1] == "Colors":
        return "--ds-color-" + "-".join(kebab(part) for part in (*path[2:], name))
    if path[1] == "GroupAccent":
        return f"--ds-group-{kebab(name)}"
    return "--ds-" + "-".join(kebab(part) for part in (*path[1:], name))


def color_tokens(statements: list[Statement], themed: dict[str, Pair]) -> list[tuple[str, RGBA, RGBA]]:
    evaluator = ColorEvaluator(themed)
    out: list[tuple[str, RGBA, RGBA]] = []
    for st in statements:
        if len(st.path) < 2 or st.path[0] != "DS" or not is_color(st):
            continue
        enum_key = ".".join(st.path[1:])
        value = evaluator.evaluate(st.expr, enum_key)
        if value is None:
            if not is_excluded(st.key):
                problem(f"DesignSystem.swift:{st.line} DS.{st.key} = {st.expr!r} could not be evaluated ({evaluator.error})")
            continue
        evaluator.values[st.key] = value
        if is_excluded(st.key):
            continue
        out.append((color_name(st.path, st.name), value[0], value[1]))
    return out


def report_unhandled(statements: list[Statement]) -> None:
    """A DS static that is neither a color nor in a scalar enum would vanish silently; name it instead."""
    for st in statements:
        if not st.path or st.path[0] != "DS":
            continue
        if (is_color(st) and len(st.path) >= 2) or (len(st.path) == 2 and st.path[1] in SCALAR_PREFIXES) or is_excluded(st.key):
            continue
        if st.type == UNREADABLE:
            problem(f"DesignSystem.swift:{st.line} DS.{st.key}: the script cannot read {st.expr!r}")
        else:
            problem(f"DesignSystem.swift:{st.line} DS.{st.key} ({st.type or 'untyped'}) has no CSS form")


# ---------------------------------------------------------------- typography

def typography_tokens(source: str) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    text = strip_comments(source)
    statements = iter_statements(text)
    base: dict[str, float] = {}
    for st in statements:
        if st.path[-1:] == ("BaseSize",) and not is_excluded(st.full_key):
            value = number_value(st.expr)
            if value is None:
                problem(f"PickyHUDTypography.swift:{st.line} BaseSize.{st.name} is not a literal")
            else:
                base[st.name] = value

    sizes: list[tuple[str, str]] = []
    for st in statements:
        if st.path[-1:] != ("Size",) or is_excluded(st.full_key):
            continue
        match = re.fullmatch(r"(?:BaseSize\.(\w+)|(\d+(?:\.\d+)?))\s*\*\s*scale", st.expr)
        if not match:
            problem(f"PickyHUDTypography.swift:{st.line} Size.{st.name} = {st.expr!r} could not be read")
            continue
        points = base.get(match.group(1)) if match.group(1) else float(match.group(2))
        if points is None:
            problem(f"PickyHUDTypography.swift:{st.line} Size.{st.name} references unknown BaseSize")
            continue
        sizes.append((f"--hud-size-{kebab(st.name)}", f"calc({fmt(points)}px * var(--hud-font-scale))"))

    size_names = {name for name, _ in sizes}
    roles: list[tuple[str, str]] = []
    font_pattern = r"\.system\(size:\s*Size\.(\w+),\s*weight:\s*\.(\w+)(?:,\s*design:\s*\.(\w+))?\)"

    def role_value(size: str, weight: str, design: str | None, where: str) -> str | None:
        size_var = f"--hud-size-{kebab(size)}"
        if size_var not in size_names or weight not in WEIGHTS or design not in FAMILIES:
            problem(f"PickyHUDTypography.swift {where}: unsupported font {size}/{weight}/{design}")
            return None
        return f"{WEIGHTS[weight]} var({size_var}) {FAMILIES[design]}"

    for st in statements:
        if st.path in {("PickyHUDTypography", "BaseSize"), ("PickyHUDTypography", "Size")} or is_excluded(st.full_key):
            continue
        if st.path != ("PickyHUDTypography",) or st.type != "Font":
            what = "the script cannot read it" if st.type == UNREADABLE else f"{st.type or 'untyped'} has no CSS form"
            problem(f"PickyHUDTypography.swift:{st.line} {st.full_key}: {what} ({st.expr[:60]!r})")
            continue
        match = re.fullmatch(font_pattern, st.expr)
        if match:
            value = role_value(match.group(1), match.group(2), match.group(3), f"line {st.line}")
            if value:
                roles.append((f"--hud-type-{kebab(st.name)}", value))
        elif re.fullmatch(r"\w+", st.expr):
            roles.append((f"--hud-type-{kebab(st.name)}", f"var(--hud-type-{kebab(st.expr)})"))
        else:
            problem(f"PickyHUDTypography.swift:{st.line} {st.name} = {st.expr!r} could not be read")
    # heading(level:) is a function, not a static var.
    for match in re.finditer(r"case\s+\d+:\s*return\s+" + font_pattern, text):
        value = role_value(match.group(1), match.group(2), match.group(3), "heading(level:)")
        if value:
            roles.append((f"--hud-type-{kebab(match.group(1))}", value))
    for match in re.finditer(r"default:\s*return\s+" + font_pattern, text):
        value = role_value(match.group(1), match.group(2), match.group(3), "heading(level:) default")
        if value and all(name != f"--hud-type-{kebab(match.group(1))}" for name, _ in roles):
            roles.append((f"--hud-type-{kebab(match.group(1))}", value))
    return sizes, roles


# ---------------------------------------------------------------- output

def render() -> dict[Path, str]:
    """Every generated file and its content."""
    theme = read_theme_table(THEME_TOKENS.read_text())
    return {OUTPUT: render_tokens(theme), **render_desktop(theme)}


def generated_header(sources: list[str]) -> list[str]:
    return [
        f"/* GENERATED by {SCRIPT}. Do not edit by hand.",
        f" * Sources: {', '.join(sources)}.",
        f" * Regenerate: python3 {SCRIPT}   Verify: python3 {SCRIPT} --check",
    ]


def render_desktop(theme: ThemeTable) -> dict[Path, str]:
    reader = desktop_tokens.Reader(REPO, problem, css_color, color_name, theme.resolved)
    tokens = reader.read()
    if problems:
        return {}
    slots = desktop_tokens.read_image_slots(IMAGE_SLOTS.read_text())
    images = [desktop_tokens.image_variable(key) for key in slots]
    header = generated_header([place for _, places in desktop_tokens.SOURCES for place in places])
    code_header = [*header, " * Lengths are px, durations are ms. A value that follows the app font scale is a function of it.", " */"]
    modules = desktop_tokens.render_modules(tokens, code_header, images)
    theme_header = generated_header(["Picky/Theme/PickyColorToken.swift", "Picky/Theme/PickyImageSlot.swift"])
    return {
        DESKTOP_CSS: desktop_tokens.render_css(tokens, [*header, " * For the desktop pages, after tokens.css. The phone web app does not load it.", " */"], images),
        THEME_TS: desktop_tokens.render_theme_ts(tokens, [*theme_header, " */"], theme.keys, theme.fixed, theme.following, slots),
        **{DESKTOP_MODULES / name: content for name, content in modules.items()},
    }


def render_tokens(theme: ThemeTable) -> str:
    ds_statements = iter_statements(DESIGN_SYSTEM.read_text())
    colors = color_tokens(ds_statements, theme.resolved)
    scalars = scalar_tokens(ds_statements)
    report_unhandled(ds_statements)
    sizes, roles = typography_tokens(TYPOGRAPHY.read_text())
    for key in sorted(set(EXCLUDED) - excluded_seen):
        problem(f"EXCLUDED names {key}, which the Swift sources no longer declare; remove the entry")

    lines = [
        *generated_header(["Picky/DesignSystem.swift", "Picky/Theme/PickyColorToken.swift", "Picky/HUD/PickyHUDTypography.swift"]),
        " * Web-only adjustments belong in a layer imported after this file, not here.",
        " */",
        "",
        ":root {",
        "  color-scheme: light;",
        "  --hud-font-scale: 1;",
        '  --hud-font-family: -apple-system, BlinkMacSystemFont, system-ui, "Apple SD Gothic Neo", sans-serif;',
        '  --hud-font-family-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace;',
        '  --hud-font-family-rounded: ui-rounded, "SF Pro Rounded", -apple-system, system-ui, sans-serif;',
    ]
    lines += ["", "  /* Colors (light, or both modes when identical) */"]
    lines += [f"  {name}: {css_color(light)};" for name, light, _ in colors]
    lines += ["", "  /* Spacing, radii, elevation, motion, state layers */"]
    lines += [f"  {name}: {value};" for name, value in scalars]
    lines += ["", "  /* Text sizes scale with --hud-font-scale like the app-wide font scale */"]
    lines += [f"  {name}: {value};" for name, value in sizes]
    lines += ["", "  /* Text roles: use as `font: var(--hud-type-body);` */"]
    lines += [f"  {name}: {value};" for name, value in roles]
    lines += ["}", ""]

    dark_lines = [f"  {name}: {css_color(dark)};" for name, light, dark in colors if light != dark]
    lines += ['html[data-theme="dark"] {', "  color-scheme: dark;", *dark_lines, "}", ""]
    lines += [
        "@media (prefers-color-scheme: dark) {",
        '  html:not([data-theme="light"]) {',
        "    color-scheme: dark;",
        *["  " + line for line in dark_lines],
        "  }",
        "}",
        "",
    ]
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="fail when a generated file is out of date")
    args = parser.parse_args()

    generated = render()
    if problems:
        for message in problems:
            print(f"error: {message}", file=sys.stderr)
        print(
            f"{SCRIPT}: {len(problems)} Swift token(s) have no CSS value. Teach the extractor the new form, or add the "
            f"token to EXCLUDED in {SCRIPT} (web/ui/tools/desktop_tokens.py for the desktop pages) with the reason.",
            file=sys.stderr,
        )
        return 1

    if args.check:
        stale = False
        for output, content in generated.items():
            relative = output.relative_to(REPO)
            current = output.read_text() if output.exists() else ""
            if current == content:
                print(f"{relative} matches the Swift design system.")
                continue
            stale = True
            diff = list(difflib.unified_diff(
                current.splitlines(), content.splitlines(), f"{relative} (committed)", f"{relative} (from Swift)", n=0, lineterm=""
            ))
            for line in diff[:40]:
                print(line, file=sys.stderr)
            if len(diff) > 40:
                print(f"... {len(diff) - 40} more diff lines", file=sys.stderr)
            print(f"{relative} is out of date with the Swift design system. Run: python3 {SCRIPT}", file=sys.stderr)
        return 1 if stale else 0

    for output, content in generated.items():
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(content)
        print(f"wrote {output.relative_to(REPO)} ({len(content.splitlines())} lines)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
