#!/usr/bin/env python3
"""Run the PoC fixture scenarios through Cua Driver and grade each step.

A step passes only when app-owned state changed as expected (the fixture's
state line or the Chrome tab title) AND the frontmost app and mouse stayed
where they were. The driver's own `effect` is recorded next to it, so the
table also shows where the driver's self-report disagrees with reality.

Prerequisites (see README.md): an embedded `cua-driver serve` daemon on
--socket, the fixture app running, and `observe` built from observe.swift.
Chrome scenarios launch a separate Chrome instance with a throwaway profile
through the driver's background `launch_app` and quit it afterwards.

Usage:
  cua-compare.py --cua /tmp/cuapoc/cua --socket /tmp/cuapoc/cua.sock \
      --observe /tmp/cuapoc/observe --fixture-log /tmp/cuapoc/fixture.log \
      --fixture-pid <pid> --fixture-html <abs path> [--chrome] [--hidden]
"""

import argparse
import json
import os
import re
import subprocess
import time

SESSION = "poc"

# Every cua-driver process decides telemetry from its own environment, and the
# CLI client posts lifecycle and per-command events on its own (telemetry.rs in
# cua-driver-rs v0.38.0). Turning it off only on the daemon is not enough.
NO_TELEMETRY_ENV = {**os.environ, "DO_NOT_TRACK": "1",
                    "CUA_DRIVER_RS_TELEMETRY_ENABLED": "false",
                    "CUA_DRIVER_RS_UPDATE_CHECK": "false"}


class Driver:
    def __init__(self, cua, socket):
        self.cua = cua
        self.socket = socket

    def call(self, tool, args):
        args = dict(args)
        if tool not in ("list_windows",):
            args.setdefault("session", SESSION)
        t0 = time.monotonic()
        proc = subprocess.run(
            [self.cua, "call", "--socket", self.socket, tool, json.dumps(args, ensure_ascii=False)],
            capture_output=True, text=True, env=NO_TELEMETRY_ENV)
        ms = int((time.monotonic() - t0) * 1000)
        try:
            out = json.loads(proc.stdout)
        except json.JSONDecodeError:
            out = {"status": "error", "raw": (proc.stdout + proc.stderr)[:400]}
        return out, ms

    def windows(self, pid):
        out, _ = self.call("list_windows", {"pid": pid})
        return out.get("windows", [])

    def window_id(self, pid, title_part):
        for w in self.windows(pid):
            if title_part in (w.get("title") or ""):
                return w["window_id"]
        return None

    def find(self, pid, wid, role, label, tries=5):
        """Snapshot the window and return (token, snapshot ms). Re-reads when
        the target is missing, because web trees appear lazily."""
        for attempt in range(tries):
            out, ms = self.call("get_window_state", {
                "pid": pid, "window_id": wid, "include_screenshot": False,
                "tree_format": "elements", "max_elements": 600})
            for e in out.get("elements", []):
                text = " ".join(str(e.get(k) or "") for k in ("label", "value", "title", "identifier"))
                if e.get("role") == role and label.lower() in text.lower():
                    return e["element_token"], ms, attempt + 1
            time.sleep(0.5)
        return None, ms, tries


def observe(observe_bin, pid):
    return json.loads(subprocess.run([observe_bin, str(pid)], capture_output=True, text=True).stdout)


def fixture_state(log):
    with open(log, encoding="utf-8") as f:
        lines = [l.strip() for l in f if l.startswith("native ")]
    return lines[-1] if lines else ""


def run_step(drv, obs_bin, pid, name, act, check, state_fn, rows):
    before = observe(obs_bin, pid)
    s0 = state_fn()
    t0 = time.monotonic()
    result, ms, extra = act()
    time.sleep(0.6)
    after = observe(obs_bin, pid)
    # HID idle is reset only by real user input (PoC 2.3), so a value smaller
    # than the step's duration means the user touched the Mac during it and
    # front/mouse changes cannot be blamed on the driver.
    user_input = after["hidIdle"] < (time.monotonic() - t0)
    s1 = state_fn()
    changed = check(s0, s1)
    rows.append({
        "step": name,
        "applied": changed,
        "status": result.get("status") or ("refused" if result.get("refusal") else "ok"),
        "effect": result.get("effect"),
        "route": result.get("route"),
        "delivery": (result.get("delivery") or {}).get("mode"),
        "refusal": (result.get("refusal") or {}).get("code"),
        "ms": ms,
        "front_kept": before["front"] == after["front"],
        "mouse_kept": before["mouse"] == after["mouse"],
        "user_input": user_input,
        "hidden_after": after.get("targetHidden"),
        "extra": extra,
        "hint": (result.get("hint") or result.get("summary") or result.get("raw") or "")[:140],
    })


def field(state, key):
    m = re.search(rf"{key}=(\S*)", state)
    return m.group(1) if m else None


def web_field(state, key):
    web = state.split("web=", 1)[1] if "web=" in state else ""
    m = re.search(rf"{key}=(\S*)", web)
    return m.group(1) if m else None


def element_action(drv, pid, wid, role, label, tool, extra_args=None):
    def act():
        token, snap_ms, attempts = drv.find(pid, wid, role, label)
        if not token:
            return {"status": "not_found"}, 0, f"snapshot {snap_ms}ms x{attempts}"
        args = {"element_token": token}
        args.update(extra_args or {})
        out, ms = drv.call(tool, args)
        return out, ms, f"snapshot {snap_ms}ms x{attempts}"
    return act


def fixture_scenarios(drv, pid):
    native = drv.window_id(pid, "AXPOC Native")
    web = drv.window_id(pid, "AXPOC Web")
    n = lambda key: lambda a, b: field(a, key) != field(b, key)
    w = lambda key: lambda a, b: web_field(a, key) != web_field(b, key)
    return [
        ("native click button", element_action(drv, pid, native, "AXButton", "Increment", "click"), n("count")),
        ("native click checkbox", element_action(drv, pid, native, "AXCheckBox", "Agree", "click"), n("agree")),
        ("native set_value text (Korean)", element_action(drv, pid, native, "AXTextField", "Name", "set_value", {"value": "피키 set"}), n("name")),
        ("native type_text (Korean)", element_action(drv, pid, native, "AXTextField", "", "type_text", {"text": " 한글abc"}), n("name")),
        ("native popup set_value Pro", element_action(drv, pid, native, "AXPopUpButton", "Plan", "set_value", {"value": "Pro"}), n("plan")),
        ("native menu path", lambda: (*drv.call("invoke_menu", {"pid": pid, "window_id": native, "path": ["Fixture", "Do Thing"]}), ""), n("menu")),
        ("wkwebview click button", element_action(drv, pid, web, "AXButton", "Increment", "click"), w("count")),
        ("wkwebview click div role=button", element_action(drv, pid, web, "AXButton", "Custom div", "click"), w("count")),
        ("wkwebview click checkbox", element_action(drv, pid, web, "AXCheckBox", "Agree", "click"), w("agree")),
        ("wkwebview set_value text", element_action(drv, pid, web, "AXTextField", "Email", "set_value", {"value": "set@x"}), w("email")),
        ("wkwebview type_text (Korean)", element_action(drv, pid, web, "AXTextField", "Email", "type_text", {"text": "피키@x"}), w("email")),
        ("wkwebview select set_value Pro", element_action(drv, pid, web, "AXPopUpButton", "Plan", "set_value", {"value": "Pro"}), w("plan")),
    ]


def chrome_title(drv, pid):
    for w in drv.windows(pid):
        t = w.get("title") or ""
        if "AXPOC" in t:
            return t
    return ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cua", required=True)
    ap.add_argument("--socket", required=True)
    ap.add_argument("--observe", required=True)
    ap.add_argument("--fixture-log", required=True)
    ap.add_argument("--fixture-pid", type=int, required=True)
    ap.add_argument("--fixture-html", required=True)
    ap.add_argument("--chrome", action="store_true")
    ap.add_argument("--hidden", action="store_true")
    ap.add_argument("--json-out")
    a = ap.parse_args()

    drv = Driver(a.cua, a.socket)
    drv.call("start_session", {})
    rows = []
    pid = a.fixture_pid
    state = lambda: fixture_state(a.fixture_log)
    for name, act, check in fixture_scenarios(drv, pid):
        run_step(drv, a.observe, pid, name, act, check, state, rows)
        if "Pro" in name:
            time.sleep(1.0)

    if a.hidden:
        subprocess.run(["osascript", "-e", f'tell application "System Events" to set visible of (first process whose unix id is {pid}) to false'])
        time.sleep(1)
        native = drv.window_id(pid, "AXPOC Native")
        run_step(drv, a.observe, pid, "hidden app click button",
                 element_action(drv, pid, native, "AXButton", "Increment", "click"),
                 lambda x, y: field(x, "count") != field(y, "count"), state, rows)
        subprocess.run(["osascript", "-e", f'tell application "System Events" to set visible of (first process whose unix id is {pid}) to true'])

    chrome_pid = None
    if a.chrome:
        profile = "/tmp/cuapoc/chrome-profile"
        os.makedirs(profile, exist_ok=True)
        before = observe(a.observe, pid)
        out, ms = drv.call("launch_app", {
            "bundle_id": "com.google.Chrome", "creates_new_application_instance": True,
            "additional_arguments": [f"--user-data-dir={profile}", "--no-first-run",
                                     "--no-default-browser-check", "--new-window",
                                     "file://" + a.fixture_html]})
        chrome_pid = out.get("pid")
        time.sleep(4)
        after = observe(a.observe, pid)
        rows.append({"step": "chrome launch_app (background)", "applied": bool(chrome_pid),
                     "status": out.get("launch_state") or out.get("status"), "effect": None,
                     "route": None, "delivery": None, "refusal": (out.get("refusal") or {}).get("code"),
                     "ms": ms, "front_kept": before["front"] == after["front"],
                     "mouse_kept": before["mouse"] == after["mouse"], "hidden_after": None,
                     "extra": f"self_activation_suppressed={out.get('self_activation_suppressed')}",
                     "hint": (out.get("hint") or "")[:140]})
        if chrome_pid:
            cwid = None
            for _ in range(20):
                cwid = drv.window_id(chrome_pid, "AXPOC")
                if cwid:
                    break
                time.sleep(0.5)
            ctitle = lambda: chrome_title(drv, chrome_pid)
            t = lambda key: lambda x, y: (re.search(rf"{key}=(\S*)", x) or [None, None])[1] != (re.search(rf"{key}=(\S*)", y) or [None, None])[1]
            for name, role, label, tool, extra, key in [
                ("chrome click button", "AXButton", "Increment", "click", None, "count"),
                ("chrome click div role=button", "AXButton", "Custom div", "click", None, "count"),
                ("chrome click checkbox", "AXCheckBox", "Agree", "click", None, "agree"),
                ("chrome set_value text", "AXTextField", "Email", "set_value", {"value": "set@x"}, "email"),
                ("chrome type_text (Korean)", "AXTextField", "Email", "type_text", {"text": "피키@x"}, "email"),
                ("chrome select set_value Pro", "AXPopUpButton", "Plan", "set_value", {"value": "Pro"}, "plan"),
                ("chrome select click (expect refusal)", "AXPopUpButton", "Plan", "click", None, "plan"),
            ]:
                run_step(drv, a.observe, chrome_pid, name,
                         element_action(drv, chrome_pid, cwid, role, label, tool, extra),
                         t(key), ctitle, rows)
            # Navigation-style wait: click the link, then poll for the new heading.
            def link_and_wait():
                out, ms, extra = element_action(drv, chrome_pid, cwid, "AXLink", "Continue", "click")()
                t0 = time.monotonic()
                token, _, attempts = drv.find(chrome_pid, cwid, "AXHeading", "Welcome aboard", tries=10)
                return out, ms, f"heading {'found' if token else 'missing'} after {int((time.monotonic()-t0)*1000)}ms"
            run_step(drv, a.observe, chrome_pid, "chrome click link + wait heading", link_and_wait,
                     lambda x, y: True, ctitle, rows)

    if a.json_out:
        with open(a.json_out, "w", encoding="utf-8") as f:
            json.dump(rows, f, ensure_ascii=False, indent=1)
    print("| step | applied | effect | route | refusal | ms | front kept | mouse kept | user input | note |")
    print("|---|---|---|---|---|---|---|---|---|---|")
    for r in rows:
        print(f"| {r['step']} | {r['applied']} | {r['effect']} | {r['route']} | {r['refusal']} | {r['ms']} | "
              f"{r['front_kept']} | {r['mouse_kept']} | {r.get('user_input')} | {r['extra']} {r['hint'][:80]} |")
    print(f"CHROME_PID={chrome_pid}")


if __name__ == "__main__":
    main()
