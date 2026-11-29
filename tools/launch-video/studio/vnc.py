#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["vncdotool==1.4.2", "pillow"]
# ///
"""Shoot and drive the launch-video VM through its framebuffer.

    studio/vnc.py shot public/shots/ko/010-first-run.png
    studio/vnc.py move 1019 425 click wait 1.5 shot after.png
    studio/vnc.py down ctrl down alt wait 2 up alt up ctrl
    studio/vnc.py drag 1023 707 1800 1010
    studio/vnc.py move 960 600 scroll 4                # shows what is further down, -4 further up
    studio/vnc.py snap a.png wait 0.4 snap b.png      # frames of something in motion
    studio/vnc.py down ctrl down meta wait 2 up meta up ctrl   # hold Control + Option

The command line runs in order. Coordinates are guest points (1920x1080); the
framebuffer is twice that. The pointer is not part of a shot: the video draws
its own. Key names are vncdotool's; on this server `meta` is Option and `alt`
is Command.

`studio/vm.sh up` starts `studio/vnc.py serve`, which holds the one VNC
connection of a shooting session and takes these commands on a local socket.
Virtualization's VNC server is experimental: a second or a quickly repeated
connection crashed tart (and with it the VM) on 2026-11-10, so nothing else may
connect to it.
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import warnings
from pathlib import Path

ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], cwd=Path(__file__).parent, text=True).strip())
# The defaults are the film's shooting VM. Another VM (scripts/vm-theme-e2e/run.sh) sets these four, so it
# keeps its own state and socket and never touches the film VM's.
STUDIO = Path(os.environ.get("PICKY_VNC_STATE_DIR") or ROOT / "build/launch-video/studio")
STATE = STUDIO / "state.env"
# A unix socket path is limited to about 100 bytes, so it cannot live under the checkout.
SOCKET = Path(os.environ.get("PICKY_VNC_SOCKET") or "/private/tmp/picky-launch-video-vnc.sock")
# Framebuffer pixels per coordinate unit, and the frame a shot must have.
SCALE = int(os.environ.get("PICKY_VNC_SCALE") or 2)
EXPECTED = tuple(int(side) for side in (os.environ.get("PICKY_VNC_FRAME") or f"{1920 * SCALE}x{1080 * SCALE}").split("x"))


def read_state() -> dict[str, str]:
    if not STATE.exists():
        sys.exit("studio: the VM is not up. Run studio/vm.sh up.")
    return dict(line.split("=", 1) for line in STATE.read_text().splitlines() if "=" in line)


def send(args: list[str]) -> None:
    if not SOCKET.exists():
        sys.exit("studio: no VNC session. Run studio/vm.sh up.")
    with socket.socket(socket.AF_UNIX) as connection:
        connection.connect(str(SOCKET))
        connection.sendall(json.dumps({"cwd": str(Path.cwd()), "args": args}).encode() + b"\n")
        failed = False
        for line in connection.makefile():
            reply = json.loads(line)
            if "error" in reply:
                print(f"studio: {reply['error']}", file=sys.stderr)
                failed = True
            elif "out" in reply:
                print(reply["out"])
        sys.exit(1 if failed else 0)


def serve() -> None:
    warnings.filterwarnings("ignore")
    from twisted.internet import defer, reactor, task
    from twisted.internet.protocol import Factory
    from twisted.protocols.basic import LineReceiver
    from vncdotool.client import VNCDoToolClient, VNCDoToolFactory, factory_connect

    state = read_state()

    class Session(VNCDoToolClient):
        painted_at = 0.0
        frames = 0

        def vncConnectionMade(self) -> None:
            super().vncConnectionMade()
            # Right after connecting the server shows a blank 1280x720
            # placeholder. It answers one full-frame request and from then on
            # only reports what changed, so ask once, late, and keep asking for
            # changes.
            reactor.callLater(3.0, self.framebufferUpdateRequest)

        def commitUpdate(self, rectangles=None) -> None:
            if rectangles:
                self.painted_at = time.monotonic()
                self.frames += 1
            reactor.callLater(0.02, self.framebufferUpdateRequest, incremental=True)

    class SessionFactory(VNCDoToolFactory):
        protocol = Session
        password = state["VNC_PASSWORD"]
        nocursor = True

        def clientConnectionLost(self, connector, reason) -> None:
            print("studio: VNC connection lost", flush=True)
            reactor.callLater(0, reactor.stop)

    session: dict[str, Session] = {}

    @defer.inlineCallbacks
    def shot(out: Path, settle: float = 0.5, limit: float = 8.0):
        client = session["client"]
        started = time.monotonic()
        # Wait for a first frame, then for the screen to stop changing.
        while time.monotonic() - started < limit and (
            client.frames == 0 or time.monotonic() - client.painted_at < settle
        ):
            yield task.deferLater(reactor, 0.05, lambda: None)
        screen = client.screen
        if client.frames == 0 or screen is None or screen.size != EXPECTED:
            raise RuntimeError(f"no {EXPECTED[0]}x{EXPECTED[1]} frame from the VM yet")
        out.parent.mkdir(parents=True, exist_ok=True)
        screen.convert("RGB").save(out, compress_level=3)
        return str(out)

    @defer.inlineCallbacks
    def run(cwd: Path, args: list[str], reply):
        client = session["client"]
        queue = list(args)
        while queue:
            verb = queue.pop(0)
            if verb in ("shot", "snap"):
                # shot waits for the screen to stop changing; snap takes the frame as it is.
                out = Path(queue.pop(0))
                out = out if out.is_absolute() else cwd / out
                reply({"out": (yield shot(out, settle=0.5 if verb == "shot" else 0.0))})
            elif verb == "move":
                x, y = int(queue.pop(0)), int(queue.pop(0))
                client.mouseMove(x * SCALE, y * SCALE)
            elif verb == "click":
                client.mouseDown(1)
                yield task.deferLater(reactor, 0.06, lambda: None)
                client.mouseUp(1)
            elif verb == "drag":
                x1, y1, x2, y2 = (int(queue.pop(0)) for _ in range(4))
                client.mouseMove(x1 * SCALE, y1 * SCALE)
                yield task.deferLater(reactor, 0.15, lambda: None)
                client.mouseDown(1)
                steps = 24
                for step in range(1, steps + 1):
                    yield task.deferLater(reactor, 0.02, lambda: None)
                    client.mouseMove(
                        round((x1 + (x2 - x1) * step / steps) * SCALE),
                        round((y1 + (y2 - y1) * step / steps) * SCALE),
                    )
                yield task.deferLater(reactor, 0.15, lambda: None)
                client.mouseUp(1)
            elif verb == "scroll":
                # A wheel notch is a press of pointer button 4 (wheel up) or 5 (wheel down). The guest
                # scrolls naturally, so wheel up shows what is further down. One notch is about 10 points.
                notches = int(queue.pop(0))
                for _ in range(abs(notches)):
                    client.mouseDown(4 if notches > 0 else 5)
                    client.mouseUp(4 if notches > 0 else 5)
                    yield task.deferLater(reactor, 0.03, lambda: None)
            elif verb == "wait":
                yield task.deferLater(reactor, float(queue.pop(0)), lambda: None)
            elif verb == "key":
                client.keyPress(queue.pop(0))
            elif verb == "down":
                client.keyDown(queue.pop(0))
            elif verb == "up":
                client.keyUp(queue.pop(0))
            elif verb == "type":
                for char in queue.pop(0):
                    client.keyPress(char)
                    yield task.deferLater(reactor, 0.03, lambda: None)
            else:
                raise RuntimeError(f"unknown verb {verb!r}")

    class Commands(LineReceiver):
        delimiter = b"\n"
        MAX_LENGTH = 1 << 20

        def lineReceived(self, line: bytes) -> None:
            request = json.loads(line)

            def reply(message: dict) -> None:
                self.sendLine(json.dumps(message).encode())

            if "client" not in session:
                reply({"error": "the VNC connection is not ready"})
                self.transport.loseConnection()
                return
            done = run(Path(request["cwd"]), request["args"], reply)
            done.addErrback(lambda failure: reply({"error": failure.getErrorMessage()}))
            done.addBoth(lambda _: self.transport.loseConnection())

    factory = SessionFactory()
    factory.deferred.addCallback(lambda client: session.update(client=client))
    factory.deferred.addErrback(lambda failure: (print(f"studio: {failure.getErrorMessage()}", flush=True), reactor.stop()))
    factory_connect(factory, "127.0.0.1", int(state["VNC_PORT"]), socket.AF_INET)

    SOCKET.unlink(missing_ok=True)
    commands = Factory.forProtocol(Commands)
    reactor.listenUNIX(str(SOCKET), commands, mode=0o600)
    reactor.addSystemEventTrigger("before", "shutdown", lambda: SOCKET.unlink(missing_ok=True))
    print("studio: VNC session started", flush=True)
    reactor.run()


if __name__ == "__main__":
    arguments = sys.argv[1:]
    if not arguments:
        sys.exit(__doc__)
    if arguments == ["serve"]:
        serve()
    else:
        send(arguments)
