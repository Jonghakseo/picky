"""Reads design constants out of Swift sources and evaluates the small expressions they are written in.

This is not a Swift compiler. It understands the forms Picky's constants use: literals, references to other
constants, arithmetic, `min`/`max`/`ceil`, `.rounded(...)`, ternaries, `switch` over a size preset, sizes, ranges,
durations, colors and animations. Anything else raises `Unreadable`, so the generator can fail with the name
of the constant instead of guessing a value.

A value that depends on the live app font scale (or on a function's parameter) stays a formula (`Formula`), kept as
JavaScript and as unitless CSS at the same time.
"""

from __future__ import annotations

import math
import re
from bisect import bisect_left, bisect_right
from dataclasses import dataclass, field
from functools import lru_cache
from itertools import accumulate
from pathlib import Path


class Unreadable(Exception):
    """An expression outside the forms this module reads."""


# ---------------------------------------------------------------- values

@dataclass(frozen=True)
class Formula:
    """A number known only while the app runs, as JavaScript and as unitless CSS."""
    js: str
    css: str
    parameters: frozenset[str]


@dataclass(frozen=True)
class Duration:
    """`.seconds(1)`, `.milliseconds(300)`; Swift's `Duration`, in seconds."""
    seconds: float


@dataclass(frozen=True)
class Size:
    width: object
    height: object


@dataclass(frozen=True)
class Range:
    lower: float
    upper: float


@dataclass(frozen=True)
class Insets:
    top: object
    leading: object
    bottom: object
    trailing: object


@dataclass(frozen=True)
class FontSize:
    """An `NSFont` as far as geometry needs it."""
    pointSize: object


@dataclass(frozen=True)
class ThemedColor:
    """A theme token at an opacity."""
    token: str
    alpha: float = 1.0


@dataclass(frozen=True)
class FixedColor:
    red: int
    green: int
    blue: int
    alpha: float = 1.0


@dataclass(frozen=True)
class Motion:
    """A SwiftUI animation: a timing curve with a duration in seconds, or a spring."""
    curve: str
    duration: float = 0.0
    response: float = 0.0
    damping: float = 0.0


@dataclass(frozen=True)
class Record:
    """A memberwise initializer of a type this module does not know, such as `Metrics(paragraph: 10, ...)`."""
    fields: tuple[tuple[str, object], ...]


@dataclass(frozen=True)
class EnumCase:
    name: str


@dataclass(frozen=True)
class Instance:
    """A value of a Swift struct whose computed properties are read, such as `PickyHUDDockMetrics` at one preset."""
    type: str
    fields: tuple[tuple[str, object], ...]


# ---------------------------------------------------------------- declarations

@dataclass
class Declaration:
    path: tuple[str, ...]  # enclosing types, outermost first
    name: str
    type: str | None
    body: str
    file: str
    line: int
    static: bool
    computed: bool  # `{ ... }` instead of `= ...`
    mutable: bool  # a stored `var`: state, not a constant
    parameters: tuple[tuple[str, str], ...] = ()  # (label, name) of a function
    function: bool = False

    @property
    def key(self) -> str:
        return ".".join((*self.path, self.name))


TYPE_PATTERN = re.compile(r"\b(?:enum|struct|class|actor|extension|protocol)\s+(?!func\b|var\b|let\b)([A-Za-z_][\w.]*)[^{}\n]*(?:\n[^{}]*?)?\{")
MEMBER_PATTERN = re.compile(r"(?:\b(static)\s+(?:nonisolated\s+)?)?\b(let|var|func)\s+(\w+)")
LEXICAL = re.compile(r'//|/\*|"')
CONTINUES = re.compile(r"\s*(?:[-+*/?:.<>=&|]|\?\?)")


@lru_cache(maxsize=None)
def mask(source: str) -> tuple[str, str]:
    """(source without comments, the same with string contents blanked too), both as long as the source."""
    code, masked = [], []
    i, end = 0, len(source)

    def blank(start: int, stop: int) -> str:
        return re.sub(r"[^\n]", " ", source[start:stop])

    while i < end:
        found = LEXICAL.search(source, i)
        start = found.start() if found else end
        code.append(source[i:start])
        masked.append(source[i:start])
        if not found:
            break
        if found.group() == '"':
            stop = _string_end(source, start)
            code.append(source[start:stop])
            masked.append(source[start] + blank(start + 1, stop - 1) + source[max(stop - 1, start + 1):stop])
        else:
            stop = _comment_end(source, start)
            code.append(blank(start, stop))
            masked.append(blank(start, stop))
        i = stop
    return "".join(code), "".join(masked)


def _comment_end(source: str, start: int) -> int:
    if source.startswith("//", start):
        stop = source.find("\n", start)
        return len(source) if stop < 0 else stop
    depth = 0
    for mark in re.compile(r"/\*|\*/").finditer(source, start):
        depth += 1 if mark.group() == "/*" else -1
        if depth == 0:
            return mark.end()
    return len(source)


def _string_end(source: str, start: int) -> int:
    quote = '"""' if source.startswith('"""', start) else '"'
    i = start + len(quote)
    while i < len(source):
        if source.startswith("\\(", i):
            depth, i = 1, i + 2
            while i < len(source) and depth:
                if source[i] == '"':
                    i = _string_end(source, i)
                    continue
                depth += {"(": 1, ")": -1}.get(source[i], 0)
                i += 1
        elif source[i] == "\\":
            i += 2
        elif source.startswith(quote, i):
            return i + len(quote)
        elif quote == '"' and source[i] == "\n":
            return i  # a raw string or a regex literal this module does not read; stop at the line
        else:
            i += 1
    return len(source)


def closing_bracket(masked: str, opening: int) -> int:
    """Offset of the bracket that closes the one at `opening`."""
    pairs = {"{": "}", "(": ")", "[": "]"}
    open_char, close_char = masked[opening], pairs[masked[opening]]
    depth = 0
    for mark in re.compile(f"[{re.escape(open_char + close_char)}]").finditer(masked, opening):
        depth += 1 if mark.group() == open_char else -1
        if depth == 0:
            return mark.start()
    return len(masked)


def _initializer_end(masked: str, start: int) -> int:
    depth, i = 0, start
    while i < len(masked):
        ch = masked[i]
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            if depth == 0:
                return i
            depth -= 1
        elif ch == ";" and depth == 0:
            return i
        elif ch == "\n" and depth == 0:
            before = masked[start:i].rstrip()
            if before and before[-1] not in "=+-*/?:,(" and not CONTINUES.match(masked, i + 1):
                return i
        i += 1
    return i


def _parameters(text: str) -> tuple[tuple[str, str], ...]:
    out, depth, part, parts = [], 0, "", []
    for ch in text + ",":
        if ch == "," and depth == 0:
            if part.strip():
                parts.append(part)
            part = ""
            continue
        depth += {"(": 1, "[": 1, "<": 1, ")": -1, "]": -1, ">": -1}.get(ch, 0)
        part += ch
    for item in parts:
        words = item.split(":", 1)[0].split()
        out.append((words[0], words[-1]))
    return tuple(out)


def read_declarations(source: str, file: str) -> list[Declaration]:
    """Every `let`, `var` and `func` that is a member of a type, in source order."""
    code, masked = mask(source)
    braces = [(mark.start(), 1 if mark.group() == "{" else -1) for mark in re.finditer(r"[{}]", masked)]
    brace_offsets = [offset for offset, _ in braces]
    depth_after = [0, *accumulate(step for _, step in braces)]

    def depth_at(offset: int) -> int:
        """How many braces are open just before `offset`."""
        return depth_after[bisect_left(brace_offsets, offset)]

    lines = [mark.start() for mark in re.finditer("\n", source)]
    types: list[tuple[int, int, int, str]] = []  # start, end, depth inside, name
    for match in TYPE_PATTERN.finditer(masked):
        opening = match.end() - 1
        types.append((opening, closing_bracket(masked, opening), depth_at(opening) + 1, match.group(1)))

    found = []
    for match in MEMBER_PATTERN.finditer(masked):
        at = match.start()
        enclosing = [item for item in types if item[0] < at < item[1]]
        if not enclosing or depth_at(at) != enclosing[-1][2]:
            continue
        static, kind, name = bool(match.group(1)), match.group(2), match.group(3)
        path = tuple(part for item in enclosing for part in item[3].split("."))
        line = bisect_right(lines, at) + 1
        i = match.end()
        if kind == "func":
            opening = masked.find("(", i)
            closing = closing_bracket(masked, opening)
            brace = re.compile(r"[^{}\n]*\{").match(masked, closing + 1)
            if not brace:
                continue
            body_start = brace.end() - 1
            result = masked[closing + 1:body_start].split("->", 1)
            found.append(Declaration(
                path, name, result[1].strip() if len(result) == 2 else None,
                code[body_start + 1:closing_bracket(masked, body_start)].strip(), file, line, static, True, False,
                _parameters(code[opening + 1:closing]), True))
            continue
        head = re.compile(r"\s*(?::\s*((?:[^={}\n(]|\([^()\n]*\))+?))?\s*(=(?!=)|\{|\n|$)").match(masked, i)
        if not head:
            continue
        declared = head.group(1).strip() if head.group(1) else None
        if head.group(2) == "=":
            stop = _initializer_end(masked, head.end())
            body = code[head.end():stop].strip()
            found.append(Declaration(path, name, declared, body, file, line, static, False, kind == "var"))
        elif head.group(2) == "{":
            stop = closing_bracket(masked, head.end() - 1)
            found.append(Declaration(path, name, declared, code[head.end():stop].strip(), file, line, static, True, False))
    return found


# ---------------------------------------------------------------- expressions

TOKEN = re.compile(
    r'(?P<space>[ \t]+)|(?P<newline>\n)|(?P<number>(?:0x[0-9A-Fa-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][-+]?\d+)?))'
    r'|(?P<string>"[^"\n]*")|(?P<name>[A-Za-z_]\w*)|(?P<op>\.\.\.|\.\.<|->|==|!=|<=|>=|&&|\|\||[-+*/?:.,(){}<>=!\[\]$&|\\#%])'
)


def tokenize(text: str) -> list[tuple[str, str]]:
    out, i, depth = [], 0, 0
    while i < len(text):
        match = TOKEN.match(text, i)
        if not match:
            raise Unreadable(f"character {text[i]!r}")
        i = match.end()
        kind = match.lastgroup or ""
        value = match.group(0)
        if value in ("(", "["):
            depth += 1
        elif value in (")", "]"):
            depth -= 1
        if kind == "space" or (kind == "newline" and depth > 0):
            continue
        out.append((kind, value))
    out.append(("end", ""))
    return out


PRECEDENCE = {"?": 1, "&&": 2, "||": 2, "==": 3, "!=": 3, "<": 3, ">": 3, "<=": 3, ">=": 3, "...": 4, "..<": 4, "+": 5, "-": 5, "*": 6, "/": 6}


class Parser:
    """Text of an initializer or a body -> a tuple tree. A body is a list of `let`s and one result."""

    def __init__(self, text: str) -> None:
        self.tokens = tokenize(text)
        self.pos = 0

    def peek(self) -> str:
        return self.tokens[self.pos][1] if self.tokens[self.pos][0] != "end" else ""

    def kind(self) -> str:
        return self.tokens[self.pos][0]

    def next(self) -> tuple[str, str]:
        token = self.tokens[self.pos]
        self.pos += 1
        return token

    def newlines(self) -> None:
        while self.kind() == "newline":
            self.pos += 1

    def expect(self, value: str) -> None:
        if self.peek() != value:
            raise Unreadable(f"expected {value!r}, found {self.peek()!r}")
        self.pos += 1

    def body(self) -> tuple:
        """The whole text: `let name[: T] = expr` lines, then the result."""
        lets = []
        self.newlines()
        while self.peek() == "let":
            self.next()
            name = self.next()[1]
            if self.peek() == ":":
                while self.peek() != "=":
                    if self.kind() in ("end", "newline"):
                        raise Unreadable("a local without a value")
                    self.next()
            self.expect("=")
            lets.append((name, self.expression()))
            self.newlines()
        if self.peek() == "return":
            self.next()
        result = self.expression()
        self.newlines()
        if self.peek():
            raise Unreadable(f"unexpected {self.peek()!r}")
        return ("body", tuple(lets), result)

    def expression(self, minimum: int = 0) -> tuple:
        self.newlines()
        left = self.unary()
        while True:
            mark = self.pos
            self.newlines()  # an operator may start the next line
            operator = self.peek()
            precedence = PRECEDENCE.get(operator)
            if precedence is None or precedence < minimum or self.kind() != "op":
                self.pos = mark
                return left
            self.next()
            if operator == "?":
                yes = self.expression(1)
                self.newlines()
                self.expect(":")
                left = ("if", left, yes, self.expression(1))
            else:
                left = ("binary", operator, left, self.expression(precedence + 1))

    def unary(self) -> tuple:
        if self.peek() in ("-", "!"):
            operator = self.next()[1]
            return ("unary", operator, self.unary())
        return self.postfix(self.primary())

    def primary(self) -> tuple:
        kind, value = self.next()
        if kind == "number":
            text = value.replace("_", "")
            return ("number", float(int(text, 16)) if text.startswith("0x") else float(text))
        if kind == "string":
            return ("string", value[1:-1])
        if value == "switch":
            return self.switch()
        if kind == "name":
            return ("name", value)
        if value == ".":
            return ("implicit", self.next()[1])
        if value == "(":
            inner = self.expression()
            self.expect(")")
            return inner
        raise Unreadable(f"unexpected {value!r}")

    def postfix(self, left: tuple) -> tuple:
        while True:
            mark = self.pos
            self.newlines()
            if self.peek() == ".":
                self.next()
                left = ("member", left, self.next()[1])
            elif self.pos == mark and self.peek() == "(":
                left = ("call", left, self.arguments())
            else:
                self.pos = mark
                return left

    def arguments(self) -> tuple:
        self.expect("(")
        out = []
        while self.peek() != ")":
            label = None
            if self.kind() == "name" and self.tokens[self.pos + 1][1] == ":":
                label = self.next()[1]
                self.next()
            out.append((label, self.expression()))
            if self.peek() == ",":
                self.next()
        self.expect(")")
        return tuple(out)

    def switch(self) -> tuple:
        subject = self.expression()
        self.newlines()
        self.expect("{")
        cases = []
        self.newlines()
        while self.peek() != "}":
            names: list[str] | None = []
            if self.peek() == "default":
                self.next()
                names = None
            else:
                self.expect("case")
                while True:
                    self.expect(".")
                    names.append(self.next()[1])
                    if self.peek() != ",":
                        break
                    self.next()
            self.expect(":")
            self.newlines()
            if self.peek() == "return":
                self.next()
            cases.append((tuple(names) if names is not None else None, self.expression()))
            self.newlines()
        self.expect("}")
        return ("switch", subject, tuple(cases))


# ---------------------------------------------------------------- evaluation

FONT_SCALE = Formula("fontScale", "var(--hud-font-scale)", frozenset({"fontScale"}))
SYSTEM_COLORS = {"white": (255, 255, 255, 1.0), "black": (0, 0, 0, 1.0), "clear": (0, 0, 0, 0.0)}
CURVES = {"easeOut": "ease-out", "easeIn": "ease-in", "easeInOut": "ease-in-out", "linear": "linear"}


def number_text(value: float) -> str:
    text = f"{value:.6f}".rstrip("0").rstrip(".")
    return text if text not in ("", "-0") else "0"


def js_of(value: object) -> str:
    if isinstance(value, Formula):
        return value.js
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return number_text(float(value))
    raise Unreadable(f"{value!r} is not a number")


def css_of(value: object) -> str:
    return value.css if isinstance(value, Formula) else js_of(value)


def round_half_away(value: float) -> float:
    return math.copysign(math.floor(abs(value) + 0.5), value)


@dataclass
class Evaluator:
    """Resolves constants by their Swift names, from the inside of the enclosing types out."""
    declarations: dict[str, Declaration]
    live: dict[str, object] = field(default_factory=lambda: {"PickyAppFontScaleStore.staticCGScale": FONT_SCALE})
    _values: dict[tuple, object] = field(default_factory=dict)
    _active: list[tuple] = field(default_factory=list)

    def value(self, key: str, instance: Instance | None = None) -> object:
        """The value of a constant or of a computed property (of `instance`, for a struct's own)."""
        if key in self.live:
            return self.live[key]
        cache = (key, instance)
        if cache in self._values:
            return self._values[cache]
        if cache in self._active:
            raise Unreadable(f"{key} refers to itself")
        declaration = self.declarations.get(key)
        if declaration is None:
            raise Unreadable(f"unknown constant {key}")
        self._active.append(cache)
        try:
            value = self.run(declaration, {}, instance)
        finally:
            self._active.pop()
        self._values[cache] = value
        return value

    def run(self, declaration: Declaration, scope: dict[str, object], instance: Instance | None) -> object:
        parser = Parser(declaration.body)
        tree = parser.body()
        hint = (declaration.type or "").strip()
        return self.convert(self.evaluate(tree, Context(declaration.path, dict(scope), instance, hint)), hint)

    @staticmethod
    def convert(value: object, hint: str) -> object:
        return Duration(value) if hint == "Duration" and isinstance(value, float) else value

    def call(self, key: str, arguments: dict[str, object], instance: Instance | None = None) -> object:
        """A Swift function applied to arguments given by parameter name."""
        declaration = self.declarations[key]
        names = {name for _, name in declaration.parameters}
        return self.run(declaration, {name: value for name, value in arguments.items() if name in names}, instance)

    # ---- tree

    def evaluate(self, tree: tuple, context: "Context") -> object:
        return getattr(self, f"_{tree[0]}")(tree, context)

    def _body(self, tree: tuple, context: "Context") -> object:
        for name, expression in tree[1]:
            context.scope[name] = self.evaluate(expression, context)
        return self.evaluate(tree[2], context)

    def _number(self, tree: tuple, context: "Context") -> object:
        return tree[1]

    def _string(self, tree: tuple, context: "Context") -> object:
        return tree[1]

    def _if(self, tree: tuple, context: "Context") -> object:
        condition = self.evaluate(tree[1], context)
        if isinstance(condition, bool):
            return self.evaluate(tree[2] if condition else tree[3], context)
        if not isinstance(condition, Formula):
            raise Unreadable("a condition that is not a comparison")
        yes, no = self.evaluate(tree[2], context), self.evaluate(tree[3], context)
        parameters = condition.parameters | _parameters_of(yes) | _parameters_of(no)
        return Formula(f"({condition.js} ? {js_of(yes)} : {js_of(no)})", "", parameters)

    def _switch(self, tree: tuple, context: "Context") -> object:
        subject = self.evaluate(tree[1], context)
        if not isinstance(subject, EnumCase):
            raise Unreadable("a switch over something that is not a known case")
        for names, result in tree[2]:
            if names is None or subject.name in names:
                return self.evaluate(result, context)
        raise Unreadable(f"no case for {subject.name}")

    def _unary(self, tree: tuple, context: "Context") -> object:
        value = self.evaluate(tree[2], context)
        if tree[1] != "-":
            raise Unreadable("!")
        return self.arithmetic("-", 0.0, value) if isinstance(value, Formula) else -_number(value)

    def _binary(self, tree: tuple, context: "Context") -> object:
        operator = tree[1]
        left = self.evaluate(tree[2], context)
        right = self.evaluate(tree[3], context)
        if operator in ("...", "..<"):
            return Range(_number(left), _number(right) - (1 if operator == "..<" else 0))
        if operator in ("==", "!=") and isinstance(left, EnumCase) and isinstance(right, EnumCase):
            return (left == right) == (operator == "==")
        return self.arithmetic(operator, left, right)

    @staticmethod
    def arithmetic(operator: str, left: object, right: object) -> object:
        if isinstance(left, Formula) or isinstance(right, Formula):
            parameters = _parameters_of(left) | _parameters_of(right)
            if operator in ("+", "-", "*", "/"):
                return Formula(f"({js_of(left)} {operator} {js_of(right)})", f"({css_of(left)} {operator} {css_of(right)})", parameters)
            if operator in ("<", ">", "<=", ">="):
                return Formula(f"{js_of(left)} {operator} {js_of(right)}", "", parameters)
            raise Unreadable(f"{operator} on a live value")
        a, b = _number(left), _number(right)
        results = {
            "+": lambda: a + b, "-": lambda: a - b, "*": lambda: a * b, "/": lambda: a / b,
            "<": lambda: a < b, ">": lambda: a > b, "<=": lambda: a <= b, ">=": lambda: a >= b, "==": lambda: a == b, "!=": lambda: a != b,
        }
        if operator not in results:
            raise Unreadable(f"operator {operator}")
        return results[operator]()

    def _implicit(self, tree: tuple, context: "Context") -> object:
        name = tree[1]
        if name == "infinity":
            return math.inf
        if name == "zero" and context.hint.endswith("Size"):
            return Size(0.0, 0.0)
        if name in SYSTEM_COLORS and context.hint in ("Color", "NSColor", ""):
            return FixedColor(*SYSTEM_COLORS[name])
        return EnumCase(name)

    def _name(self, tree: tuple, context: "Context") -> object:
        return self.reference(tree[1], context)

    def reference(self, name: str, context: "Context") -> object:
        """A dotted or bare Swift name."""
        if name in context.scope:
            return context.scope[name]
        if context.instance is not None:
            fields = dict(context.instance.fields)
            if name in fields:
                return fields[name]
            key = f"{context.instance.type}.{name}"
            if key in self.declarations and not self.declarations[key].function:
                return self.value(key, None if self.declarations[key].static else context.instance)
        if name in self.live:
            return self.live[name]
        for depth in range(len(context.path), -1, -1):
            key = ".".join((*context.path[:depth], name))
            if key in self.live or key in self.declarations:
                return self.value(key)
        raise Unreadable(f"unknown name {name}")

    def _member(self, tree: tuple, context: "Context") -> object:
        dotted = _dotted(tree)
        if dotted is not None:
            head, _, rest = dotted.partition(".")
            if head == "Self":
                return self.reference(rest, context)
            if head not in context.scope:
                try:
                    return self.reference(dotted, context)
                except Unreadable as error:
                    if f"unknown name {dotted}" != str(error):
                        raise
            if dotted.split(".")[-1] in SYSTEM_COLORS and dotted.split(".")[-2] in ("Color", "NSColor"):
                return FixedColor(*SYSTEM_COLORS[dotted.split(".")[-1]])
        value, name = self.evaluate(tree[1], context), tree[2]
        if isinstance(value, Range) and name in ("lowerBound", "upperBound"):
            return value.lower if name == "lowerBound" else value.upper
        if isinstance(value, (Size, Insets, FontSize)) and hasattr(value, name):
            return getattr(value, name)
        if isinstance(value, Record) and name in dict(value.fields):
            return dict(value.fields)[name]
        if isinstance(value, Instance):
            return self.reference(name, Context(tuple(value.type.split(".")), {}, value, ""))
        raise Unreadable(f"member .{name}")

    def _call(self, tree: tuple, context: "Context") -> object:
        target = tree[1]
        arguments = [(label, self.evaluate(expression, context)) for label, expression in tree[2]]
        labels = {label: value for label, value in arguments if label}
        values = [value for _, value in arguments]
        name = _dotted(target) or (target[1] if target[0] == "implicit" else target[2] if target[0] == "member" else "")
        last = name.split(".")[-1]
        if target[0] == "member" and last in ("rounded", "opacity", "withAlphaComponent"):
            return self.method(last, self.evaluate(target[1], context), values)
        if name in ("CGFloat", "Double", "TimeInterval", "Int", "Int64", "UInt64", "abs", "ceil", "floor", "min", "max"):
            return self.function(name, values)
        if name in ("CGSize", "NSSize", "init") and set(labels) == {"width", "height"}:
            return Size(labels["width"], labels["height"])
        if name in ("EdgeInsets", "NSEdgeInsets"):
            return Insets(*(labels[edge] for edge in ("top", "leading", "bottom", "trailing")))
        if name in ("Color", "NSColor"):
            return self.color(values, labels)
        if last == "themed" and len(values) == 1 and isinstance(values[0], EnumCase):
            return ThemedColor(values[0].name)
        if last in ("seconds", "milliseconds", "nanoseconds") and len(values) == 1:
            return Duration(_number(values[0]) / {"seconds": 1, "milliseconds": 1e3, "nanoseconds": 1e9}[last])
        if last in CURVES and "duration" in labels:
            return Motion(CURVES[last], duration=_number(labels["duration"]))
        if last == "spring" and {"response", "dampingFraction"} <= set(labels):
            return Motion("spring", response=_number(labels["response"]), damping=_number(labels["dampingFraction"]))
        if last == "systemFont" and "ofSize" in labels:
            return FontSize(labels["ofSize"])
        function = self.function_named(name, context)
        if function is not None:
            if len(arguments) != len(function.parameters):
                raise Unreadable(f"{name}(...) with defaults")
            scope = {parameter: value for (_, parameter), value in zip(function.parameters, values)}
            return self.run(function, scope, None if function.static else context.instance)
        if labels and len(labels) == len(arguments) and re.fullmatch(r"[A-Z]\w*", last) and not {"red", "size"} & set(labels):
            return Record(tuple(labels.items()))
        raise Unreadable(f"call {name}(...)")

    def function_named(self, name: str, context: "Context") -> Declaration | None:
        name = name.removeprefix("Self.")
        paths = [context.path[:depth] for depth in range(len(context.path), -1, -1)]
        if context.instance is not None:
            paths.insert(0, tuple(context.instance.type.split(".")))
        for path in paths:
            found = self.declarations.get(".".join((*path, name)))
            if found is not None and found.function:
                return found
        # `notchShoulder` is a constant and a function: the function is kept beside it.
        return next((self.declarations[key] for path in paths if (key := ".".join((*path, name)) + "()") in self.declarations), None)

    @staticmethod
    def method(name: str, value: object, arguments: list) -> object:
        if name == "rounded":
            rule = arguments[0].name if arguments else "toNearestOrAwayFromZero"
            js = {"up": "Math.ceil", "down": "Math.floor", "toNearestOrAwayFromZero": "Math.round"}.get(rule)
            css = {"up": "up", "down": "down", "toNearestOrAwayFromZero": "nearest"}.get(rule)
            if js is None:
                raise Unreadable(f".rounded(.{rule})")
            if isinstance(value, Formula):
                return Formula(f"{js}({value.js})", f"round({css}, {value.css}, 1)", value.parameters)
            apply = {"up": math.ceil, "down": math.floor, "toNearestOrAwayFromZero": round_half_away}[rule]
            return float(apply(_number(value)))
        alpha = _number(arguments[0])
        if isinstance(value, ThemedColor):
            return ThemedColor(value.token, round(value.alpha * alpha, 4))
        if isinstance(value, FixedColor):
            # `withAlphaComponent` sets the alpha and `.opacity` multiplies it; they agree on an opaque color.
            if name == "withAlphaComponent" and value.alpha != 1:
                raise Unreadable("withAlphaComponent on a translucent color")
            return FixedColor(value.red, value.green, value.blue, round(value.alpha * alpha, 4))
        raise Unreadable(f".{name} on something that is not a color")

    @staticmethod
    def function(name: str, values: list) -> object:
        if name in ("min", "max"):
            if any(isinstance(value, Formula) for value in values):
                parameters = frozenset().union(*(_parameters_of(value) for value in values))
                return Formula(
                    f"Math.{name}({', '.join(js_of(v) for v in values)})", f"{name}({', '.join(css_of(v) for v in values)})", parameters)
            return (min if name == "min" else max)(_number(value) for value in values)
        value = values[0]
        if name in ("ceil", "floor"):
            return Evaluator.method("rounded", value, [EnumCase("up" if name == "ceil" else "down")])
        if name == "abs":
            return abs(_number(value))
        if name.startswith(("Int", "UInt")):
            return float(int(_number(value)))
        return value

    @staticmethod
    def color(values: list, labels: dict[str, object]) -> object:
        if "hex" in labels:
            digits = str(labels["hex"]).lstrip("#")
            if not re.fullmatch(r"[0-9A-Fa-f]{6}", digits):
                raise Unreadable(f"hex {digits}")
            return FixedColor(*(int(digits[i:i + 2], 16) for i in (0, 2, 4)))
        if len(values) == 1 and isinstance(values[0], (ThemedColor, FixedColor)):
            return values[0]
        raise Unreadable("this Color initializer")


@dataclass
class Context:
    path: tuple[str, ...]
    scope: dict[str, object]
    instance: Instance | None
    hint: str


def _number(value: object) -> float:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    raise Unreadable(f"{value!r} is not a number")


def _parameters_of(value: object) -> frozenset[str]:
    return value.parameters if isinstance(value, Formula) else frozenset()


def _dotted(tree: tuple) -> str | None:
    if tree[0] == "name":
        return tree[1]
    if tree[0] == "member":
        head = _dotted(tree[1])
        return f"{head}.{tree[2]}" if head else None
    return None


def read_files(root: Path, files: list[Path]) -> list[Declaration]:
    out = []
    for file in files:
        out += read_declarations(file.read_text(), file.relative_to(root).as_posix())
    return out
