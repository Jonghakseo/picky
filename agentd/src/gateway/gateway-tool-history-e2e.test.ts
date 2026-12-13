/**
 * The phone's tool history over real processes: a background Host (mock runtime) runs the gateway and a Pickle's child, the
 * child runs one `bash` call and saves it in its Pi session file as Pi does, and the phone's `session.toolHistory` and
 * `session.toolDetail` bring that call back through the gateway and the Host. The audit log names the queries and the room,
 * never the command or its output. A Pickle whose child released itself is read without starting it again.
 *
 * Throwaway Host with its own support folder and free ports; never the user's Picky.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REMOTE_PROTOCOL_VERSION } from "../remote/constants.js";
import { hostRemoteAccessStatePath, parseHostRemoteAccessState } from "../remote/host-remote-access.js";
import { MOCK_TOOL_COMMAND, MOCK_TOOL_MARKER, MOCK_TOOL_OUTPUT } from "../runtime/mock-runtime.js";
import { hashDeviceToken } from "./device-store.js";
import { freePort } from "./dev/host-process.js";
import { open as openHostClient, runCleanups, startHost, supportFolder, type RunningHost } from "../host/__tests__/background-host.js";

const deviceToken = randomBytes(32).toString("base64url");
const cookie = `picky_remote=${deviceToken}`;

let supportDir: string;
let gatewayPort = 0;
let origin = "";
let runningHost: RunningHost;

beforeAll(async () => {
  supportDir = await supportFolder();
  gatewayPort = await freePort();
  origin = `http://127.0.0.1:${gatewayPort}`;
  await mkdir(join(supportDir, "Settings"), { recursive: true });
  await writeFile(join(supportDir, "Settings", "settings.json"), JSON.stringify({ remoteAccess: { enabled: true, entrance: "localOnly", port: gatewayPort } }));
  await mkdir(join(supportDir, "Remote"), { recursive: true, mode: 0o700 });
  await writeFile(join(supportDir, "Remote", "devices.json"), JSON.stringify({
    version: 1,
    devices: [{ id: "device-e2e", name: "E2E Phone", tokenHash: hashDeviceToken(deviceToken), createdAt: new Date().toISOString(), pushSubscriptions: [] }],
  }), { mode: 0o600 });
  // Every Pickle keeps a stand-in Pi session file, where the mock saves its `bash` call. Short idle thresholds (as in
  // `host/child-idle-release-e2e.test.ts`) let the Pickle's child release itself once its turn is over, so the detail is
  // also read from a sleeping Pickle.
  runningHost = await startHost(supportDir, {
    HOME: supportDir,
    PICKY_AGENTD_MOCK_PI_SESSION_FILES: "1",
    PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1",
    PICKY_CHILD_IDLE_RELEASE_MS: "700",
    PICKY_CHILD_VIEW_IDLE_RELEASE_MS: "500",
  });
  await until(async () => {
    try {
      return parseHostRemoteAccessState(JSON.parse(await readFile(hostRemoteAccessStatePath(supportDir), "utf8")))?.gateway.state === "running";
    } catch {
      return false;
    }
  }, "the Host did not start the gateway", 60_000);
}, 180_000);

afterAll(async () => {
  await runCleanups();
});

describe("a phone reading a Pickle's tool history", () => {
  it("lists the call the Pickle ran and reads its saved input and output through the Host", async () => {
    const phone = await openSocket();
    try {
      const welcome = await phone.waitFor((message) => message.type === "welcome");
      expect(welcome.features).toContain("toolHistory");
      phone.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
      await phone.waitFor((message) => message.type === "mac" && (message.mac as { connected: boolean }).connected === true, 30_000);

      const created = await phone.command({ type: "pickle.create", cwd: supportDir }, 90_000);
      expect(created.ok).toBe(true);
      const sessionId = (created.data as { sessionId: string }).sessionId;
      phone.send({ type: "room.open", roomId: sessionId });
      await phone.waitFor((message) => message.type === "session.snapshot" && message.sessionId === sessionId, 30_000);

      const control = await openHostClient(runningHost, supportDir, "/host");
      const children = async () => ((await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string }>).filter((child) => child.sessionId === sessionId);
      const sent = await phone.command({ type: "session.send", sessionId, text: `${MOCK_TOOL_MARKER} run something`, kind: "followUp" }, 30_000);
      expect(sent.ok).toBe(true);
      // The turn runs in the Pickle's own child.
      expect(await children()).toHaveLength(1);
      await phone.waitFor((message) => message.type === "session.transaction" && message.sessionId === sessionId && JSON.stringify(message.mutations).includes('"status":"succeeded"'), 30_000);

      const history = await phone.query({ type: "session.toolHistory", sessionId });
      expect(history.ok).toBe(true);
      const entries = (history.data as { entries: Array<{ toolCallId: string; name: string; status: string; argsPreview?: string }> }).entries;
      const call = entries.find((entry) => entry.name === "bash");
      expect(call).toMatchObject({ status: "succeeded" });
      expect(call?.argsPreview).toContain("printf");

      // The child saved the call in its session file; the gateway names that file and the Host relays the read.
      const output = await until(async () => {
        const answer = await phone.query({ type: "session.toolDetail", sessionId, toolCallId: call!.toolCallId, part: "result" });
        return answer.ok && (answer.data as { status: string }).status === "ready" ? answer.data : undefined;
      }, "the call's output was never read", 20_000);
      expect(output).toEqual({ status: "ready", text: MOCK_TOOL_OUTPUT });
      const input = await phone.query({ type: "session.toolDetail", sessionId, toolCallId: call!.toolCallId, part: "arguments" });
      expect(input.ok).toBe(true);
      expect(JSON.parse((input.data as { text: string }).text)).toEqual({ command: MOCK_TOOL_COMMAND });

      // The Pickle's child releases itself once the turn is quiet. Reading the call again answers from the session file and
      // starts no child: the Host never holds `getToolHistoryDetail` for one.
      await until(async () => (await children()).length === 0 || undefined, "the Pickle's child never released itself", 90_000);
      const asleep = await phone.query({ type: "session.toolDetail", sessionId, toolCallId: call!.toolCallId, part: "result" });
      expect(asleep).toMatchObject({ ok: true, data: { status: "ready", text: MOCK_TOOL_OUTPUT } });
      expect(await children()).toEqual([]);

      // A room the gateway does not hold, and a call the room does not list, are not found.
      const other = await phone.query({ type: "session.toolHistory", sessionId: "session-nobody" });
      expect(other).toMatchObject({ ok: false, error: { code: "notFound" } });
      const unknownCall = await phone.query({ type: "session.toolDetail", sessionId, toolCallId: "nope", part: "result" });
      expect(unknownCall).toMatchObject({ ok: false, error: { code: "notFound" } });

      // The log is written off the answer's path.
      const audit = await until(async () => {
        const text = await readFile(join(supportDir, "Remote", "audit.jsonl"), "utf8").catch(() => "");
        return text.split("\n").filter((line) => line.includes('"action":"query"')).length >= 3 ? text : undefined;
      }, "the queries were not logged", 5_000);
      const queries = audit.split("\n").filter((line) => line.includes('"action":"query"')).map((line) => JSON.parse(line) as Record<string, unknown>);
      for (const entry of queries) {
        // Which room and from where (the connection's address, for the Mac's activity list); never the call, its input or output.
        expect(Object.keys(entry).filter((key) => key !== "ingress").sort()).toEqual(["action", "at", "deviceId", "ip", "sessionId", "type"]);
        expect(entry.sessionId).toBe(sessionId);
      }
      expect(audit).not.toContain("alert(1)");
      expect(audit).not.toContain(call!.toolCallId);
    } finally {
      phone.close();
    }
  }, 180_000);
});

type Message = Record<string, unknown> & { type: string };

async function openSocket() {
  const socket = new WebSocket(`ws://127.0.0.1:${gatewayPort}/api/ws`, {
    headers: { Origin: origin, Host: `127.0.0.1:${gatewayPort}`, Cookie: cookie },
  });
  const received: Message[] = [];
  socket.on("message", (data) => received.push(JSON.parse(data.toString()) as Message));
  await new Promise<void>((done, fail) => {
    socket.once("open", () => done());
    socket.once("unexpected-response", (_request, response) => fail(new Error(`upgrade refused: ${response.statusCode}`)));
    socket.once("error", fail);
  });
  const send = (message: unknown): void => socket.send(JSON.stringify(message));
  const waitFor = async (predicate: (message: Message) => boolean, timeoutMs = 10_000): Promise<Message> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = received.find(predicate);
      if (found) return found;
      await new Promise((done) => setTimeout(done, 50));
    }
    throw new Error(`no matching message within ${timeoutMs} ms (saw ${received.map((item) => item.type).join(", ")})`);
  };
  return {
    send,
    waitFor,
    command: async (command: Record<string, unknown>, timeoutMs: number): Promise<Message> => {
      const commandId = `cmd-${randomBytes(6).toString("hex")}`;
      send({ type: "command", commandId, command });
      return waitFor((message) => message.type === "command.result" && message.commandId === commandId, timeoutMs);
    },
    query: async (query: Record<string, unknown>): Promise<Message> => {
      const queryId = `q-${randomBytes(6).toString("hex")}`;
      send({ type: "query", queryId, query });
      return waitFor((message) => message.type === "query.result" && message.queryId === queryId, 15_000);
    },
    close: () => socket.close(),
  };
}

async function until<T>(condition: () => Promise<T | undefined | false>, message: string, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await condition();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(message);
}
