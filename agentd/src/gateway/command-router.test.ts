/**
 * The routing table. Every command the phone can send ends up either as the
 * exact daemon command the HUD sends, or as a hub request for something only
 * the app owns. A wrong entry here is a phone button that silently does
 * nothing, or worse, the wrong thing.
 */
import { describe, expect, it } from "vitest";
import { RemoteCommandSchema, type RemoteCommand } from "../remote/protocol.js";
import { planCommand, roomIdForCommand, type CommandPlan } from "./command-router.js";

const SESSION = "s1";

function plan(command: RemoteCommand, text?: string): CommandPlan {
  return planCommand({ command, ...(text !== undefined ? { text } : {}) });
}

function daemonCommand(command: RemoteCommand): Record<string, unknown> {
  const result = plan(command);
  expect(result.target).toBe("daemon");
  if (result.target !== "daemon") throw new Error("not a daemon plan");
  expect(result.sessionId).toBe(SESSION);
  return result.command as unknown as Record<string, unknown>;
}

/** One case per command type; the last test proves none is missing. */
const CASES: Record<RemoteCommand["type"], () => void> = {
  "session.send": () => {
    expect(daemonCommand({ type: "session.send", sessionId: SESSION, text: "go", kind: "followUp" }))
      .toEqual({ type: "followUp", sessionId: SESSION, text: "go" });
    expect(daemonCommand({ type: "session.send", sessionId: SESSION, text: "stop that", kind: "steer" }))
      .toEqual({ type: "steer", sessionId: SESSION, text: "stop that" });
  },
  "session.schedule": () => {
    expect(daemonCommand({ type: "session.schedule", sessionId: SESSION, text: "later", delayMs: 60_000 }))
      .toEqual({ type: "scheduleMessage", sessionId: SESSION, text: "later", delayMs: 60_000 });
  },
  "session.abort": () => {
    expect(daemonCommand({ type: "session.abort", sessionId: SESSION, scope: "all" }))
      .toEqual({ type: "abort", sessionId: SESSION, scope: "all" });
  },
  "session.answer": () => {
    expect(daemonCommand({ type: "session.answer", sessionId: SESSION, requestId: "r1", value: { choice: 2 } }))
      .toEqual({ type: "answerExtensionUi", sessionId: SESSION, requestId: "r1", value: { choice: 2 } });
  },
  "session.queue.remove": () => {
    expect(daemonCommand({ type: "session.queue.remove", sessionId: SESSION, itemId: "q1" }))
      .toEqual({ type: "removeQueuedInput", sessionId: SESSION, itemId: "q1" });
  },
  "session.queue.edit": () => {
    expect(daemonCommand({ type: "session.queue.edit", sessionId: SESSION, itemId: "q1", text: "fixed" }))
      .toEqual({ type: "editQueuedFollowUp", sessionId: SESSION, itemId: "q1", text: "fixed" });
  },
  "session.queue.sendNow": () => {
    expect(daemonCommand({ type: "session.queue.sendNow", sessionId: SESSION, itemId: "q1" }))
      .toEqual({ type: "sendQueuedFollowUpNow", sessionId: SESSION, itemId: "q1" });
  },
  "session.queue.clear": () => {
    expect(daemonCommand({ type: "session.queue.clear", sessionId: SESSION, kind: "all" }))
      .toEqual({ type: "clearQueue", sessionId: SESSION, kind: "all" });
  },
  "session.scheduled.cancel": () => {
    expect(daemonCommand({ type: "session.scheduled.cancel", sessionId: SESSION, scheduledId: "d1" }))
      .toEqual({ type: "cancelScheduledMessage", sessionId: SESSION, scheduledId: "d1" });
  },
  "session.scheduled.sendNow": () => {
    expect(daemonCommand({ type: "session.scheduled.sendNow", sessionId: SESSION, scheduledId: "d1" }))
      .toEqual({ type: "sendScheduledMessageNow", sessionId: SESSION, scheduledId: "d1" });
  },
  "session.scheduled.edit": () => {
    expect(daemonCommand({ type: "session.scheduled.edit", sessionId: SESSION, scheduledId: "d1", text: "later text" }))
      .toEqual({ type: "editScheduledMessage", sessionId: SESSION, scheduledId: "d1", text: "later text" });
  },
  "session.setModel": () => {
    expect(daemonCommand({ type: "session.setModel", sessionId: SESSION, provider: "anthropic", modelId: "claude" }))
      .toEqual({ type: "setSessionModel", sessionId: SESSION, provider: "anthropic", modelId: "claude" });
  },
  "session.setThinking": () => {
    expect(daemonCommand({ type: "session.setThinking", sessionId: SESSION, thinkingLevel: "high" }))
      .toEqual({ type: "setSessionThinkingLevel", sessionId: SESSION, thinkingLevel: "high" });
  },
  "session.setFast": () => {
    expect(daemonCommand({ type: "session.setFast", sessionId: SESSION, enabled: true }))
      .toEqual({ type: "setSessionFastMode", sessionId: SESSION, enabled: true });
  },
  "session.setNotify": () => {
    // Two different daemon commands behind one phone toggle pair.
    expect(daemonCommand({ type: "session.setNotify", sessionId: SESSION, target: "main", enabled: true }))
      .toEqual({ type: "setNotifyMainOnCompletion", sessionId: SESSION, enabled: true });
    expect(daemonCommand({ type: "session.setNotify", sessionId: SESSION, target: "macos", enabled: false }))
      .toEqual({ type: "setNotifyMacOSOnCompletion", sessionId: SESSION, enabled: false });
    // The switch reads "mark as unread when complete"; the daemon's setting mutes the mark, so the value flips.
    expect(daemonCommand({ type: "session.setNotify", sessionId: SESSION, target: "marksUnread", enabled: true }))
      .toEqual({ type: "setMuteCompletionUnread", sessionId: SESSION, enabled: false });
    expect(daemonCommand({ type: "session.setNotify", sessionId: SESSION, target: "marksUnread", enabled: false }))
      .toEqual({ type: "setMuteCompletionUnread", sessionId: SESSION, enabled: true });
  },
  "session.rename": () => {
    expect(daemonCommand({ type: "session.rename", sessionId: SESSION, title: "새 이름" }))
      .toEqual({ type: "renameSession", sessionId: SESSION, title: "새 이름" });
  },
  "session.duplicate": () => {
    expect(plan({ type: "session.duplicate", sessionId: SESSION }))
      .toEqual({ target: "pickleDuplicate", sourceSessionId: SESSION });
  },
  "session.delete": () => {
    expect(plan({ type: "session.delete", sessionId: SESSION }))
      .toEqual({ target: "daemon", sessionId: SESSION, command: { type: "deleteSession", sessionId: SESSION }, timeoutMs: 30_000 });
  },
  "session.markRead": () => {
    expect(daemonCommand({ type: "session.markRead", sessionId: SESSION }))
      .toEqual({ type: "markSessionRead", sessionId: SESSION });
  },
  "session.archive": () => {
    // The Host's own command, with no mode (the owner decides what a missing mode means) and a wait that outlasts a restore's child start.
    expect(plan({ type: "session.archive", sessionId: SESSION, archived: true }))
      .toEqual({ target: "daemon", sessionId: SESSION, command: { type: "setPickleArchived", sessionId: SESSION, archived: true }, timeoutMs: 60_000 });
    expect(plan({ type: "session.archive", sessionId: SESSION, archived: false }))
      .toEqual({ target: "daemon", sessionId: SESSION, command: { type: "setPickleArchived", sessionId: SESSION, archived: false }, timeoutMs: 60_000 });
  },
  "pickle.create": () => {
    expect(plan({ type: "pickle.create", cwd: "/work" }))
      .toEqual({ target: "pickleCreate", cwd: "/work" });
    expect(plan({ type: "pickle.create", cwd: "/work", text: "start here" }))
      .toEqual({ target: "pickleCreate", cwd: "/work", text: "start here" });
    expect(plan({ type: "pickle.create", cwd: "/work", newWorktree: true, dockGroupId: "g1" }))
      .toEqual({ target: "pickleCreate", cwd: "/work", newWorktree: true, dockGroupId: "g1" });
  },
  "pickle.folder.pin": () => {
    expect(plan({ type: "pickle.folder.pin", cwd: "/work", pinned: true }))
      .toEqual({ target: "primaryDaemon", command: { type: "pinPickleFolder", cwd: "/work" } });
    expect(plan({ type: "pickle.folder.pin", cwd: "/work", pinned: false }))
      .toEqual({ target: "primaryDaemon", command: { type: "unpinPickleFolder", cwd: "/work" } });
  },
  "main.send": () => {
    expect(plan({ type: "main.send", text: "hi" }))
      .toEqual({ target: "hub", request: { type: "main.send", text: "hi" } });
  },
  "main.abort": () => {
    expect(plan({ type: "main.abort" })).toEqual({ target: "hub", request: { type: "main.abort" } });
  },
  "main.answer": () => {
    expect(plan({ type: "main.answer", requestId: "r1", value: true }))
      .toEqual({ target: "hub", request: { type: "main.answer", requestId: "r1", value: true } });
  },
  "main.new": () => {
    expect(plan({ type: "main.new" })).toEqual({ target: "hub", request: { type: "main.new" } });
  },
  "alarm.dismiss": () => {
    // The Host keeps the alarms: the Mac card's "OK" is its `removeAlarm`.
    expect(plan({ type: "alarm.dismiss", alarmId: "a1" })).toEqual({ target: "primaryDaemon", command: { type: "removeAlarm", alarmId: "a1" } });
  },
  "alarm.snooze": () => {
    expect(plan({ type: "alarm.snooze", alarmId: "a1" })).toEqual({ target: "primaryDaemon", command: { type: "snoozeAlarm", alarmId: "a1", minutes: 5 } });
  },
  "push.mute": () => {
    expect(plan({ type: "push.mute", roomId: "main", muted: true })).toEqual({ target: "pushMute", roomId: "main", muted: true });
  },
  "inbox.add": () => {
    // The Host's mailbox takes it: no daemon, no hub, so no model turn and nothing of the app's.
    const command = { type: "inbox.add", title: "Buy milk" } as const;
    expect(plan(command)).toEqual({ target: "inboxAdd", command });
    expect(roomIdForCommand(command)).toBeUndefined();
  },
  "main.task.control": () => {
    // Task state lives in the primary daemon; routing it through the app would
    // add a desktop side effect for a phone tap.
    expect(plan({ type: "main.task.control", taskId: "t1", action: "stop" }))
      .toEqual({ target: "primaryDaemon", command: { type: "controlMainTask", taskId: "t1", action: "stop" } });
    expect(plan({ type: "main.task.control", taskId: "t1", action: "resume" }))
      .toEqual({ target: "primaryDaemon", command: { type: "controlMainTask", taskId: "t1", action: "resume" } });
  },
  "main.delegation.resolve": () => {
    for (const choice of ["pickle", "task", "cancel"] as const) {
      expect(plan({ type: "main.delegation.resolve", decisionId: "d1", choice }))
        .toEqual({ target: "primaryDaemon", command: { type: "resolveMainDelegation", decisionId: "d1", choice } });
    }
  },
  "session.gitRemote": () => {
    for (const action of ["push", "pull"] as const) {
      expect(plan({ type: "session.gitRemote", sessionId: SESSION, action })).toEqual({ target: "repositoryRemote", sessionId: SESSION, action });
    }
  },
  "session.rewind": () => {
    expect(daemonCommand({ type: "session.rewind", sessionId: SESSION, entryId: "e1" })).toEqual({ type: "rewindSession", sessionId: SESSION, entryId: "e1" });
  },
  "session.rewindUndo": () => {
    expect(daemonCommand({ type: "session.rewindUndo", sessionId: SESSION })).toEqual({ type: "undoRewind", sessionId: SESSION });
  },
};

describe("every remote command is routed", () => {
  for (const [type, check] of Object.entries(CASES)) {
    it(`routes ${type}`, check);
  }

  it("covers every command the protocol accepts", () => {
    const declared = RemoteCommandSchema.options.map((option) => option.shape.type.value as string);
    expect(Object.keys(CASES).sort()).toEqual([...declared].sort());
  });
});

describe("text and uploads", () => {
  it("prefers the text the caller already merged with the attachment paths", () => {
    expect(daemonCommand({ type: "session.send", sessionId: SESSION, text: "look", kind: "followUp" }).text).toBe("look");
    const merged = plan({ type: "session.send", sessionId: SESSION, text: "look", kind: "followUp" }, "look\n/tmp/a.png");
    expect(merged.target === "daemon" && (merged.command as { text?: string }).text).toBe("look\n/tmp/a.png");
    expect(plan({ type: "main.send", text: "look" }, "look\n/tmp/a.png"))
      .toEqual({ target: "hub", request: { type: "main.send", text: "look\n/tmp/a.png" } });
    expect(plan({ type: "pickle.create", cwd: "/work", text: "look" }, "look\n/tmp/a.png"))
      .toEqual({ target: "pickleCreate", cwd: "/work", text: "look\n/tmp/a.png" });
  });
});

describe("replies", () => {
  const replyTo = { role: "assistant" as const, excerpt: "Deploy on Friday.\nThen tag it.", partial: true };

  it.each(["followUp", "steer"] as const)("keeps a %s slash command unwrapped even with a reply selected", (kind) => {
    const command = daemonCommand({ type: "session.send", sessionId: SESSION, text: "/name release", kind, replyTo });
    expect(command.text).toBe("/name release");
    expect(command.context).toBeUndefined();
  });

  it("gives a Pickle message a screenless remote context that carries only the reply", () => {
    const command = daemonCommand(RemoteCommandSchema.parse({ type: "session.send", sessionId: SESSION, text: "why?", kind: "steer", replyTo }));
    expect(command).toMatchObject({ type: "steer", sessionId: SESSION, text: "why?" });
    expect(command.context).toMatchObject({ source: "text-follow-up", replyTo, screenshots: [], inkMarks: [], warnings: ["remote=true"] });
    expect((command.context as { id: string }).id).toMatch(/^context-/);
  });

  it("folds the reply into a timed message, which keeps text only, and hands the main conversation the reply as is", () => {
    expect(daemonCommand({ type: "session.schedule", sessionId: SESSION, text: "why?", delayMs: 60_000, replyTo }).text)
      .toBe("> Deploy on Friday.\n> Then tag it.\n\nwhy?");
    expect(plan({ type: "main.send", text: "why?", replyTo })).toEqual({ target: "hub", request: { type: "main.send", text: "why?", replyTo } });
  });

  it("sends the message without the reply when the reply is malformed", () => {
    const parsed = RemoteCommandSchema.parse({ type: "session.send", sessionId: SESSION, text: "why?", kind: "followUp", replyTo: { role: "bot", excerpt: "" } });
    expect(daemonCommand(parsed)).toEqual({ type: "followUp", sessionId: SESSION, text: "why?" });
  });
});

describe("the room a command belongs to", () => {
  it("is the session for session commands and `main` for the main conversation", () => {
    expect(roomIdForCommand({ type: "session.abort", sessionId: SESSION, scope: "response" })).toBe(SESSION);
    expect(roomIdForCommand({ type: "main.send", text: "hi" })).toBe("main");
    expect(roomIdForCommand({ type: "main.abort" })).toBe("main");
    expect(roomIdForCommand({ type: "main.answer", requestId: "r1", value: 1 })).toBe("main");
    expect(roomIdForCommand({ type: "main.task.control", taskId: "t1", action: "stop" })).toBe("main");
    expect(roomIdForCommand({ type: "main.delegation.resolve", decisionId: "d1", choice: "task" })).toBe("main");
    expect(roomIdForCommand({ type: "pickle.create", cwd: "/work" })).toBeUndefined();
  });
});
