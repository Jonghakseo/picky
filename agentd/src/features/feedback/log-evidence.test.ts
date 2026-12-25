import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTestDir } from "../../__tests__/test-dir.js";
import { collectLogEvidence } from "./log-evidence.js";

let logs: string;
beforeEach(() => { logs = mkdtempSync(join(tmpdir(), "picky-evidence-")); });
afterEach(() => removeTestDir(logs));

const daemonLog = (...lines: string[]) => writeFileSync(join(logs, "agentd.stdout.log"), `${lines.join("\n")}\n`);
const evidence = async () => Object.fromEntries((await collectLogEvidence(logs)).map(({ name, text }) => [name, text]));
const at = (second: number) => `2026-06-23T09:${String(Math.floor(second / 60)).padStart(2, "0")}:${String(second % 60).padStart(2, "0")}.000Z`;

describe("what a report says of the daemons' log", () => {
  // parity: P25-113
  it("is the tools by name and status, and allowed words and counts, never what was said or done", async () => {
    daemonLog(
      `${at(0)} picky-agentd tool activity sessionId="secret-session" tool="read" status=running previewChars=999`,
      "user chat should never appear",
      'command="rm -rf sensitive" result="private output"',
      `${at(1)} picky-agentd tool activity sessionId="secret-session" tool="bash" status=succeeded previewChars=999`,
      `${at(2)} picky-agentd lifecycle event="followUpRequested" sessionId="secret-session" sessionStatus="completed" isStreaming=true textChars=42 source="voice-follow-up" cwd="/Users/jane/private" outcome="private error"`,
      `${at(3)} picky-agentd lifecycle event="unapprovedEvent" text="private"`,
    );
    const files = await evidence();
    expect(files["agentd.tool-events.txt"]!.split("\n").slice(2)).toEqual(["", `${at(0)} tool=read status=running`, `${at(1)} tool=bash status=succeeded`, "", "Counts by tool:", "bash: 1", "read: 1"]);
    expect(files["agentd.lifecycle-events.txt"]!.split("\n").slice(2)).toEqual([
      "# Events: 1 (latest 300 maximum)", "sourceTailTruncated=false", "eventLimitTruncated=false", "outputTruncated=false",
      `timestamp=${at(2)} event=followUpRequested sessionStatus=completed isStreaming=true textChars=42 source=voice-follow-up`, "",
    ]);
    const bodies = [files["agentd.tool-events.txt"], files["agentd.lifecycle-events.txt"]].map((text) => text!.split("\n").slice(2).join("\n"));
    expect(bodies.join("\n")).not.toMatch(/chat|sensitive|private|unapproved|jane|secret/);
    expect(files["agentd.session-identity.txt"]).not.toMatch(/chat should|sensitive|output"|unapproved|jane/);
  });

  // parity: P25-113
  it("keeps the newest of each: 300 tools, 400 session lines, and 300 lifecycle events in 64 KiB", async () => {
    const wide = ["queuedSteeringCount", "queuedFollowUpCount", "pendingDeliveryCount", "expectedInputDeliveryCount", "steeringCount", "followUpCount", "removedCount", "textChars"].map((name) => `${name}=${"9".repeat(20)}`).join(" ");
    daemonLog(...Array.from({ length: 500 }, (_, index) => [
      `${at(index)} picky-agentd tool activity tool="t${index}" status=running`,
      `${at(index)} picky-agentd started sessionId="s${index}" cwd="/work"`,
      `${at(index)} picky-agentd lifecycle event="followUpQueued" ageMs=${index} ${wide}`,
    ]).flat());
    const { "agentd.tool-events.txt": tools, "agentd.session-identity.txt": sessions, "agentd.lifecycle-events.txt": lifecycle } = await evidence();
    expect(tools!.match(/ tool=t\d+ /g)).toHaveLength(300);
    expect(tools).toContain("tool=t499 ");
    expect(sessions!.match(/ session=s\d+ event=/g)).toHaveLength(400);
    expect(sessions).toContain("session=s499 ");
    expect(Buffer.byteLength(lifecycle!)).toBeLessThanOrEqual(64 * 1024);
    expect(lifecycle).toMatch(/eventLimitTruncated=true\noutputTruncated=true\n/);
    expect(lifecycle).toContain("ageMs=499");
  });

  // parity: P25-114
  it("shows how titles changed and which sessions share a file, without the user's name", async () => {
    daemonLog(
      `${at(0)} picky-agentd empty pickle session queued sessionId="A" cwd="/Users/jane/dev/app" contextId="c"`,
      `${at(1)} picky-agentd terminal tail started sessionId="A" sessionFilePath="/Users/jane/.pi/agent/sessions/--Users-jane--/shared.jsonl"`,
      `${at(2)} picky-agentd pickle session title refreshed from pi sessionId="A" previousTitle="New Pickle" name="감시모드 앱"`,
      `${at(3)} picky-agentd terminal tail started sessionId="B" cwd=${JSON.stringify("C:\\Users\\Jane Doe\\app")} sessionFilePath=${JSON.stringify("C:\\Users\\Jane Doe\\sessions\\shared.jsonl")}`,
      `${at(4)} picky-agentd tool activity sessionId="C" tool="bash" status=running`,
    );
    const { "agentd.session-identity.txt": text } = await evidence();
    expect(text!.split("\n").slice(5)).toEqual([
      "", "## Timeline",
      `${at(0)} session=A event="empty pickle session queued" cwd=/Users/<redacted-user>/dev/app`,
      `${at(1)} session=A event="terminal tail started" sessionFile=shared.jsonl`,
      `${at(2)} session=A event="pickle session title refreshed from pi" previousTitle="New Pickle" -> name="감시모드 앱"`,
      `${at(3)} session=B event="terminal tail started" cwd=C:\\\\Users\\\\<redacted-user>\\\\app sessionFile=shared.jsonl`,
      "", "## Per-session summary",
      "session=A cwd=/Users/<redacted-user>/dev/app", '  titleTimeline: "New Pickle" -> "감시모드 앱"', "  sessionFiles: shared.jsonl",
      "session=B cwd=C:\\\\Users\\\\<redacted-user>\\\\app", "  sessionFiles: shared.jsonl",
      "", "## Shared Pi session files (possible cross-load)", "shared.jsonl <- session=A, session=B",
    ]);
    expect(text).not.toMatch(/jane/i);
  });

  it("goes on from the first whole line of a long log, also when the cut is inside a character", async () => {
    const line = `${at(0)} picky-agentd tool activity tool="bash" status=running`;
    for (const shift of [0, 1, 2]) {
      daemonLog("가".repeat(1_700_000), "x".repeat(shift), line);
      expect((await evidence())["agentd.tool-events.txt"]).toContain("bash: 1");
    }
  });
});

describe("what it says of the gateway's log", () => {
  // parity: P25-115
  it("is the starts and the Telegram connection, without tokens and names", async () => {
    writeFileSync(join(logs, "gateway.stdout.log"), `${[
      `${at(0)} picky-gateway startup port=17640 dataDir="/Users/somebody/Library/Application Support/Picky/Remote" web=true`,
      `${at(1)} picky-gateway client connected deviceId="dev_private"`,
      `${at(2)} picky-gateway messenger send failed channel="telegram" error="telegram sendMessage failed"`,
      `${at(3)} picky-gateway telegram receive loop ended error="request to https://api.telegram.org/bot123456789:${"B".repeat(35)}/getMe failed"`,
      "an unstructured line",
    ].join("\n")}\n`);
    expect((await evidence())["gateway.messenger-events.txt"]!.split("\n").slice(3)).toEqual([
      `${at(0)} picky-gateway startup port=17640 dataDir="/Users/<redacted-user>/Library/Application Support/Picky/Remote" web=true`,
      `${at(3)} picky-gateway telegram receive loop ended error="request to https://api.telegram.org/<redacted>/getMe failed"`,
    ]);
    writeFileSync(join(logs, "gateway.stdout.log"), Array.from({ length: 250 }, (_, index) => `${at(index)} picky-gateway telegram poll n=${index}\n`).join(""));
    const { "gateway.messenger-events.txt": text } = await evidence();
    expect(text!.match(/ telegram poll /g)).toHaveLength(200);
    expect(text).toContain("n=249");
  });
});

it("says of a log that is not there that it is not", async () => {
  const files = await evidence();
  expect(files["agentd.tool-events.txt"]).toContain("(no agentd stdout log present)");
  expect(files["agentd.session-identity.txt"]).toContain("(no agentd stdout log present)");
  expect(files["agentd.lifecycle-events.txt"]).toContain("(absent");
  expect(files["gateway.messenger-events.txt"]).toContain("(no gateway stdout log present");
});
