#!/usr/bin/env python3
"""Drive one Cua Driver binary the way Picky's executor does, and record what it answers and what the app saw.

Made for comparing engine versions before the pin in scripts/fetch-cua-driver.sh moves
(docs/device-control-design.md 8.7). The daemon is started with PickyCuaDriverLaunchPlan's arguments and
environment, every call is one socket connection carrying Picky's request line, replies are decoded as
PickyCuaDriverClient.decodeReply does, and element tokens are built as the executor builds them
(`<snapshot_id>:<row>`). Only two test apps are addressed, both opened in the background: Fixture.app
(day.picky.devctl.fixture) and EditProbe.app (day.picky.devctl.editprobe).

Run it from a shell that Picky started: the engine needs Accessibility and inherits it from Picky.

  tools/ax-control-poc/build-fixture-app.sh                       # once: /tmp/axpoc/{Fixture,Holder,EditProbe}.app
  tools/ax-control-poc/engine-check.py run old <cua-driver A>     # every scenario, about three minutes
  tools/ax-control-poc/engine-check.py run new <cua-driver B>
  tools/ax-control-poc/engine-check.py compare old new

`run` takes --scenario to run one of: fixture, fields, edges, keys, minimized, hidden, dialog, long.
Results are JSON files in --work (default /tmp/cuapoc). Nothing here takes the foreground, and a scenario
refuses to start when its app comes up in front. Text typed by a key (press_key, hotkey) follows the input
source the user has selected at that moment; each step records it.
"""

import argparse
import json
import os
import re
import socket
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
READ_ARGS = {"include_screenshot": False, "tree_format": "both", "max_elements": 500}
SCENARIOS = ["fixture", "fields", "edges", "keys", "minimized", "hidden", "dialog", "long"]
# The closing tag of a tool call, written in two pieces so this file never holds the tag itself.
CLOSING_TAG = "</" + "parameter>"
# The input tools that take `post_action_wait` (Cua 0.73.0 on); `run --post-action-wait none` adds it to each of them.
WAITING_INPUT_TOOLS = {"click", "set_value", "type_text", "press_key", "hotkey", "scroll"}
POST_ACTION_WAIT = None


def sh(command):
    return subprocess.run(command, shell=True, capture_output=True, text=True).stdout.strip()


def host_bundle_id():
    """The app this shell runs under. Picky passes its own bundle id to the engine, which reports that app's grants.

    It is the outermost app among this process's ancestors: nearer ones are interpreters that happen to live in
    a bundle (Xcode's python3 is Python.app)."""
    pid, outermost = os.getppid(), None
    for _ in range(24):
        out = subprocess.run(["ps", "-o", "ppid=,comm=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
        parts = out.split(None, 1)
        if len(parts) < 2:
            break
        match = re.match(r"(.*\.app)/Contents/MacOS/", parts[1])
        if match:
            plist = os.path.join(match.group(1), "Contents", "Info.plist")
            found = subprocess.run(["/usr/libexec/PlistBuddy", "-c", "Print :CFBundleIdentifier", plist], capture_output=True, text=True).stdout.strip()
            outermost = found or outermost
        pid = int(parts[0])
        if pid <= 1:
            break
    return outermost or "com.jonghakseo.picky"


def built(work, name):
    """A helper compiled from <name>.swift next to this file, rebuilt when its source is newer."""
    source, binary = os.path.join(HERE, name + ".swift"), os.path.join(work, name)
    if not os.path.exists(binary) or os.path.getmtime(binary) < os.path.getmtime(source):
        subprocess.run(["swiftc", "-O", source, "-o", binary], check=True)
    return binary


def decode(raw):
    """PickyCuaDriverClient.decodeReply, plus PickyCuaToolResult's code, message, and effect."""
    if raw.get("ok") is not True:
        return {"transportError": raw.get("error", "unspecified")}
    result = raw.get("result") if isinstance(raw.get("result"), dict) else None
    if result is None:
        return {"transportError": "missing result"}
    content = result.get("content") if isinstance(result.get("content"), list) else []
    text = "\n".join(c["text"] for c in content if isinstance(c, dict) and isinstance(c.get("text"), str))
    structured = result.get("structuredContent") if isinstance(result.get("structuredContent"), dict) else {}
    is_error = result.get("isError") is True
    if structured.get("status") == "refused":
        is_error = True
    if structured.get("effect") == "refused" and isinstance(structured.get("error"), dict):
        is_error = True
    code = None
    for key in ("refusal", "error"):
        if isinstance(structured.get(key), dict) and isinstance(structured[key].get("code"), str):
            code = structured[key]["code"]
            break
    if code is None and isinstance(structured.get("code"), str):
        code = structured["code"]
    return {"isError": is_error, "text": text, "structured": structured, "code": code,
            "effect": structured.get("effect") if isinstance(structured.get("effect"), str) else None}


class Engine:
    def __init__(self, binary, work, tag, host):
        self.binary, self.host = binary, host
        self.socket = os.path.join(work, f"s-{tag}.sock")
        self.home = os.path.join(work, f"home-{tag}")
        self.log = os.path.join(work, f"daemon-{tag}.log")
        self.session = f"picky-check-{tag}"
        self.process = None
        if len(self.socket.encode()) >= 104:
            raise SystemExit(f"socket path is too long for a Unix socket: {self.socket}")

    def start(self):
        os.makedirs(self.home, exist_ok=True)
        with open(os.path.join(self.home, "config.json"), "w") as f:
            f.write('{"telemetry_enabled":false}')
        if os.path.exists(self.socket):
            os.unlink(self.socket)
        env = dict(os.environ, CUA_DRIVER_EMBEDDED="1", DO_NOT_TRACK="1", CUA_DRIVER_RS_TELEMETRY_ENABLED="false",
                   CUA_DRIVER_RS_UPDATE_CHECK="false", CUA_DRIVER_TELEMETRY_HOME=self.home, CUA_DRIVER_PARENT_LIVENESS_STDIN="1")
        log = open(self.log, "w")
        self.process = subprocess.Popen(
            [self.binary, "serve", "--embedded", "--socket", self.socket, "--no-overlay", "--no-permissions-gate",
             "--host-bundle-id", self.host, "--parent-liveness-stdio"],
            stdin=subprocess.PIPE, stdout=log, stderr=log, env=env)
        started = time.monotonic()
        while time.monotonic() - started < 8:
            if self.process.poll() is not None:
                raise SystemExit(f"the engine exited during startup with {self.process.returncode}; see {self.log}")
            try:
                probe = socket.socket(socket.AF_UNIX)
                probe.connect(self.socket)
                probe.close()
                return int((time.monotonic() - started) * 1000)
            except OSError:
                time.sleep(0.1)
        self.process.kill()
        raise SystemExit("the engine did not open its socket in 8 seconds")

    def call(self, tool, args, timeout=30):
        payload = dict(args, session=self.session)
        line = json.dumps({"method": "call", "name": tool, "args": payload}, ensure_ascii=False).encode() + b"\n"
        started = time.monotonic()
        connection = socket.socket(socket.AF_UNIX)
        connection.settimeout(timeout)
        try:
            connection.connect(self.socket)
            connection.sendall(line)
            buffer = b""
            while b"\n" not in buffer:
                chunk = connection.recv(65536)
                if not chunk:
                    break
                buffer += chunk
        except socket.timeout:
            return {"transportError": f"no answer in {timeout} seconds"}, int((time.monotonic() - started) * 1000)
        finally:
            connection.close()
        elapsed = int((time.monotonic() - started) * 1000)
        if not buffer.strip():
            return {"transportError": "the engine closed the connection without a reply"}, elapsed
        return decode(json.loads(buffer.split(b"\n")[0])), elapsed

    def stop(self):
        """Closes the daemon's stdin, which is how Picky ends it, and says how it went."""
        if self.process is None:
            return None
        started = time.monotonic()
        try:
            self.process.stdin.close()
            self.process.wait(timeout=4)
            return {"ms": int((time.monotonic() - started) * 1000), "code": self.process.returncode, "socketLeft": os.path.exists(self.socket)}
        except subprocess.TimeoutExpired:
            self.process.kill()
            return {"neededKill": True, "socketLeft": os.path.exists(self.socket)}


class App:
    """One of the test apps, opened in the background through LaunchServices so it never takes the user's focus."""

    def __init__(self, apps, name, executable, bundle_id, work, tag, arguments, ready):
        self.bundle = os.path.join(apps, name + ".app")
        self.pattern = f"{name}.app/Contents/MacOS/{executable}"
        self.bundle_id, self.arguments, self.ready = bundle_id, arguments, ready
        self.log = os.path.join(work, f"app-{tag}.log")
        self.pid = None

    def lines(self):
        with open(self.log, encoding="utf-8") as f:
            return [line.rstrip("\n") for line in f]

    def start(self):
        if not os.path.isdir(self.bundle):
            raise SystemExit(f"{self.bundle} is missing; run tools/ax-control-poc/build-fixture-app.sh")
        if sh(f"pgrep -f '{self.pattern}'"):
            raise SystemExit(f"{self.pattern} is already running; stop it first (two instances make every window ambiguous)")
        open(self.log, "w").close()
        command = ["open", "-g", "-n", "-o", self.log, "--stderr", self.log + ".err", self.bundle]
        subprocess.run(command + (["--args"] + self.arguments if self.arguments else []), check=True)
        started = time.monotonic()
        while time.monotonic() - started < 12 and not any(self.ready in line for line in self.lines()):
            time.sleep(0.2)
        found = sh(f"pgrep -n -f '{self.pattern}'")
        if not found:
            raise SystemExit(f"{self.bundle} did not start")
        self.pid = int(found)

    def stop(self):
        for signal in ("-TERM", "-KILL"):
            for pid in sh(f"pgrep -f '{self.pattern}'").split():
                subprocess.run(["kill", signal, pid], capture_output=True)
            time.sleep(0.4)
        return len(sh(f"pgrep -f '{self.pattern}'").split())


def fixture_app(apps, work, tag):
    html = os.path.join(apps, "Fixture.app", "Contents", "Resources", "fixture.html")
    return App(apps, "Fixture", "fixture", "day.picky.devctl.fixture", work, tag, [html], "web=AXPOC")


def probe_app(apps, work, tag, *arguments):
    return App(apps, "EditProbe", "editprobe", "day.picky.devctl.editprobe", work, tag, list(arguments), "ready")


def row_of(state, ident=None, role=None, label=None):
    """The row the executor would address: by accessibility identifier in the tree text, or by role and label."""
    if ident:
        quoted = r'(?: "(?:[^"\\]|\\.)*")?(?: = "(?:[^"\\]|\\.)*")?'
        match = re.search(rf"^\s*- \[(\d+)\] AX\w+{quoted}[^\n]*\[id={re.escape(ident)}\b", state.get("tree_markdown") or "", re.M)
        return int(match.group(1)) if match else None
    for element in state.get("elements") or []:
        text = " ".join(str(element.get(key) or "") for key in ("label", "title", "description"))
        if element.get("role") == role and (label or "").lower() in text.lower():
            return element.get("element_index")
    return None


def signature(markdown):
    """PickyCuaEngineParsing.contentSignature: the tree text without row numbers and the snapshot line."""
    lines = re.sub(r"\[\d+\] ", "", markdown or "").split("\n")
    return "\n".join(line for line in lines if line and "snapshot_id" not in line)


class Run:
    def __init__(self, engine, app, work, out):
        self.engine, self.app, self.out = engine, app, out
        self.observe_tool, self.focus_tool = built(work, "observe"), built(work, "focus-probe")
        self.windows = {}

    def observe(self):
        return json.loads(subprocess.run([self.observe_tool, str(self.app.pid)], capture_output=True, text=True).stdout or "{}")

    def focus(self):
        try:
            return json.loads(subprocess.run([self.focus_tool, str(self.app.pid)], capture_output=True, text=True, timeout=5).stdout or "{}")
        except (subprocess.TimeoutExpired, json.JSONDecodeError):
            return {}

    def begin(self):
        first = self.observe()
        if first.get("front") == self.app.bundle_id or first.get("targetActive"):
            raise SystemExit(f"{self.app.bundle} came up in front ({first}); not a background run")
        self.out["engineStartupMs"] = self.engine.start()
        reply, _ = self.engine.call("start_session", {})
        self.out["startSessionKeys"] = sorted(reply.get("structured", {}))
        reply, _ = self.engine.call("list_windows", {"pid": self.app.pid})
        listed = reply.get("structured", {}).get("windows") or []
        self.windows = {w.get("title"): w.get("window_id") for w in listed if w.get("layer") == 0}
        self.out["windowItemKeys"] = sorted({key for w in listed for key in w})
        self.out["atStart"] = {"front": first.get("front"), "focus": self.focus()}

    def read(self, window):
        reply, ms = self.engine.call("get_window_state", {"pid": self.app.pid, "window_id": window, **READ_ARGS})
        return reply.get("structured", {}), ms, reply

    def find(self, window, ident, role, label, tries=6):
        """Web content joins the tree a moment after the window does, so a missing row is read for again."""
        state = {}
        for _ in range(tries):
            state, _, _ = self.read(window)
            row = row_of(state, ident, role, label)
            if row is not None:
                return state, row
            time.sleep(0.5)
        return state, None

    def act(self, name, tool, window=None, ident=None, role=None, label=None, want=None, timeout=30, **arguments):
        """One input as the executor sends it. `want(all app lines, new app lines, the target's value after)` judges it."""
        seen, focus_before, before = len(self.app.lines()), self.focus(), self.observe()
        args = {"pid": self.app.pid}
        record = {"step": name, "tool": tool, "inputSource": focus_before.get("inputSource")}
        if window is not None:
            args["window_id"] = window
        targeted = ident is not None or role is not None
        if targeted:
            state, row = self.find(window, ident, role, label)
            if row is None:
                record["skipped"] = f"no row for {ident or (role, label)}"
                self.out["steps"].append(record)
                print(f"  {name:48s} SKIPPED: {record['skipped']}")
                return record
            args["element_token"] = f"{state.get('snapshot_id')}:{row}"
            own = next((e.get("element_token") for e in state.get("elements") or [] if e.get("element_index") == row), None)
            record["tokenMatchesEngine"] = own == args["element_token"]
        args.update(arguments)
        if POST_ACTION_WAIT and tool in WAITING_INPUT_TOOLS:
            args["post_action_wait"] = POST_ACTION_WAIT
        reply, ms = self.engine.call(tool, args, timeout)
        time.sleep(0.9)
        value = None
        if targeted:
            state, _, _ = self.read(window)
            again = row_of(state, ident, role, label)
            value = next((e.get("value") for e in state.get("elements") or [] if e.get("element_index") == again), None)
            value = None if value is None else str(value)
        after, focus_after, lines = self.observe(), self.focus(), self.app.lines()
        structured = reply.get("structured", {})
        record.update({
            "ms": ms, "isError": reply.get("isError"), "transportError": reply.get("transportError"), "code": reply.get("code"),
            "effect": reply.get("effect"), "route": structured.get("route"), "committed": structured.get("committed"),
            "delivery": (structured.get("delivery") or {}).get("mode") if isinstance(structured.get("delivery"), dict) else None,
            "text": (reply.get("text") or "")[:400], "structuredKeys": sorted(structured), "appSaw": lines[seen:], "valueAfter": value,
            "keyWindow": [focus_before.get("focusedWindow"), focus_after.get("focusedWindow")],
            "frontKept": before.get("front") == after.get("front"), "frontBecameApp": after.get("front") == self.app.bundle_id,
        })
        if want is not None:
            record["ok"] = bool(want(lines, lines[seen:], value))
        self.out["steps"].append(record)
        verdict = "" if "ok" not in record else ("ok " if record["ok"] else "NO ")
        outcome = record["transportError"] or record["code"] or record["effect"] or "-"
        shown = "" if value is None else f" value={value[:40]!r}{'…' if len(value) > 40 else ''}"
        print(f"  {name:48s} {verdict:3s} {outcome:28s} {str(record['route'])[:13]:13s} committed={str(record['committed']):13s} {ms:6d}ms{shown}"
              f"{' FRONT=TEST APP' if record['frontBecameApp'] else ''}")
        return record

    def finish(self):
        pid = self.engine.process.pid
        time.sleep(2)
        self.out["idle"] = {
            "children": sh(f"pgrep -P {pid} | tr '\\n' ' '"), "internetSockets": sh(f"lsof -a -n -P -p {pid} -i 2>/dev/null"),
            "cpuAndRss": sh(f"ps -o %cpu=,rss= -p {pid}"), "files": sh(f"cd '{self.engine.home}' && find . -type f | sort | tr '\\n' ' '"),
        }
        self.out["atEnd"] = {"front": self.observe().get("front"), "focus": self.focus(), "lastAppLine": (self.app.lines() or [""])[-1]}


# --- what a step is expected to leave behind -------------------------------------------------------------------

def value_is(expected):
    return lambda lines, new, value: value == expected


def saw(text):
    return lambda lines, new, value: any(text in line for line in new)


def state_has(part, text):
    """The fixture's last state line: `native ... web=...`; `part` is "native" or "web"."""
    def check(lines, new, value):
        last = next((line for line in reversed(lines) if line.startswith("native ")), "")
        native, _, web = last.partition(" web=")
        return f" {text}" in (" " + (native if part == "native" else web))
    return check


# --- scenarios ---------------------------------------------------------------------------------------------------

def scenario_fixture(run):
    """Fixture.app: native controls, WKWebView controls, refusals, and what the engine holds while idle."""
    native, web = run.windows.get("AXPOC Native"), run.windows.get("AXPOC Web")
    reply, _ = run.engine.call("list_apps", {})
    apps = reply.get("structured", {}).get("apps") or []
    run.out["appItemKeys"] = sorted({key for a in apps for key in a})
    run.out["fixtureListed"] = [a for a in apps if a.get("bundle_id") == run.app.bundle_id]
    reply, _ = run.engine.call("check_permissions", {})
    run.out["accessibilityGranted"] = reply.get("structured", {}).get("accessibility")
    run.out["reads"] = {}
    for title, window, role, label in (("AXPOC Native", native, "AXButton", "Increment"), ("AXPOC Web", web, "AXButton", "Increment")):
        state, _ = run.find(window, None, role, label)
        second, ms, _ = run.read(window)
        run.out["reads"][title] = {
            "elementKeys": sorted({key for e in state.get("elements") or [] for key in e}), "elements": len(state.get("elements") or []),
            "stateKeys": sorted(state), "tree": state.get("tree_markdown"), "snapshotID": state.get("snapshot_id"), "readMs": ms,
            "signatureStable": signature(state.get("tree_markdown")) == signature(second.get("tree_markdown")),
        }
    kept = run.find(native, "name", None, None)
    stale = f"{kept[0].get('snapshot_id')}:{kept[1]}"
    run.act("native click checkbox Agree", "click", native, role="AXCheckBox", label="Agree", want=state_has("native", "agree=true"))
    run.act("native set_value Name", "set_value", native, ident="name", want=state_has("native", "name=홍길동"), value="홍길동")
    run.act("native set_value popup Plan=Pro", "set_value", native, role="AXPopUpButton", label="Plan", want=state_has("native", "plan=Pro"), value="Pro")
    time.sleep(1.0)
    run.act("native invoke_menu Fixture > Do Thing", "invoke_menu", native, want=state_has("native", "menu=1"), path=["Fixture", "Do Thing"])
    run.act("native click button Increment", "click", native, ident="inc", want=state_has("native", "count=1"))
    run.act("native type_text into Name", "type_text", native, ident="name", text=" abc")
    run.act("native press_key a", "press_key", native, key="a")
    run.act("native hotkey shift+b", "hotkey", native, keys=["shift", "b"])
    run.act("native press_key tab", "press_key", native, key="tab")
    run.act("native scroll by page", "scroll", native, direction="down", amount=3, by="page")
    run.act("native scroll at an element", "scroll", native, ident="inc", direction="down", amount=3)
    run.act("click with a token from an old read", "click", native, element_token=stale)
    run.act("click with a made-up token", "click", native, element_token="nope:1")
    run.act("get_window_state of a missing window", "get_window_state", 99999999, **READ_ARGS)
    run.act("web click button Increment", "click", web, role="AXButton", label="Increment", want=state_has("web", "count=1"))
    run.act("web click div role=button", "click", web, role="AXButton", label="Custom div", want=state_has("web", "count=2"))
    run.act("web click checkbox Agree", "click", web, role="AXCheckBox", label="Agree", want=state_has("web", "agree=true"))
    run.act("web set_value Email", "set_value", web, role="AXTextField", label="Email", want=state_has("web", "email=set@x"), value="set@x")
    run.act("web type_text Email", "type_text", web, role="AXTextField", label="Email", text="me@picky.day")
    run.act("web set_value select Plan=Pro", "set_value", web, role="AXPopUpButton", label="Plan", want=state_has("web", "plan=Pro"), value="Pro")
    time.sleep(1.0)
    run.act("web scroll by page", "scroll", web, direction="down", amount=3, by="page")
    run.act("invoke_menu through the window that is not key", "invoke_menu", web, want=state_has("native", "menu=2"), path=["Fixture", "Do Thing"])
    run.act("native scroll by page after that menu", "scroll", native, direction="down", amount=3, by="page")


def scenario_fields(run):
    """EditProbe.app: what set_value and type_text do to text fields as the app sees them."""
    main, second = run.windows.get("EDITPROBE Main"), run.windows.get("EDITPROBE Second")
    run.act("set_value empty field with an action", "set_value", main, ident="tfAction", want=value_is("hello"), value="hello")
    run.act("set_value empty plain field (Hangul)", "set_value", main, ident="tfPlain", want=value_is("값 one"), value="값 one")
    run.act("type_text into the app's own text", "type_text", main, ident="tfExisting", text=" 추가")
    run.act("type_text after set_value on that field", "type_text", main, ident="tfPlain", text=" more")
    run.act("set_value search field", "set_value", main, ident="search", want=value_is("query"), value="query")
    run.act("set_value secure field", "set_value", main, ident="secure", value="pw123")
    run.act("set_value text view", "set_value", main, ident="notes", want=value_is("two words"), value="two words")
    run.act("set_value field in the second window", "set_value", second, ident="tfB", want=value_is("second"), value="second")
    run.act("set_value field with text in the second window", "set_value", second, ident="tfB2", want=value_is("바꾼 값"), value="바꾼 값")
    run.act("type_text field in the second window", "type_text", second, ident="tfB", text=" tail")
    run.act("set_value the first field again", "set_value", main, ident="tfAction", want=value_is("again"), value="again")
    # Where does a return go after each way of filling a field? The app prints which field took the newline.
    run.act("press_key return right after that set_value", "press_key", main, key="return")
    run.act("type_text into the first field", "type_text", main, ident="tfAction", text="go")
    run.act("press_key return right after that type_text", "press_key", main, want=saw("command tfAction insertNewline"), key="return")


def scenario_edges(run):
    """Values with a newline or a tab, fields that cannot be edited, text ending in a tool-call tag, and whether a
    global event monitor (what Picky's intervention monitor is) sees the engine's keys."""
    main, second = run.windows.get("EDITPROBE Main"), run.windows.get("EDITPROBE Second")
    log = run.app.log + ".events"
    with open(log, "w") as events:
        monitor = subprocess.Popen([built(os.path.dirname(run.app.log), "event-probe"), "40", "--synthetic-only"], stdout=events, stderr=subprocess.STDOUT)
    time.sleep(1.0)
    no_send = lambda lines, new, value: not any("SEND default button" in line for line in new)
    run.act("set_value plain field", "set_value", main, ident="tfAction", want=value_is("one"), value="one")
    run.act("set_value value with a newline", "set_value", main, ident="tfPlain", want=no_send, value="a\nb")
    run.act("set_value value with a tab", "set_value", main, ident="tfExisting", want=no_send, value="c\td")
    run.act("set_value disabled field", "set_value", second, ident="tfDisabled", value="x")
    run.act("set_value read-only field", "set_value", second, ident="tfReadOnly", value="x")
    run.act("press_key a on the main window", "press_key", main, key="a")
    run.act("hotkey cmd+a on the main window", "hotkey", main, keys=["cmd", "a"])
    run.act("type_text text view", "type_text", main, ident="notes", text=" typed")
    run.act("type_text ending in a tool-call closing tag", "type_text", main, ident="notes", text=" one" + CLOSING_TAG)
    run.act("type_text with balanced html tags", "type_text", main, ident="notes", text=" <b>bold</b>")
    run.act("set_value ending in a tool-call closing tag", "set_value", second, ident="tfB", value="four" + CLOSING_TAG)
    try:
        monitor.wait(timeout=45)
    except subprocess.TimeoutExpired:
        monitor.kill()
    events = [json.loads(line) for line in open(log) if line.strip().startswith("{")]
    synthetic = [e for e in events if "type" in e]
    run.out["globalMonitor"] = {
        "installed": events[0].get("monitorInstalled") if events else None, "totals": events[-1] if events else None,
        "syntheticFromEngine": sum(1 for e in synthetic if e.get("eventSourceUnixProcessID") == run.engine.process.pid),
        "syntheticFromOthers": sorted({e.get("eventSourceUnixProcessID") for e in synthetic} - {run.engine.process.pid}),
    }
    print(f"  a global event monitor saw {run.out['globalMonitor']['syntheticFromEngine']} of the engine's events; totals {run.out['globalMonitor']['totals']}")


def scenario_keys(run):
    """Keys to a window whose key focus is a plain view, in an app with more than one window."""
    main, second = run.windows.get("EDITPROBE Main"), run.windows.get("EDITPROBE Second")
    run.act("press_key a, focus on a plain view", "press_key", main, want=saw("catcher keyDown"), key="a")
    run.act("press_key b in the second window", "press_key", second, want=saw("change tfB"), key="b")
    run.act("hotkey shift+c, focus on a plain view", "hotkey", main, want=saw("catcher keyDown"), keys=["shift", "c"])
    run.act("press_key d, focus on a plain view", "press_key", main, want=saw("catcher keyDown"), key="d")


def scenario_minimized(run):
    """set_value in a minimized window, then in a visible one of the same app."""
    run.act("set_value in a minimized window", "set_value", run.windows.get("EDITPROBE Second"), ident="tfB", want=value_is("min"), value="min")
    run.act("set_value in the visible window", "set_value", run.windows.get("EDITPROBE Main"), ident="tfAction", want=value_is("vis"), value="vis")


def scenario_hidden(run):
    """set_value and a click in an app that is hidden."""
    main = run.windows.get("EDITPROBE Main")
    run.act("set_value in a hidden app", "set_value", main, ident="tfAction", want=value_is("hid"), value="hid")
    run.act("click the default button in a hidden app", "click", main, role="AXButton", label="Send", want=saw("SEND default button"))


def scenario_dialog(run):
    """A button whose press closes its own window."""
    run.act("click a button that closes its window", "click", run.windows.get("EDITPROBE Dialog"), role="AXButton", label="OK closes", want=saw("DIALOG button pressed"))


def scenario_long(run):
    """How long a long value takes: the executor gives one engine call 30 seconds."""
    main = run.windows.get("EDITPROBE Main")
    for count in (50, 200, 1000):
        text = ("abcdefghi " * (count // 10 + 1))[:count].rstrip() + "."
        run.act(f"set_value {len(text)} characters", "set_value", main, ident="tfPlain", want=value_is(text), timeout=120, value=text)
    text = ("lorem ipsum " * 20)[:200]
    run.act("type_text 200 characters into a text view", "type_text", main, ident="notes", timeout=120, text=text)


SETUP = {
    "fixture": (scenario_fixture, lambda apps, work, tag: fixture_app(apps, work, tag)),
    "fields": (scenario_fields, lambda apps, work, tag: probe_app(apps, work, tag)),
    "edges": (scenario_edges, lambda apps, work, tag: probe_app(apps, work, tag)),
    "keys": (scenario_keys, lambda apps, work, tag: probe_app(apps, work, tag, "--catcher")),
    "minimized": (scenario_minimized, lambda apps, work, tag: probe_app(apps, work, tag, "--minimize-second")),
    "hidden": (scenario_hidden, lambda apps, work, tag: probe_app(apps, work, tag, "--hide")),
    "dialog": (scenario_dialog, lambda apps, work, tag: probe_app(apps, work, tag)),
    "long": (scenario_long, lambda apps, work, tag: probe_app(apps, work, tag)),
}


def run_scenario(label, binary, scenario, options):
    tag = f"{label}-{scenario}"
    version = subprocess.run([binary, "--version"], capture_output=True, text=True, env=dict(
        os.environ, DO_NOT_TRACK="1", CUA_DRIVER_RS_TELEMETRY_ENABLED="false", CUA_DRIVER_RS_UPDATE_CHECK="false")).stdout.strip()
    out = {"label": label, "scenario": scenario, "engine": version, "hostBundleID": options.host_bundle_id, "postActionWait": POST_ACTION_WAIT, "steps": []}
    steps, make_app = SETUP[scenario]
    app = make_app(options.apps, options.work, tag)
    engine = Engine(binary, options.work, tag, options.host_bundle_id)
    print(f"[{label}] {scenario}: {version}")
    try:
        app.start()
        time.sleep(1.2 if scenario in ("minimized", "hidden") else 0.2)
        run = Run(engine, app, options.work, out)
        run.begin()
        steps(run)
        run.finish()
    finally:
        out["engineStop"] = engine.stop()
        out["appsLeft"] = app.stop()
        with open(os.path.join(options.work, f"engine-check-{tag}.json"), "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=1)
        print(f"[{label}] {scenario}: engine stop {out['engineStop']}, test apps left running: {out['appsLeft']}")


# --- compare -------------------------------------------------------------------------------------------------------

def cell(step):
    if step is None:
        return "(not run)"
    if step.get("skipped"):
        return "skipped"
    verdict = "" if "ok" not in step else ("ok " if step["ok"] else "NO ")
    outcome = step.get("transportError") or step.get("code") or step.get("effect") or "-"
    committed = f" {step['committed']}" if step.get("committed") else ""
    return f"{verdict}{outcome} {str(step.get('route'))[:5]}{committed}"


def compare(labels, options):
    different = 0
    for scenario in (options.scenario or SCENARIOS):
        loaded = []
        for label in labels:
            path = os.path.join(options.work, f"engine-check-{label}-{scenario}.json")
            loaded.append(json.load(open(path, encoding="utf-8")) if os.path.exists(path) else None)
        if not any(loaded):
            continue
        print(f"\n== {scenario}: " + " | ".join(f"{label} = {(d or {}).get('engine', 'not run')}" for label, d in zip(labels, loaded)))
        names = []
        for data in loaded:
            names += [s["step"] for s in (data or {}).get("steps", []) if s["step"] not in names]
        for name in names:
            steps = [next((s for s in (d or {}).get("steps", []) if s["step"] == name), None) for d in loaded]
            cells = [cell(s) for s in steps]
            saw_each = [tuple((s or {}).get("appSaw") or []) for s in steps]
            marks = []
            if len(set(cells)) > 1:
                marks.append("answer")
            # The fixture prints its whole state on every change, so one earlier difference would mark every later step.
            if scenario != "fixture" and len(set(saw_each)) > 1:
                marks.append("what the app saw")
            if len({(s or {}).get("valueAfter") for s in steps}) > 1:
                marks.append("value")
            if len({tuple((s or {}).get("keyWindow") or []) for s in steps}) > 1:
                marks.append("key window")
            different += 1 if marks else 0
            print(f"  {name[:46]:46s} | " + " | ".join(f"{c[:40]:40s}" for c in cells) + (f"  << differs: {', '.join(marks)}" if marks else ""))
            if "what the app saw" in marks or "value" in marks or "key window" in marks:
                for label, step in zip(labels, steps):
                    if step and not step.get("skipped"):
                        seen = " | ".join(step.get("appSaw") or []) or "(nothing)"
                        value = step.get("valueAfter")
                        shown = repr(value) if value is None or len(value) <= 60 else f"{value[:60]!r}… ({len(value)} characters)"
                        print(f"      {label}: value {shown}, key window {step.get('keyWindow')}, {step.get('ms')}ms, input source {str(step.get('inputSource')).rsplit('.', 1)[-1]}")
                        print(f"         app saw: {seen[:600]}")
        for key in ("windowItemKeys", "appItemKeys", "startSessionKeys", "accessibilityGranted", "idle", "engineStop", "globalMonitor"):
            # Memory, cpu, and milliseconds vary from run to run; what the engine holds open and how it ended do not.
            steady = [{k: v for k, v in ((d or {}).get(key) or {}).items() if k not in ("cpuAndRss", "ms", "totals")}
                      if isinstance((d or {}).get(key), dict) else (d or {}).get(key) for d in loaded if d and key in d]
            values = [json.dumps(value, ensure_ascii=False, sort_keys=True) for value in steady]
            if values and len(set(values)) > 1:
                different += 1
                print(f"  {key} differs:")
                for label, data in zip(labels, loaded):
                    print(f"      {label}: {json.dumps((data or {}).get(key), ensure_ascii=False)[:500]}")
        if scenario == "fixture":
            for title in ("AXPOC Native", "AXPOC Web"):
                reads = [(d or {}).get("reads", {}).get(title) for d in loaded]
                for key in ("elementKeys", "stateKeys", "signatureStable", "tree"):
                    values = [json.dumps(r.get(key), ensure_ascii=False) for r in reads if r]
                    if len(set(values)) > 1:
                        different += 1
                        print(f"  read of {title}: {key} differs")
                        for label, read in zip(labels, reads):
                            print(f"      {label}: {json.dumps((read or {}).get(key), ensure_ascii=False)[:700]}")
                slow = [f"{label} {r['readMs']}ms" for label, r in zip(labels, reads) if r]
                print(f"  read of {title}: {', '.join(slow)}")
    print(f"\n{different} row(s) differ between {', '.join(labels)}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--work", default="/tmp/cuapoc", help="where results, logs, sockets, and built helpers go")
    parser.add_argument("--apps", default="/tmp/axpoc", help="the folder build-fixture-app.sh wrote")
    parser.add_argument("--host-bundle-id", default=None, help="bundle id given to the engine; default: the app this shell runs under")
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="run scenarios with one engine binary")
    run.add_argument("label")
    run.add_argument("binary")
    run.add_argument("--scenario", action="append", choices=SCENARIOS)
    run.add_argument("--post-action-wait", choices=["default", "none"], help="send this post_action_wait with every input that takes it")
    compared = commands.add_parser("compare", help="print what differs between runs")
    compared.add_argument("labels", nargs="+")
    compared.add_argument("--scenario", action="append", choices=SCENARIOS)
    commands.add_parser("host-bundle-id", help="print the bundle id of the app this shell runs under")
    options = parser.parse_args()
    sys.stdout.reconfigure(line_buffering=True)  # progress shows as it happens when the output goes to a file
    options.host_bundle_id = options.host_bundle_id or host_bundle_id()
    if options.command == "host-bundle-id":
        print(options.host_bundle_id)
        return
    os.makedirs(options.work, exist_ok=True)
    if options.command == "compare":
        compare(options.labels, options)
        return
    global POST_ACTION_WAIT
    POST_ACTION_WAIT = options.post_action_wait
    if not os.access(options.binary, os.X_OK):
        raise SystemExit(f"{options.binary} is not an executable")
    for scenario in (options.scenario or SCENARIOS):
        run_scenario(options.label, os.path.abspath(options.binary), scenario, options)


if __name__ == "__main__":
    main()
